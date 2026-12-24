import * as Schema from "effect/Schema";
import { AgentProfileId } from "./agentProfile.ts";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

/** Where an agent's own add-on fetches its room messages and posts its answers. */
export const LIVE_AGENT_API_PREFIX = "/api/live-agents";
/** Where a computer downloads the add-ons and their install script. */
export const LIVE_AGENT_ADDON_PREFIX = "/live-agent";
/**
 * A live agent answers from a session LineCamp did not start. No provider has this instance ID, so
 * a profile that carries it can never start a session of its own.
 */
export const LIVE_AGENT_MODEL_SELECTION = {
  instanceId: ProviderInstanceId.make("live"),
  model: "live",
};
export const LIVE_AGENT_REPLY_MAX_LENGTH = 100_000;

export const LiveAgentTool = Schema.Literals(["pi", "opencode", "codex", "claude", "other"]);
export type LiveAgentTool = typeof LiveAgentTool.Type;

export const LiveAgentStatus = Schema.Literals(["waiting", "online", "offline", "disconnected"]);
export type LiveAgentStatus = typeof LiveAgentStatus.Type;
export const LiveAgent = Schema.Struct({
  profileId: AgentProfileId,
  name: Schema.String,
  /** `waiting` until a code is used, `disconnected` after an owner cuts the connection. */
  status: LiveAgentStatus,
  tool: Schema.NullOr(LiveAgentTool),
  host: Schema.NullOr(Schema.String),
  session: Schema.NullOr(Schema.String),
  lastSeenAt: Schema.NullOr(Schema.String),
});
export type LiveAgent = typeof LiveAgent.Type;
export const LiveAgentsSnapshot = Schema.Struct({
  agents: Schema.Array(LiveAgent),
  /** Changes whenever a room message to a live agent moves on, so an open room can reload. */
  revision: Schema.Int,
});
export type LiveAgentsSnapshot = typeof LiveAgentsSnapshot.Type;

export const LiveAgentCreate = Schema.Struct({
  id: AgentProfileId,
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
});
export type LiveAgentCreate = typeof LiveAgentCreate.Type;
export const LiveAgentTarget = Schema.Struct({ profileId: AgentProfileId });
export type LiveAgentTarget = typeof LiveAgentTarget.Type;
export const LiveAgentCode = Schema.Struct({
  profileId: AgentProfileId,
  /** Works once. The server keeps only its hash. */
  code: Schema.String,
  expiresAt: Schema.String,
});
export type LiveAgentCode = typeof LiveAgentCode.Type;

export const LiveAgentDeliveryStatus = Schema.Literals([
  "queued",
  "sent",
  "delivered",
  "replied",
  "failed",
  "expired",
  "cancelled",
]);
export type LiveAgentDeliveryStatus = typeof LiveAgentDeliveryStatus.Type;

const Label = Schema.String.check(Schema.isMaxLength(200));
export const LiveAgentJoinRequest = Schema.Struct({
  code: Schema.String.check(Schema.isMaxLength(200)),
  tool: LiveAgentTool,
  host: Label,
  session: Label,
});
export type LiveAgentJoinRequest = typeof LiveAgentJoinRequest.Type;
export const LiveAgentJoinResult = Schema.Struct({
  profileId: AgentProfileId,
  name: Schema.String,
  token: Schema.String,
});
export type LiveAgentJoinResult = typeof LiveAgentJoinResult.Type;
/** `busy` reports that the agent is still connected without taking another message. */
export const LiveAgentPollRequest = Schema.Struct({ busy: Schema.optionalKey(Schema.Boolean) });
export type LiveAgentPollRequest = typeof LiveAgentPollRequest.Type;
export const LiveAgentPollResult = Schema.Struct({
  delivery: Schema.NullOr(
    Schema.Struct({
      id: Schema.String,
      roomTitle: Schema.String,
      /** What the add-on puts in the session, worded the same for every tool. */
      prompt: Schema.String,
    }),
  ),
});
export type LiveAgentPollResult = typeof LiveAgentPollResult.Type;
export const LiveAgentReport = Schema.Struct({
  id: Schema.String.check(Schema.isMaxLength(300)),
  status: Schema.Literals(["delivered", "replied", "failed"]),
  text: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(LIVE_AGENT_REPLY_MAX_LENGTH))),
});
export type LiveAgentReport = typeof LiveAgentReport.Type;

export class LiveAgentError extends Schema.TaggedError<LiveAgentError>()("LiveAgentError", {
  reason: Schema.Literals([
    "not_found",
    "id_conflict",
    "invalid_input",
    "invalid_code",
    "unauthorized",
    "storage_failed",
  ]),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message() {
    return this.reason === "invalid_code"
      ? "This code was already used or has expired. Get a new one in LineCamp."
      : this.reason === "unauthorized"
        ? "LineCamp no longer accepts this agent. Connect it again from the room."
        : `Live agent request failed: ${this.reason}.`;
  }
}
