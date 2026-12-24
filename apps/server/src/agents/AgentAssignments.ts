import {
  AGENT_ASSIGNMENT_WORKFLOW,
  AgentAssignmentError,
  type AgentAssignmentList,
  type AgentAssignmentListInput,
  AgentAssignmentReceipt,
  AgentAssignmentRequest,
} from "@linecamp/contracts/agentAssignment";
import type { AgentProfileError } from "@linecamp/contracts/agentProfile";
import type { WorkflowRunStatus } from "@linecamp/contracts/workflow";
import type { WorkspaceOwnerError } from "@linecamp/contracts/workspaceOwner";
import { stableStringify } from "@linecamp/shared/relaySigning";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as WorkspaceOwner from "../auth/WorkspaceOwner.ts";
import * as CoordinatorPolicy from "../auth/CoordinatorPolicy.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as Workflows from "../workflows/Workflows.ts";
import * as AgentProfiles from "./AgentProfiles.ts";
import * as ProfileReadiness from "./ProfileReadiness.ts";
import { AgentAssignmentAdmission } from "./AgentAssignmentAdmission.ts";

type Caller = Parameters<WorkspaceOwner.WorkspaceOwner["Service"]["requireWorkspaceAccess"]>[0];
type Failure = AgentAssignmentError | WorkspaceOwnerError | AgentProfileError;
export class AgentAssignments extends Context.Service<
  AgentAssignments,
  {
    readonly accept: (
      caller: Caller,
      input: AgentAssignmentRequest,
    ) => Effect.Effect<AgentAssignmentReceipt, Failure>;
    readonly get: (caller: Caller, id: string) => Effect.Effect<AgentAssignmentReceipt, Failure>;
    readonly list: (
      caller: Caller,
      input: AgentAssignmentListInput,
    ) => Effect.Effect<AgentAssignmentList, Failure>;
    readonly cancel: (caller: Caller, id: string) => Effect.Effect<void, Failure>;
  }
