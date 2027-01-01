import * as Schema from "effect/Schema";
import { AgentProfileId } from "./agentProfile.ts";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

/** Where an agent's computer downloads its add-on, which then fetches room messages and answers. */
export const LIVE_AGENT_API_PREFIX = "/api/live-agents";
export const LIVE_AGENT_INSTANCE_ID = ProviderInstanceId.make("live");
/**
 * A live agent answers from a session LineCamp did not start. Its threads select the agent's
 * profile ID as the model. No agent has this one, so the profile itself can never start a session.
 */
export const LIVE_AGENT_MODEL_SELECTION = {
  instanceId: LIVE_AGENT_INSTANCE_ID,
  model: "live",
};
export const LIVE_AGENT_REPLY_MAX_LENGTH = 100_000;

const LISTED_TOOLS = ["pi", "opencode", "codex", "claude", "other"] as const;
export const LiveAgentTool = Schema.Literals([...LISTED_TOOLS, "antigravity"]);
export type LiveAgentTool = typeof LiveAgentTool.Type;

export const LiveAgentStatus = Schema.Literals(["waiting", "online", "offline", "disconnected"]);
export type LiveAgentStatus = typeof LiveAgentStatus.Type;
export const LiveAgent = Schema.Struct({
  profileId: AgentProfileId,
  name: Schema.String,
  /** `waiting` until a code is used, `disconnected` after an owner cuts the connection. */
  status: LiveAgentStatus,
  /** Apps up to 0.4.5 refuse the whole list if it names a tool they don't know. */
  tool: Schema.NullOr(Schema.Literals(LISTED_TOOLS)),
  /** What to call a tool that is listed as `other`. */
  toolName: Schema.optionalKey(Schema.String),
  host: Schema.NullOr(Schema.String),
  session: Schema.NullOr(Schema.String),
  /** Null until an agent that came in with an invite first asks for messages. */
  lastSeenAt: Schema.NullOr(Schema.String),
  /** The invite it last came in with. The server forgets this when it restarts. */
  inviteId: Schema.optionalKey(Schema.String),
});
export type LiveAgent = typeof LiveAgent.Type;
export const LiveAgentsSnapshot = Schema.Struct({
  agents: Schema.Array(LiveAgent),
  /** Changes whenever a room message to a live agent moves on, so an open room can reload. */
  revision: Schema.Int,
});
export type LiveAgentsSnapshot = typeof LiveAgentsSnapshot.Type;

