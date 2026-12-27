import { AgentProfile, type AgentProfileReadiness } from "@linecamp/contracts/agentProfile";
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

const NOT_CONFIRMED = "LineCamp could not check whether this agent can run. Ask it again.";
/** What the room shows in place of an answer. */
const UNAVAILABLE = {
  configuration_ready: NOT_CONFIRMED,
  ready: NOT_CONFIRMED,
  unknown: NOT_CONFIRMED,
  archived: "This agent is archived. Restore it before you ask it again.",
  host_missing: "The machine this agent runs on is no longer linked.",
  host_offline: "The machine this agent runs on is offline or can't be reached.",
  host_expired: "The connection to the machine this agent runs on has expired. Link it again.",
  host_denied: "The remote host denied access. Check its sharing and private-mode policy.",
  provider_missing: "This agent's provider is not installed on its machine.",
  provider_disabled: "This agent's provider is turned off. Turn it on in Settings, Providers.",
  provider_unavailable: "This agent's provider is not available. Check it in Settings, Providers.",
  authentication_required: "This agent's provider needs a sign-in. Sign in in Settings, Providers.",
  model_unavailable: "This agent's model is not available. Edit the agent and pick another one.",
  model_unknown:
    "LineCamp could not confirm that this agent's model exists. Edit the agent to check.",
  options_unsupported:
    "This agent's model no longer has the options it was saved with. Edit the agent.",
  runtime_mode_blocked: "This server does not allow any mode this agent may work in.",
  project_missing: "The project for this work no longer exists.",
  project_unknown: "LineCamp could not check the project for this work.",
  remote_verification_unsupported: "This agent's machine can't take this kind of work yet.",
} satisfies Record<AgentProfileReadiness["reason"], string>;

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
        reason: UNAVAILABLE[ready.reason],
      });
    return {
      profile,
      runtimeMode,
      // Only what a person wrote counts as a person's turn, and another machine never hears of one.
      humanTurn: !remote && receipt.from === undefined,
      task: match![1] === "task",
    };
  },
  Effect.mapError((error) =>
    isAgentError(error)
      ? error
      : new WorkflowAgentError({ reason: "Room reply policy could not be loaded.", cause: error }),
  ),
);
