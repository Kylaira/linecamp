import type { AgentAssignmentRequest } from "@linecamp/contracts/agentAssignment";
import type { AgentProfile } from "@linecamp/contracts/agentProfile";
import { EnvironmentId, ThreadId } from "@linecamp/contracts/baseSchemas";
import { isManagedDriverAllowed } from "@linecamp/contracts/managedPolicy";
import type { ModelSelection } from "@linecamp/contracts/modelSelection";
import { isProviderDriverKind } from "@linecamp/contracts/providerInstance";
import type { ServerConfig } from "@linecamp/contracts/server";
import { resolveReportedProviderEnabled } from "@linecamp/contracts/settings";
import { VerificationReceipt, VerifiedTaskInput } from "@linecamp/contracts/verifiedTasks";
import type { WorkflowRunDetail } from "@linecamp/contracts/workflow";
import * as Schema from "effect/Schema";
import { msg, type M } from "gt-i18n";
import { scheduledTaskDefaultModel } from "./scheduledTaskModel.ts";
import type { EnvironmentProject } from "./state/models.ts";

export function assignmentStatusLabel(status: string, resolve: M): string {
  switch (status) {
    case "running":
      return resolve(msg({ context: "workflow run status" })`Working`);
    case "waiting":
      return resolve(msg({ context: "workflow run status" })`Waiting`);
    case "paused":
      return resolve(msg({ context: "workflow run status" })`Paused`);
    case "completed":
      return resolve(msg({ context: "workflow run status" })`Done`);
    case "stopped":
      return resolve(msg({ context: "workflow run status" })`Stopped`);
    case "skipped":
      return resolve(msg({ context: "workflow run status" })`Skipped`);
    case "cancelled":
      return resolve(msg({ context: "workflow run status" })`Cancelled`);
    case "passed":
      return resolve(msg("Passed"));
    case "failed":
      return resolve(msg("Failed"));
    default:
      return "…";
  }
}

export const verifiedTaskRuntimeModes = [
  { value: "approval-required", label: msg("Ask for approval") },
  { value: "auto-accept-edits", label: msg("Accept edits") },
  { value: "auto", label: msg("Automatic") },
  { value: "full-access", label: msg("Full access") },
] as const;

export const verifiedTaskFields = [
  { key: "outcome", label: msg("Outcome") },
  { key: "criteria", label: msg("Acceptance criteria (one per line)") },
  { key: "command", label: msg("Verification executable") },
  { key: "args", label: msg("Arguments (JSON array)") },
  { key: "artifacts", label: msg("Artifact paths (one per line)") },
  { key: "protectedPaths", label: msg("Protected verifier files (one per line)") },
  { key: "timeout", label: msg("Verification timeout (seconds, 1–600)") },
  { key: "budget", label: msg("Repair attempts (0–3)") },
  { key: "recoveryBudget", label: msg("Recovery attempts per agent step (0–3)") },
  { key: "agentTimeout", label: msg("Agent time limit (seconds, 1–1800)") },
] as const;
export type VerifiedTaskDraft = Record<(typeof verifiedTaskFields)[number]["key"], string>;
export const newVerifiedTaskDraft = (): VerifiedTaskDraft => ({
  outcome: "",
  criteria: "",
  command: "",
  args: "[]",
  artifacts: "",
  protectedPaths: "",
  timeout: "60",
  budget: "2",
  recoveryBudget: "2",
  agentTimeout: "1800",
});
const decode = Schema.decodeUnknownSync(VerifiedTaskInput);
const lines = (value: string) =>
  value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
