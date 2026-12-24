import type { AgentAssignmentReceipt } from "@linecamp/contracts/agentAssignment";
import { EnvironmentId, ThreadId } from "@linecamp/contracts/baseSchemas";
import { OrchestratorMcpThreadReadResult } from "@linecamp/contracts/orchestratorMcp";
import {
  VerificationReceipt,
  VERIFIED_TASK_WORKFLOW,
  VerifiedTaskInput,
} from "@linecamp/contracts/verifiedTasks";
import { WorkflowRunStatus } from "@linecamp/contracts/workflow";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { WorkflowToolkit } from "../mcp/toolkits/workflow/tools.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import { claim, journaled, sleep, StepFailed } from "../workflows/workflow.ts";
import type * as WorkflowStore from "../workflows/WorkflowStore.ts";
import { assignmentDispatch } from "./AgentAssignmentPolicy.ts";

const START = "remote-assignment/start";
const Mapping = Schema.Struct({ environment: EnvironmentId, remoteRunId: Schema.String });
const decodeMapping = Schema.decodeUnknownEffect(Schema.fromJsonString(Mapping));
const decodeReceipt = Schema.decodeUnknownEffect(VerificationReceipt);
const Observation = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: Schema.NullOr(ThreadId),
  waitingForApproval: Schema.Boolean,
  activeStep: Schema.NullOr(Schema.String),
  runId: Schema.String,
  workflow: Schema.String,
  status: WorkflowRunStatus,
  detail: Schema.NullOr(Schema.String),
  resumesAt: Schema.NullOr(Schema.String),
  result: Schema.NullOr(Schema.Json),
});
const responseSchema = WorkflowToolkit.tools.lc_workflow.successSchema;

