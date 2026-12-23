import * as Schema from "effect/Schema";

export const CoordinatorBootstrap = Schema.Struct({
  enforcement: Schema.Literals(["off", "pending", "enabled"]),
  policyRevision: Schema.Int.check(
    Schema.isBetween({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
  ),
  accessAllowed: Schema.Boolean,
  restartRequired: Schema.optional(Schema.Literal(true)),
  ownerClaimed: Schema.Boolean,
  currentSessionIsOwner: Schema.Boolean,
  requiresFreshPairing: Schema.Boolean,
});
export type CoordinatorBootstrap = typeof CoordinatorBootstrap.Type;

export class CoordinatorTransportError extends Schema.TaggedError<CoordinatorTransportError>()(
  "CoordinatorTransportError",
  { reason: Schema.Literals(["access_denied", "unavailable"]) },
) {
  override get message(): string {
    return this.reason === "access_denied"
      ? "Coordinator access is not allowed."
      : "Coordinator authorization is unavailable.";
  }
}