export function parseVerifiedTaskDraft(
  draft: VerifiedTaskDraft,
  projectId: string,
  model: ModelSelection | null,
  runtimeMode: VerifiedTaskInput["runtimeMode"],
): VerifiedTaskInput {
  if (
    !draft.timeout.trim() ||
    !draft.budget.trim() ||
    !draft.recoveryBudget.trim() ||
    !draft.agentTimeout.trim() ||
    Number(draft.timeout) < 1
  )
    throw new Error("Invalid numeric value");
  return decode({
    outcome: draft.outcome.trim(),
    acceptanceCriteria: lines(draft.criteria),
    projectId,
    model,
    runtimeMode,
    verifier: {
      command: draft.command.trim(),
      args: JSON.parse(draft.args),
      artifactPaths: lines(draft.artifacts),
      protectedPaths: lines(draft.protectedPaths),
      timeoutMs: Number(draft.timeout) * 1000,
    },
    repairBudget: Number(draft.budget),
    recoveryBudget: Number(draft.recoveryBudget),
    agentTimeoutMs: Number(draft.agentTimeout) * 1000,
  });
}
export function verifiedTaskModels(
  config: ServerConfig | null,
  project: EnvironmentProject | null = null,
) {
  const preferred = scheduledTaskDefaultModel(config, project);
  return (config?.providers ?? [])
    .filter(
      (provider) =>
        config !== null &&
        resolveReportedProviderEnabled(config.settings, project?.id ?? null, provider) &&
        (!isProviderDriverKind(provider.driver) ||
          isManagedDriverAllowed(config.managedPolicy, provider.driver)) &&
        provider.installed &&
        provider.auth.status !== "unauthenticated" &&
        provider.availability !== "unavailable",
    )
    .flatMap((provider) =>
      provider.models
        .filter(
          (model) =>
            !model.isLegacy &&
            (model.isCustom ||
              !config?.settings.providerModelPreferences?.[
                provider.instanceId
              ]?.hiddenModels?.includes(model.slug)),
        )
        .map((model) => ({
          key: JSON.stringify([provider.instanceId, model.slug]),
          label: `${provider.displayName ?? provider.instanceId} · ${model.name}`,
          selection:
            preferred?.instanceId === provider.instanceId &&
            (preferred.model === model.slug || model.aliases?.includes(preferred.model))
              ? preferred
              : ({ instanceId: provider.instanceId, model: model.slug } satisfies ModelSelection),
        })),
    );
}
export const verifiedTaskUnavailable = (config: ServerConfig | null) =>
  config?.environment.capabilities.verifiedTasks !== true
    ? msg("This server does not support verified tasks. Update the server to continue.")
    : !config.settings.workflowsEnabled
      ? msg("Enable Workflows in Labs to create a verified task.")
      : null;

export function profileAssignmentRequest(
  id: string,
  profile: AgentProfile,
  input: VerifiedTaskInput,
  roomId?: string,
): AgentAssignmentRequest {
  const { model: _model, runtimeMode: _runtimeMode, environment: _environment, ...task } = input;
  return { id, profileId: profile.id, task, ...(roomId === undefined ? {} : { roomId }) };
}

const isVerificationReceipt = Schema.is(VerificationReceipt);
const isRemoteObservation = Schema.is(
  Schema.Struct({
    environmentId: EnvironmentId,
    runId: Schema.String,
    threadId: Schema.NullOr(ThreadId),
    waitingForApproval: Schema.Boolean,
    activeStep: Schema.NullOr(Schema.String),
  }),
);
export function assignmentProgress(detail: WorkflowRunDetail, resolve: M) {
  const { run, steps } = detail;
  const remote = [...steps]
    .reverse()
    .filter((step) => step.name.startsWith("remote-assignment/observe/"))
    .map((step) => step.result)
    .find(isRemoteObservation);
  const active = run.status === "running" || run.status === "waiting";

  const receipt = isVerificationReceipt(run.result)
    ? run.result
    : [...steps]
        .reverse()
        .map((step) => step.result)
        .find(isVerificationReceipt);
  const current =
    run.status === "running" || run.status === "waiting"
      ? steps.findLast((step) => step.status !== "completed")
      : undefined;
  const label =
    run.status === "completed" &&
    isVerificationReceipt(run.result) &&
    run.result.verdict === "passed"
      ? resolve(msg("Verified complete"))
      : run.status === "paused"
        ? run.resumesAt !== null
          ? resolve(msg("Recovering"))
          : resolve(msg("Blocked"))
        : active && remote?.waitingForApproval
          ? resolve(msg("Waiting for approval"))
          : current?.kind === "ask"
            ? resolve(msg("Waiting for approval"))
            : current?.kind === "queue"
              ? resolve(msg("Queued"))
              : active && (remote?.activeStep ?? current?.name)?.startsWith("verify/")
                ? resolve(msg("Checking results"))
                : active && (remote?.activeStep ?? current?.name)?.startsWith("repair/")
                  ? resolve(msg("Repairing"))
                  : assignmentStatusLabel(run.status, resolve);
  return { label, blocker: run.detail, evidence: receipt?.evidence ?? null, remote };
}
