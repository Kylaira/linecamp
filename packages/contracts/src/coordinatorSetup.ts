import * as Schema from "effect/Schema";

export const CoordinatorSetupStatus = Schema.Struct({
  revision: Schema.Int,
  enforcement: Schema.Literals(["off", "pending", "enabled"]),
  state: Schema.Literals([
    "setup",
    "pending",
    "blocked",
    "restarting",
    "restart_required",
    "enabled",
  ]),
  blockers: Schema.Array(Schema.String),
  supervised: Schema.Boolean,
});
export type CoordinatorSetupStatus = typeof CoordinatorSetupStatus.Type;
export const CoordinatorSetupChange = Schema.Struct({ expectedRevision: Schema.Int });
export type CoordinatorSetupChange = typeof CoordinatorSetupChange.Type;
export class CoordinatorSetupError extends Schema.TaggedError<CoordinatorSetupError>()(
  "CoordinatorSetupError",
  {
    cause: Schema.optional(Schema.Defect()),
    reason: Schema.Literals([
      "authority_required",
      "stale_revision",
      "unavailable",
      "already_enabled",
    ]),
  },
) {
  override get message(): string {
    return "Coordinator setup could not complete. Refresh status before retrying.";
  }
}
