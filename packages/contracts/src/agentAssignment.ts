import { WorkflowRunStatus } from "./workflow.ts";
import * as Schema from "effect/Schema";
import { AgentProfile, AgentProfileId } from "./agentProfile.ts";
import { VerifiedTaskInput } from "./verifiedTasks.ts";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";

export const AGENT_ASSIGNMENT_WORKFLOW = "linecamp.agent-assignment";
export const AgentAssignmentId = TrimmedNonEmptyString.check(Schema.isMaxLength(128));
export const AgentAssignmentRequest = Schema.Struct({
  id: AgentAssignmentId,
  profileId: AgentProfileId,
  roomId: Schema.optionalKey(AgentAssignmentId),
  task: VerifiedTaskInput.mapFields(
    ({ model: _model, runtimeMode: _mode, environment: _environment, ...fields }) => fields,
  ),
});
export type AgentAssignmentRequest = typeof AgentAssignmentRequest.Type;
export const AgentAssignmentReceipt = Schema.Struct({
  id: AgentAssignmentId,
  profile: AgentProfile,
  roomId: Schema.NullOr(AgentAssignmentId),
  task: VerifiedTaskInput,
  workflowRunId: Schema.String,
  acceptedAt: Schema.String,
});
export type AgentAssignmentReceipt = typeof AgentAssignmentReceipt.Type;
export const AgentAssignmentListInput = Schema.Struct({
  profileId: Schema.optionalKey(AgentProfileId),
  roomId: Schema.optionalKey(AgentAssignmentId),
  after: Schema.NullOr(AgentAssignmentId),
});
export type AgentAssignmentListInput = typeof AgentAssignmentListInput.Type;
export const AgentAssignmentList = Schema.Struct({
  assignments: Schema.Array(AgentAssignmentReceipt),
  statuses: Schema.Record(Schema.String, WorkflowRunStatus),
  next: Schema.NullOr(AgentAssignmentId),
});
export type AgentAssignmentList = typeof AgentAssignmentList.Type;
export class AgentAssignmentError extends Schema.TaggedError<AgentAssignmentError>()(
  "AgentAssignmentError",
  {
    reason: Schema.Literals([
      "invalid_input",
      "not_found",
      "id_conflict",
      "coordinator_required",
      "profile_archived",
      "profile_unavailable",
      "remote_unsupported",
      "room_unavailable",
      "storage_failed",
      "execution_failed",
    ]),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Agent assignment failed: ${this.reason}.`;
  }
}
