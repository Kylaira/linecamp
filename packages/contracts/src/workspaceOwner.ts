import * as Schema from "effect/Schema";
import { AuthClientMetadataDeviceType } from "./auth.ts";
import { AuthSessionId } from "./baseSchemas.ts";

export const WorkspaceRole = Schema.Literals(["owner", "controller", "viewer"]);
export type WorkspaceRole = typeof WorkspaceRole.Type;
export const workspaceRoleAllowsScope = (role: WorkspaceRole, scope: string): boolean =>
  role === "owner" ||
  ["orchestration:read", "filesystem:read", "terminal:read"].includes(scope) ||
  (role === "controller" &&
    [
      "orchestration:operate",
      "terminal:operate",
      "filesystem:write",
      "source-control:write",
      "preview:operate",
    ].includes(scope));

export const WorkspaceOwnerStatus = Schema.Struct({
  claimed: Schema.Boolean,
  currentSessionIsOwner: Schema.Boolean,
  currentRole: Schema.optional(Schema.NullOr(WorkspaceRole)),
});
export type WorkspaceOwnerStatus = typeof WorkspaceOwnerStatus.Type;
export const WorkspaceOwnerBinding = Schema.Struct({
  sessionId: AuthSessionId,
  boundAt: Schema.String,
  boundBySessionId: AuthSessionId,
  active: Schema.Boolean,
  role: Schema.optional(WorkspaceRole),
});
export type WorkspaceOwnerBinding = typeof WorkspaceOwnerBinding.Type;
export const WorkspaceOwnerClient = Schema.Struct({
  sessionId: AuthSessionId,
  label: Schema.NullOr(Schema.String),
  current: Schema.Boolean,
  bound: Schema.Boolean,
  role: Schema.optional(WorkspaceRole),
  expiresAt: Schema.String,
  /** What tells two devices with the same name apart. Older servers omit it. */
  device: Schema.optional(
    Schema.Struct({
      deviceType: AuthClientMetadataDeviceType,
      os: Schema.optional(Schema.String),
      browser: Schema.optional(Schema.String),
      connected: Schema.Boolean,
      lastConnectedAt: Schema.NullOr(Schema.String),
    }),
  ),
});
export type WorkspaceOwnerClient = typeof WorkspaceOwnerClient.Type;
export class WorkspaceOwnerError extends Schema.TaggedError<WorkspaceOwnerError>()(
  "WorkspaceOwnerError",
  {
    cause: Schema.optional(Schema.Defect()),
    reason: Schema.Literals([
      "owner_required",
      "binding_revoked",
      "already_claimed",
      "session_unavailable",
      "last_owner_binding",
      "fresh_pairing_required",
      "storage_failed",
    ]),
  },
) {
  override get message(): string {
    return this.reason === "fresh_pairing_required"
      ? "Pair this client again using a new local pairing code before setting up workspace ownership."
      : `Workspace ownership request failed: ${this.reason}.`;
  }
}

export const WorkspaceOwnerAccess = Schema.NullOr(
  Schema.Struct({
    sessionId: AuthSessionId,
    bindingRevision: Schema.String,
    role: Schema.optional(WorkspaceRole),
  }),
);
export type WorkspaceOwnerAccess = typeof WorkspaceOwnerAccess.Type;
