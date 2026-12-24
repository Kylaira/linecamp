import { AgentProfile } from "@linecamp/contracts/agentProfile";
import { ProjectId } from "@linecamp/contracts/baseSchemas";
import { isRuntimeModeAbove } from "@linecamp/contracts/providerPolicy";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as ProfileReadiness from "../agents/ProfileReadiness.ts";
import { type AgentLaunch, WorkflowAgentError } from "../workflows/WorkflowAgents.ts";
import { roomConversationForRun } from "./RoomConversationWorkflow.ts";

const decodeProfile = Schema.decodeUnknownEffect(Schema.fromJsonString(AgentProfile));
const isAgentError = Schema.is(WorkflowAgentError);

export const roomConversationDispatch = Effect.fn("RoomConversationPolicy.dispatch")(
  function* (
    runId: string,
    step: string,
    project: string | undefined,
    target: {
      readonly localEnvironmentId: string;
      readonly environment?: string | undefined;
      readonly thread?: string | undefined;
      readonly launch?: AgentLaunch | undefined;
    },
  ) {
    const receipt = yield* roomConversationForRun(runId);
    if (!receipt) return undefined;
    const match = /^(reply|task)\/(0|[1-9]\d*)$/.exec(step);
    const profile = match === null ? undefined : receipt.profiles[Number(match[2])];
    if (!profile)
      return yield* new WorkflowAgentError({ reason: "Room reply association is invalid." });
    const remote = profile.environmentId !== target.localEnvironmentId;
    if (
      target.thread !== undefined ||
      (target.environment ?? target.localEnvironmentId) !== profile.environmentId ||
      (remote &&
        (target.launch?.scratch !== true ||
          project !== undefined ||
          target.launch.workspace !== undefined))
    )
      return yield* new WorkflowAgentError({
        reason: "Room replies require a fresh thread on their accepted host.",
      });
    if (!remote && project === undefined)
      return yield* new WorkflowAgentError({ reason: "Room reply association is invalid." });
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ payload: string }>`SELECT json_object(
      'id',p.id,'revision',p.revision,'name',p.name,'purpose',p.purpose,
      'environmentId',p.environment_id,'modelSelection',json(p.model_selection_json),
      'runtimeModeCeiling',p.runtime_mode_ceiling,'concurrency',p.concurrency,
      'archivedAt',p.archived_at,'createdAt',p.created_at,'updatedAt',p.updated_at) AS payload
      FROM room_conversations c JOIN room_messages m ON m.id=c.message_id
      JOIN rooms r ON r.id=m.room_id
      JOIN agent_profiles p ON p.owner_principal_id=r.owner_principal_id
      WHERE c.workflow_run_id=${runId} AND p.id=${profile.id}`;
    if (!rows[0])
      return yield* new WorkflowAgentError({ reason: "Room agent profile is missing." });
    const current = yield* decodeProfile(rows[0].payload);
    if (current.archivedAt !== null)
      return yield* new WorkflowAgentError({ reason: "Room agent profile is archived." });
    const runtimeMode = isRuntimeModeAbove(profile.runtimeModeCeiling, current.runtimeModeCeiling)
      ? current.runtimeModeCeiling
      : profile.runtimeModeCeiling;
    const readiness = yield* ProfileReadiness.ProfileReadiness;
    const ready = yield* readiness.check(
      { ...profile, runtimeModeCeiling: runtimeMode },
      project === undefined ? undefined : ProjectId.make(project),
    );
    if (remote ? ready.status !== "configuration_ready" : ready.status !== "ready")
      return yield* new WorkflowAgentError({
        reason:
          ready.reason === "host_denied"
            ? "The remote host denied access. Check its sharing and private-mode policy."
            : "Room agent provider or policy is unavailable.",
      });
    return { profile, runtimeMode, remote, task: match![1] === "task" };
  },
  Effect.mapError((error) =>
    isAgentError(error)
      ? error
      : new WorkflowAgentError({ reason: "Room reply policy could not be loaded.", cause: error }),
  ),
);
