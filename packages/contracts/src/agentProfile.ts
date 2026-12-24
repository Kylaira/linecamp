import * as Schema from "effect/Schema";
import { EnvironmentId, ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";
import { RuntimeMode } from "./providerPolicy.ts";

export const AgentProfileId = TrimmedNonEmptyString.check(Schema.isMaxLength(128));
const Revision = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));
const Fields = {
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  purpose: Schema.String.check(Schema.isMaxLength(16000)),
  environmentId: EnvironmentId,
  modelSelection: ModelSelection,
  runtimeModeCeiling: RuntimeMode,
  concurrency: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 32 })),
};
export const AgentProfile = Schema.Struct({
  id: AgentProfileId,
  ...Fields,
  /** Answers from a session that is already running, so it has no model or machine to choose. */
  live: Schema.optionalKey(Schema.Boolean),
  revision: Revision,
  archivedAt: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type AgentProfile = typeof AgentProfile.Type;
export const AgentProfileCreate = Schema.Struct({
  id: AgentProfileId,
  ...Fields,
  concurrency: Schema.optionalKey(Fields.concurrency),
});
export type AgentProfileCreate = typeof AgentProfileCreate.Type;
export const AgentProfileUpdate = Schema.Struct({
  id: AgentProfileId,
  expectedRevision: Revision,
  ...Fields,
});
export type AgentProfileUpdate = typeof AgentProfileUpdate.Type;
export const AgentProfileSetArchived = Schema.Struct({
  id: AgentProfileId,
  expectedRevision: Revision,
  archived: Schema.Boolean,
});
export type AgentProfileSetArchived = typeof AgentProfileSetArchived.Type;
export const AgentProfileReadinessInput = Schema.Struct({
  id: AgentProfileId,
  projectId: Schema.optionalKey(ProjectId),
});
export type AgentProfileReadinessInput = typeof AgentProfileReadinessInput.Type;
export const AgentProfileReadiness = Schema.Struct({
  profileId: AgentProfileId,
  profileRevision: Revision,
  checkedAt: Schema.String,
  status: Schema.Literals(["configuration_ready", "ready", "blocked", "unknown"]),
  reason: Schema.Literals([
    "configuration_ready",
    "ready",
    "archived",
    "host_missing",
    "host_offline",
    "host_expired",
    "host_denied",
    "provider_missing",
    "provider_disabled",
    "provider_unavailable",
    "authentication_required",
    "model_unavailable",
    "model_unknown",
    "options_unsupported",
    "runtime_mode_blocked",
    "project_missing",
    "project_unknown",
    "remote_verification_unsupported",
    "unknown",
  ]),
  providerAvailable: Schema.NullOr(Schema.Boolean),
  verifiedTaskReady: Schema.Boolean,
});
export type AgentProfileReadiness = typeof AgentProfileReadiness.Type;
export class AgentProfileError extends Schema.TaggedError<AgentProfileError>()(
  "AgentProfileError",
  {
    reason: Schema.Literals([
      "not_found",
      "revision_conflict",
      "id_conflict",
      "invalid_profile",
      "storage_failed",
      "catalog_unavailable",
    ]),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Agent profile request failed: ${this.reason}.`;
  }
}

export const AgentProfileRemoteCatalogInput = Schema.Struct({
  environmentId: EnvironmentId,
  search: Schema.String.check(Schema.isMaxLength(200)),
  runtimeModeCeiling: RuntimeMode,
});
export type AgentProfileRemoteCatalogInput = typeof AgentProfileRemoteCatalogInput.Type;

export const AgentProfileRemoteProjectsInput = Schema.Struct({
  environmentId: EnvironmentId,
  cursor: Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
});
export type AgentProfileRemoteProjectsInput = typeof AgentProfileRemoteProjectsInput.Type;
export const AgentProfileRemoteProjects = Schema.Struct({
  projects: Schema.Array(
    Schema.Struct({
      id: ProjectId,
      title: Schema.String,
      workspaceRoot: Schema.String,
    }),
  ),
  nextCursor: Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
});
export type AgentProfileRemoteProjects = typeof AgentProfileRemoteProjects.Type;