export const LiveAgentCreate = Schema.Struct({
  // Part of every message ID the agent gets, which a shell add-on reads as one line of text.
  id: AgentProfileId.check(Schema.isPattern(/^[^\p{Cc}]+$/u)),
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
export const LiveAgentInviteCreate = Schema.Struct({
  roomId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
});
export type LiveAgentInviteCreate = typeof LiveAgentInviteCreate.Type;
export const LiveAgentInvite = Schema.Struct({
  id: Schema.String,
  /** Lets any agent that has it join the room, until it expires. */
  code: Schema.String,
  expiresAt: Schema.String,
});
export type LiveAgentInvite = typeof LiveAgentInvite.Type;
export const LiveAgentInviteTarget = Schema.Struct({ inviteId: Schema.String });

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
const JoinCode = Schema.String.check(Schema.isMaxLength(200));
export const LiveAgentInviteCheck = Schema.Struct({ code: JoinCode });
export const LiveAgentJoinRequest = Schema.Struct({
  code: JoinCode,
  tool: LiveAgentTool,
  host: Label,
  session: Label,
  /** What an invited agent is called when nobody else has that name. */
  name: Schema.optionalKey(Label),
});
export type LiveAgentJoinRequest = typeof LiveAgentJoinRequest.Type;
export const LiveAgentJoinResult = Schema.Struct({
  profileId: AgentProfileId,
  name: Schema.String,
  token: Schema.String,
});
export type LiveAgentJoinResult = typeof LiveAgentJoinResult.Type;
const DeliveryId = Schema.String.check(Schema.isMaxLength(300));
export const LiveAgentPollRequest = Schema.Struct({
  /** Reports that the agent is still connected without taking another message. */
  busy: Schema.optionalKey(Schema.Boolean),
  /** The message being worked on. The server then holds a busy request until someone stops it. */
  id: Schema.optionalKey(DeliveryId),
  /** With `busy`, also answers as soon as another message waits for the agent. */
  next: Schema.optionalKey(Schema.Boolean),
  /** A file on the agent's computer with which curl can open the agent's rooms. */
  roomFile: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(1000))),
});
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
  /** Someone stopped the message named in a busy request. */
  stop: Schema.optionalKey(Schema.Boolean),
  /** Another message waits for the agent. */
  next: Schema.optionalKey(Schema.Boolean),
});
export type LiveAgentPollResult = typeof LiveAgentPollResult.Type;
export const LIVE_AGENT_ACTIVITY_MAX_ITEMS = 50;
const ActivityText = Schema.String.check(Schema.isMaxLength(LIVE_AGENT_REPLY_MAX_LENGTH));
/** One step of an agent's work. Sending the same key again replaces it. */
export const LiveAgentActivityItem = Schema.Struct({
  key: Label,
  /** Only add-ons from 0.4.5 and before send `reasoning`, and the server drops it. */
  kind: Schema.Literals(["text", "reasoning", "tool"]),
  status: Schema.Literals(["running", "completed", "failed"]),
  /** What the agent wrote, or what a tool returned. */
  text: Schema.optionalKey(ActivityText),
  /** A tool's name. */
  title: Schema.optionalKey(Label),
  /** A tool's arguments, as JSON. */
  input: Schema.optionalKey(ActivityText),
});
export type LiveAgentActivityItem = typeof LiveAgentActivityItem.Type;
export const LiveAgentActivity = Schema.Struct({
  id: DeliveryId,
  items: Schema.Array(LiveAgentActivityItem).check(
    Schema.isMaxLength(LIVE_AGENT_ACTIVITY_MAX_ITEMS),
  ),
});
export type LiveAgentActivity = typeof LiveAgentActivity.Type;
/** What the agent's own tool will not do until a person allows it. */
export const LiveAgentPermission = Schema.Struct({
  /** The same for as long as the tool asks this. */
  key: Label,
  /** The tool or the rule that asks, such as `bash`. */
  action: Label,
  /** What exactly it would do, such as the command or the files. */
  detail: Schema.optionalKey(ActivityText),
  reason: Schema.optionalKey(ActivityText),
  /** What the tool would stop asking about, when it can remember that. */
  always: Schema.optionalKey(ActivityText),
  /** Only the agent's own session can answer, so people are told where to go. */
  elsewhere: Schema.optionalKey(Schema.Boolean),
});
export type LiveAgentPermission = typeof LiveAgentPermission.Type;
/** The server holds this until someone answers, and the add-on repeats it while the tool still asks. */
export const LiveAgentPermissionRequest = Schema.Struct({
  id: DeliveryId,
  permission: LiveAgentPermission,
});
export type LiveAgentPermissionRequest = typeof LiveAgentPermissionRequest.Type;
export const LiveAgentPermissionDecision = Schema.Literals(["once", "always", "deny"]);
export type LiveAgentPermissionDecision = typeof LiveAgentPermissionDecision.Type;
export const LiveAgentPermissionResult = Schema.Struct({
  /** Null while nobody has answered. */
  decision: Schema.NullOr(LiveAgentPermissionDecision),
  /** Someone stopped the message this belongs to. */
  stop: Schema.optionalKey(Schema.Boolean),
});
export type LiveAgentPermissionResult = typeof LiveAgentPermissionResult.Type;
export const LiveAgentReport = Schema.Struct({
  id: DeliveryId,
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
    "room_full",
    "storage_failed",
  ]),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message() {
    return this.reason === "invalid_code"
      ? "This code was already used or has expired. Get a new one in LineCamp."
      : this.reason === "unauthorized"
        ? "LineCamp no longer accepts this agent. Connect it again from the room."
        : this.reason === "room_full"
          ? "No more agents can join with this invite. Get a new one in LineCamp, or remove an agent from the room."
          : `Live agent request failed: ${this.reason}.`;
  }
}