export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const origin = yield* (yield* ServerEnvironment.ServerEnvironmentIdentity).getEnvironmentId;
  const peers = yield* PeerMcpClient.PeerMcpClient;
  const links = yield* PeerLinks.PeerLinks;
  const services = yield* Effect.context<
    SqlClient.SqlClient | import("./ProfileReadiness.ts").ProfileReadiness
  >();
  const call = Effect.fn("RemoteAssignment.call")(function* (
    environment: EnvironmentId,
    args: Record<string, unknown>,
  ) {
    const link = yield* links.get(environment);
    if (Option.isNone(link) || link.value.access !== "full-access")
      return yield* new StepFailed({
        step: "remote-assignment",
        reason:
          "Remote verification requires an existing full-access peer link. Agent execution retains its accepted runtime limit.",
      });
    return yield* peers.call({
      environmentId: environment,
      tool: "lc_workflow",
      arguments: args,
      limits: { runtimeMode: "full-access", interactionMode: "default" },
      success: responseSchema,
    });
  });
  const mapping = Effect.fn("RemoteAssignment.mapping")(function* (runId: string) {
    const rows = yield* sql<{
      result_json: string | null;
    }>`SELECT result_json FROM workflow_steps WHERE run_id=${runId} AND name=${START}`;
    return rows[0]?.result_json ? yield* decodeMapping(rows[0].result_json) : undefined;
  });
  const cancel = Effect.fn("RemoteAssignment.cancel")(function* (
    runId: string,
    store: WorkflowStore.WorkflowStore["Service"],
  ) {
    if (yield* store.remoteLaunchPending(runId))
      return yield* new StepFailed({
        step: "remote-assignment",
        reason:
          "Cancellation incomplete: remote launch identity is unresolved. Reconnect and resume to reconcile it before cancelling.",
      });
    const target = yield* mapping(runId);
    if (!target) return;
    const response = yield* call(target.environment, {
      action: "cancel",
      runId: target.remoteRunId,
    });
    if (
      !response.run ||
      response.run.runId !== target.remoteRunId ||
      response.run.workflow !== VERIFIED_TASK_WORKFLOW ||
      !response.steps ||
      response.steps.some((step) => step.status === "running") ||
      !["cancelled", "completed", "stopped", "skipped"].includes(response.run.status)
    )
      return yield* new StepFailed({
        step: "remote-assignment",
        reason: "Cancellation incomplete: the remote task has not confirmed a terminal state.",
      });
  });
  const execute = Effect.fn("RemoteAssignment.execute")(function* (
    receipt: AgentAssignmentReceipt,
  ) {
    const runId = receipt.workflowRunId;
    // The receiver owns this accepted authority. Profile edits cannot rewrite a launch whose reply was lost.
    const preparedName = "remote-assignment/prepare";
    const prepare = yield* claim(preparedName);
    const input = yield* journaled(
      prepare,
      preparedName,
      `step/${preparedName}`,
      VerifiedTaskInput,
      Effect.gen(function* () {
        yield* prepare.store.stepStarted(runId, preparedName, "step");
        const policy = yield* assignmentDispatch(runId).pipe(Effect.provide(services));
        if (!policy)
          return yield* new StepFailed({
            step: preparedName,
            reason: "Assignment authority is missing.",
          });
        const { environment: _environment, ...task } = receipt.task;
        yield* prepare.store.stepEnded(runId, preparedName, "completed", null);
        return { ...task, runtimeMode: policy.runtimeMode };
      }),
    );
    const run = yield* claim(START);
    const target = yield* journaled(
      run,
      START,
      `step/${START}`,
      Mapping,
      Effect.gen(function* () {
        yield* run.store.stepStarted(runId, START, "step");
        const existing = yield* mapping(runId);
        if (existing) return existing;
        const begun = yield* run.store.beginRemoteLaunch(runId, START);
        if (begun === undefined) return yield* Effect.interrupt;
        const result = yield* call(receipt.profile.environmentId, {
          action: "start",
          workflow: VERIFIED_TASK_WORKFLOW,
          input,
          idempotencyKey: `linecamp-assignment:${origin}:${runId}`,
        });
        if (!result.run || result.run.workflow !== VERIFIED_TASK_WORKFLOW)
          return yield* new StepFailed({
            step: START,
            reason: "Remote host did not return the accepted task identity.",
          });
        const value = { environment: receipt.profile.environmentId, remoteRunId: result.run.runId };
        yield* sql.withTransaction(
          Effect.gen(function* () {
            yield* run.store.stepResult(runId, START, value);
            yield* run.store.clearRemoteLaunch(runId, START);
          }),
        );
        yield* run.store.stepEnded(runId, START, "completed", null);
        return value;
      }),
    );
    for (let ordinal = 0; ; ordinal++) {
      const name = `remote-assignment/observe/${ordinal}`;
      const observation = yield* claim(name);
      const remote = yield* journaled(
        observation,
        name,
        `step/${name}`,
        Observation,
        Effect.gen(function* () {
          yield* observation.store.stepStarted(runId, name, "step");
          const value = yield* call(target.environment, {
            action: "read",
            runId: target.remoteRunId,
          });
          if (!value.run)
            return yield* new StepFailed({ step: name, reason: "Remote task is missing." });
          const { runId: remoteRunId, workflow, status, detail, resumesAt, result } = value.run;
          const active = value.steps?.findLast(
            (step) => step.status === "running" && step.kind === "agent" && step.threadId !== null,
          );
          const last =
            active ??
            value.steps?.findLast((step) => step.kind === "agent" && step.threadId !== null);
          const threadId = last?.threadId ? ThreadId.make(last.threadId) : null;
          const thread = active?.threadId
            ? yield* peers.call({
                environmentId: target.environment,
                tool: "lc_thread_read",
                arguments: { threadId: active.threadId, limit: 1, runLimit: 1 },
                limits: { runtimeMode: "full-access", interactionMode: "default" },
                success: OrchestratorMcpThreadReadResult,
              })
            : undefined;
          const elapsed = (yield* Clock.currentTimeMillis) - Date.parse(receipt.acceptedAt);
          const deadlineMs =
            ((input.repairBudget ?? 2) + 1) *
              ((input.recoveryBudget ?? 2) + 1) *
              (input.agentTimeoutMs ?? 1800000) +
            3600000;
          if (elapsed > deadlineMs && status !== "completed") {
            yield* cancel(runId, observation.store);
            return yield* new StepFailed({
              step: name,
              reason:
                "Remote task exceeded its total execution budget and was stopped. Review its progress before creating another assignment.",
            });
          }
          const snapshot = {
            environmentId: target.environment,
            threadId,
            waitingForApproval: thread?.thread.hasPendingApproval === true,
            activeStep: value.steps?.findLast((step) => step.status === "running")?.name ?? null,
            runId: remoteRunId,
            workflow,
            status,
            detail,
            resumesAt,
            result: status === "completed" ? result : null,
          };
          yield* observation.store.stepResult(runId, name, snapshot);
          yield* observation.store.stepEnded(runId, name, "completed", null);
          return snapshot;
        }),
      );
      if (
        !remote ||
        remote.runId !== target.remoteRunId ||
        remote.workflow !== VERIFIED_TASK_WORKFLOW
      )
        return yield* new StepFailed({
          step: name,
          reason: "Remote task identity could not be confirmed.",
        });
      if (remote.status === "completed") {
        const result = yield* decodeReceipt(remote.result).pipe(
          Effect.tapError((error) =>
            Effect.logWarning("Remote verification receipt invalid", error),
          ),
          Effect.mapError(
            () =>
              new StepFailed({
                step: name,
                reason: "Remote completion has no valid verification receipt.",
              }),
          ),
        );
        if (result.verdict !== "passed" || result.taskId !== target.remoteRunId)
          return yield* new StepFailed({
            step: name,
            reason: "Remote completion did not pass the accepted verifier.",
          });
        return result;
      }
      if (
        remote.status === "cancelled" ||
        remote.status === "stopped" ||
        remote.status === "skipped"
      )
        return yield* new StepFailed({
          step: name,
          reason: remote.detail ?? `Remote task ${remote.status}.`,
        });
      if (remote.status === "paused" && remote.resumesAt === null) {
        const blockedName = `remote-assignment/blocked/${ordinal}`;
        const blocked = yield* claim(blockedName);
        yield* journaled(
          blocked,
          blockedName,
          `step/${blockedName}`,
          Schema.Void,
          Effect.gen(function* () {
            yield* blocked.store.stepStarted(runId, blockedName, "step");
            const attempt = yield* blocked.store.mark(runId, blockedName);
            if (attempt === 1)
              return yield* new StepFailed({
                step: blockedName,
                reason:
                  remote.detail ??
                  "Remote task requires attention. Resume explicitly after resolving the blocker.",
              });
            yield* assignmentDispatch(runId).pipe(Effect.provide(services));
            yield* call(target.environment, { action: "resume", runId: target.remoteRunId });
            yield* blocked.store.stepEnded(runId, blockedName, "completed", null);
          }),
          true,
        );
      }
      yield* sleep(`remote-assignment/wait/${ordinal}`, "15 seconds");
    }
  });
  return { execute, cancel };
});
export type Service = Effect.Success<typeof make>;
export const RemoteAssignment = Context.Reference<Service | undefined>(
  "linecamp/agents/RemoteAssignment",
  { defaultValue: () => undefined },
);
