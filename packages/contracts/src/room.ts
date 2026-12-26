import { WorkflowRunStatus } from "./workflow.ts";
import * as Schema from "effect/Schema";
import { ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { AgentProfileId } from "./agentProfile.ts";
import { LiveAgentDeliveryStatus } from "./liveAgent.ts";
export const RoomId = TrimmedNonEmptyString.check(Schema.isMaxLength(128));
const MessageId = TrimmedNonEmptyString.check(Schema.isMaxLength(512));
const Cursor = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
export const Room = Schema.Struct({
  id: RoomId,
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  archivedAt: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  /** The project that tasks from this room run in. Null or absent means no project. */
  taskProjectId: Schema.optionalKey(Schema.NullOr(ProjectId)),
  /** How many times in a row agents may pass work to each other here. 0 or absent means never. */
  agentHandoffs: Schema.optionalKey(Schema.Int),
});
export type Room = typeof Room.Type;
export const RoomCreate = Schema.Struct({ id: RoomId, title: Room.fields.title });
export type RoomCreate = typeof RoomCreate.Type;
export const RoomAssignmentResult = Schema.Struct({
  assignmentId: Schema.String,
  workflowRunId: Schema.String,
  profileName: Schema.String,
  status: Schema.Literals(["completed", "stopped", "skipped", "cancelled"]),
  verdict: Schema.NullOr(Schema.Literals(["passed", "failed"])),
});
export type RoomAssignmentResult = typeof RoomAssignmentResult.Type;
export const ROOM_CONVERSATION_WORKFLOW = "room-conversation";
/** Work an agent took from a room message, which runs in a thread of its own. */
export const RoomTask = Schema.Struct({
  title: Schema.String,
  status: Schema.Literals(["queued", "working", "done", "failed", "cancelled"]),
  environmentId: Schema.optional(Schema.NullOr(Schema.String)),
  threadId: Schema.NullOr(Schema.String),
});
export type RoomTask = typeof RoomTask.Type;
export const RoomAgentReply = Schema.Struct({
  profileId: AgentProfileId,
  profileName: Schema.String,
  workflowRunId: Schema.String,
  environmentId: Schema.optional(Schema.NullOr(Schema.String)),
  threadId: Schema.NullOr(Schema.String),
  runId: Schema.NullOr(Schema.String),
  status: Schema.Literals(["completed", "failed", "stopped", "cancelled", "skipped"]),
  /** The title of the task this is the result of. */
  taskTitle: Schema.optional(Schema.NullOr(Schema.String)),
});
/** What became of an agent's message that names other agents. */
export const RoomHandoff = Schema.Struct({
  /** `limit` and `failed` wait for a person, who can still send it. */
  status: Schema.Literals(["none", "sent", "limit", "failed", "stopped"]),
  to: Schema.Array(Schema.Struct({ profileId: AgentProfileId, profileName: Schema.String })),
});
export type RoomHandoff = typeof RoomHandoff.Type;
export const RoomAgentRequest = Schema.Struct({
  workflowRunId: Schema.String,
  status: WorkflowRunStatus,
  recipients: Schema.Array(
    Schema.Struct({
      profileId: AgentProfileId,
      profileName: Schema.String,
      environmentId: Schema.optional(Schema.NullOr(Schema.String)),
      threadId: Schema.NullOr(Schema.String),
      runId: Schema.NullOr(Schema.String),
      task: Schema.optional(Schema.NullOr(RoomTask)),
    }),
  ),
});
export const RoomMessage = Schema.Struct({
  agentRequest: Schema.optional(Schema.NullOr(RoomAgentRequest)),
  agentReply: Schema.optional(Schema.NullOr(RoomAgentReply)),
  /** Where this message stands with each live agent it was sent to. */
  liveRequests: Schema.optional(
    Schema.Array(
      Schema.Struct({
        profileId: AgentProfileId,
        profileName: Schema.String,
        status: LiveAgentDeliveryStatus,
        task: Schema.optional(Schema.NullOr(RoomTask)),
      }),
    ),
  ),
  /** On an agent's message: which agents it asked for something. */
  handoff: Schema.optional(Schema.NullOr(RoomHandoff)),
  /** The person's message that work between agents goes back to. */
  chainId: Schema.optional(Schema.NullOr(MessageId)),
  id: MessageId,
  assignment: Schema.optional(Schema.NullOr(RoomAssignmentResult)),
  roomId: RoomId,
  sequence: Cursor,
  authorPrincipalId: Schema.String,
  text: Schema.String,
  parentId: Schema.NullOr(MessageId),
  createdAt: Schema.String,
});
export type RoomMessage = typeof RoomMessage.Type;
export const RoomPost = Schema.Struct({
  mentionProfileIds: Schema.optionalKey(
    Schema.Array(AgentProfileId).check(Schema.isMaxLength(100)),
  ),
  // A shell add-on reads a connected agent's message ID as one line of text.
  id: RoomId.check(Schema.isPattern(/^[^\p{Cc}]+$/u)),
  roomId: RoomId,
  text: TrimmedNonEmptyString.check(Schema.isMaxLength(16000)),
  parentId: Schema.NullOr(MessageId),
});
export type RoomPost = typeof RoomPost.Type;
export const RoomHistoryInput = Schema.Struct({
  roomId: RoomId,
  after: Cursor,
  latest: Schema.optionalKey(Schema.Boolean),
});
export type RoomHistoryInput = typeof RoomHistoryInput.Type;
export const RoomHistory = Schema.Struct({
  messages: Schema.Array(RoomMessage),
  next: Cursor,
  hasMore: Schema.Boolean,
  hasPrevious: Schema.optionalKey(Schema.Boolean),
});
export type RoomHistory = typeof RoomHistory.Type;
export const RoomListInput = Schema.Struct({ after: Schema.NullOr(RoomId) });
export type RoomListInput = typeof RoomListInput.Type;
export const RoomList = Schema.Struct({ rooms: Schema.Array(Room), next: Schema.NullOr(RoomId) });
export type RoomList = typeof RoomList.Type;
export const RoomSetArchived = Schema.Struct({ roomId: RoomId, archived: Schema.Boolean });
export type RoomSetArchived = typeof RoomSetArchived.Type;
export const RoomSetTaskProject = Schema.Struct({
  roomId: RoomId,
  projectId: Schema.NullOr(ProjectId),
});
export type RoomSetTaskProject = typeof RoomSetTaskProject.Type;
export const ROOM_AGENT_HANDOFFS_MAX = 6;
/** What the apps offer first when an Owner turns this on. */
export const ROOM_AGENT_HANDOFFS_DEFAULT = 3;
export const RoomSetAgentHandoffs = Schema.Struct({
  roomId: RoomId,
  limit: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(0),
    Schema.isLessThanOrEqualTo(ROOM_AGENT_HANDOFFS_MAX),
  ),
});
export type RoomSetAgentHandoffs = typeof RoomSetAgentHandoffs.Type;
/** One message in work that agents pass to each other. */
export const RoomHandoffTarget = Schema.Struct({ roomId: RoomId, messageId: MessageId });
export type RoomHandoffTarget = typeof RoomHandoffTarget.Type;
export const RoomSetMember = Schema.Struct({
  roomId: RoomId,
  profileId: AgentProfileId,
  present: Schema.Boolean,
});
export type RoomSetMember = typeof RoomSetMember.Type;
export const RoomDetail = Schema.Struct({ room: Room, memberIds: Schema.Array(AgentProfileId) });
export type RoomDetail = typeof RoomDetail.Type;
export class RoomError extends Schema.TaggedError<RoomError>()("RoomError", {
  reason: Schema.Literals([
    "not_found",
    "invalid_input",
    "id_conflict",
    "archived",
    "invalid_parent",
    "invalid_member",
    "invalid_project",
    "member_limit",
    "storage_failed",
    "execution_unavailable",
  ]),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message() {
    return `Room request failed: ${this.reason}.`;
  }
}