>()("linecamp/agents/AgentAssignments") {}
const encodeReceipt = Schema.encodeEffect(Schema.fromJsonString(AgentAssignmentReceipt));
const isAssignmentError = Schema.is(AgentAssignmentError);
const decodeRequest = Schema.decodeUnknownEffect(AgentAssignmentRequest);
const decodeReceipt = Schema.decodeUnknownEffect(Schema.fromJsonString(AgentAssignmentReceipt));
const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const owner = yield* WorkspaceOwner.WorkspaceOwner;
  const profiles = yield* AgentProfiles.AgentProfiles;
  const readiness = yield* ProfileReadiness.ProfileReadiness;
  const policy = yield* CoordinatorPolicy.CoordinatorPolicy;
  const identity = yield* ServerEnvironment.ServerEnvironmentIdentity;
  const workflows = yield* Workflows.Workflows;
  const storage = (cause: unknown) => new AgentAssignmentError({ reason: "storage_failed", cause });
  const execution = (cause: unknown) =>
    new AgentAssignmentError({ reason: "execution_failed", cause });
  const read = Effect.fn("AgentAssignments.read")(function* (principal: string, id: string) {
    const rows = yield* sql<{
      request_json: string;
      receipt_json: string;
    }>`SELECT request_json, receipt_json FROM agent_assignments WHERE id=${id} AND owner_principal_id=${principal}`;
    const row = rows[0];
    return row
      ? {
          request: row.request_json,
          receipt: yield* decodeReceipt(row.receipt_json),
        }
      : undefined;
  }, Effect.mapError(storage));
  const get = Effect.fn("AgentAssignments.get")(function* (caller: Caller, id: string) {
    const authority = yield* owner.requireWorkspaceAccess(caller, ["orchestration:read"]);
    const result = yield* read(authority.principalId, id);
    if (!result) return yield* new AgentAssignmentError({ reason: "not_found" });
    yield* owner.requireWorkspaceAccess(caller, ["orchestration:read"]);
    return result.receipt;
  });
  return AgentAssignments.of({
    get,
    list: Effect.fn("AgentAssignments.list")(function* (caller, input) {
      const authority = yield* owner.requireWorkspaceAccess(caller, ["orchestration:read"]);
      const rows = yield* sql<{
        receipt_json: string;
        workflow_run_id: string;
        status: WorkflowRunStatus;
      }>`SELECT a.receipt_json, a.workflow_run_id, r.status FROM agent_assignments a JOIN workflow_runs r ON r.run_id=a.workflow_run_id WHERE a.owner_principal_id=${authority.principalId} AND (${input.after} IS NULL OR a.id>${input.after}) AND (${input.profileId ?? null} IS NULL OR profile_id=${input.profileId ?? null}) AND (${input.roomId ?? null} IS NULL OR room_id=${input.roomId ?? null}) ORDER BY a.id LIMIT 101`.pipe(
        Effect.mapError(storage),
      );
      const assignments = yield* Effect.forEach(rows.slice(0, 100), (r) =>
        decodeReceipt(r.receipt_json).pipe(Effect.mapError(storage)),
      );
      yield* owner.requireWorkspaceAccess(caller, ["orchestration:read"]);
      return {
        assignments,
        statuses: Object.fromEntries(
          rows.slice(0, 100).map((row) => [row.workflow_run_id, row.status]),
        ),
        next: rows.length > 100 ? assignments.at(-1)!.id : null,
      };
    }),
    cancel: Effect.fn("AgentAssignments.cancel")(function* (caller, id) {
      yield* owner.requireWorkspaceAccess(caller, ["orchestration:operate"]);
      const receipt = yield* get(caller, id);
      yield* workflows.cancel(receipt.workflowRunId).pipe(Effect.mapError(execution));
    }),
    accept: Effect.fn("AgentAssignments.accept")(function* (caller, input) {
      const value = yield* decodeRequest(input).pipe(
        Effect.mapError((cause) => new AgentAssignmentError({ reason: "invalid_input", cause })),
      );
      const authority = yield* owner.requireWorkspaceAccess(caller, [
        "orchestration:operate",
        "terminal:operate",
      ]);
      const request = stableStringify(value);
      const previous = yield* read(authority.principalId, value.id);
      if (previous) {
        if (previous.request !== request)
          return yield* new AgentAssignmentError({ reason: "id_conflict" });
        return previous.receipt;
      }
      // Private mode is optional. Only a half-finished switch to it holds new work back.
      if ((yield* policy.status.pipe(Effect.mapError(storage))).pending)
        return yield* new AgentAssignmentError({ reason: "coordinator_required" });
      const profile = yield* profiles.get(caller, value.profileId);
      if (profile.archivedAt !== null)
        return yield* new AgentAssignmentError({ reason: "profile_archived" });
      const here = yield* identity.getEnvironmentId;
      const ready = yield* readiness.check(profile, value.task.projectId);
      if (!ready.verifiedTaskReady)
        return yield* new AgentAssignmentError({ reason: "profile_unavailable" });
      const task = {
        ...value.task,
        ...(profile.environmentId === here ? {} : { environment: profile.environmentId }),
        model: profile.modelSelection,
        runtimeMode: profile.runtimeModeCeiling,
      };
      const acceptedAt = DateTime.formatIso(yield* DateTime.now);
      const commit = Effect.fn("AgentAssignments.commit")(function* (
        workflowRunId: string,
        createRun: Effect.Effect<void>,
      ) {
        yield* sql
          .withTransaction(
            Effect.gen(function* () {
              const currentAuthority = yield* owner.requireWorkspaceAccess(caller, [
                "orchestration:operate",
                "terminal:operate",
              ]);
              if (currentAuthority.principalId !== authority.principalId)
                return yield* new AgentAssignmentError({ reason: "not_found" });
              const existing = yield* read(authority.principalId, value.id);
              if (existing) {
                if (existing.request !== request)
                  return yield* new AgentAssignmentError({ reason: "id_conflict" });
                return;
              }
              const current = yield* profiles.get(caller, profile.id);
              if (current.revision !== profile.revision)
                return yield* new AgentAssignmentError({ reason: "profile_unavailable" });
              if ((yield* policy.status.pipe(Effect.mapError(storage))).pending)
                return yield* new AgentAssignmentError({ reason: "coordinator_required" });
              if (value.roomId !== undefined) {
                const rooms =
                  yield* sql`SELECT r.id FROM rooms r JOIN room_members m ON m.room_id=r.id WHERE r.id=${value.roomId} AND r.owner_principal_id=${authority.principalId} AND r.archived_at IS NULL AND m.profile_id=${profile.id}`;
                if (!rooms.length)
                  return yield* new AgentAssignmentError({ reason: "room_unavailable" });
              }
              yield* createRun;
              const receipt: AgentAssignmentReceipt = {
                id: value.id,
                profile,
                roomId: value.roomId ?? null,
                task,
                workflowRunId,
                acceptedAt,
              };
              yield* sql`INSERT INTO agent_assignments(id,owner_principal_id,profile_id,room_id,workflow_run_id,request_json,receipt_json) VALUES(${value.id},${authority.principalId},${profile.id},${value.roomId ?? null},${workflowRunId},${request},${yield* encodeReceipt(receipt)})`;
              yield* owner.requireWorkspaceAccess(caller, [
                "orchestration:operate",
                "terminal:operate",
              ]);
            }),
          )
          .pipe(
            Effect.mapError(
              (error) =>
                new Workflows.WorkflowInputError({
                  problem: isAssignmentError(error)
                    ? error.message
                    : "Assignment acceptance failed.",
                }),
            ),
          );
      });
      yield* workflows
        .start(AGENT_ASSIGNMENT_WORKFLOW, task, { idempotencyKey: value.id })
        .pipe(
          Effect.provideService(AgentAssignmentAdmission, { commit }),
          Effect.mapError(execution),
        );
      return yield* get(caller, value.id);
    }),
  });
});
export const layer = Layer.effect(AgentAssignments, make);
