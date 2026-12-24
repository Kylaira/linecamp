import type { AuthEnvironmentScope } from "@linecamp/contracts/auth";
import type { AuthSessionId } from "@linecamp/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import { ServerOwnershipLease } from "../serverOwnership.ts";
import * as CoordinatorPolicy from "./CoordinatorPolicy.ts";
import * as WorkspaceOwner from "./WorkspaceOwner.ts";
import * as HostLocalAdmin from "./HostLocalAdmin.ts";

type Caller = {
  readonly sessionId: AuthSessionId;
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
};
export class ActivationError extends Schema.TaggedError<ActivationError>()("ActivationError", {
  reason: Schema.Literals([
    "stale_revision",
    "already_enabled",
    "ownership_required",
    "authority_required",
    "storage_failed",
  ]),
  cause: Schema.optional(Schema.Defect()),
}) {}
const isActivationError = Schema.is(ActivationError);
const storageError = (cause: unknown) =>
  isActivationError(cause) ? cause : new ActivationError({ reason: "storage_failed", cause });
export class CoordinatorActivation extends Context.Service<
  CoordinatorActivation,
  {
    readonly request: (
      caller: Caller,
      expectedRevision: number,
    ) => Effect.Effect<{ readonly restartRequired: true }, ActivationError>;
    readonly reverse: (
      caller: Caller,
      expectedRevision: number,
    ) => Effect.Effect<{ readonly restartRequired: true }, ActivationError>;
  }
>()("linecamp/auth/CoordinatorActivation") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const policy = yield* CoordinatorPolicy.CoordinatorPolicy;
  const owner = yield* WorkspaceOwner.WorkspaceOwner;
  const admin = yield* HostLocalAdmin.HostLocalAdmin;
  const random = yield* SecureRandom.SecureRandom;
  const lease = yield* ServerOwnershipLease;
  const scopes: ReadonlyArray<AuthEnvironmentScope> = ["access:write", "orchestration:operate"];
  const request = Effect.fn("CoordinatorActivation.request")(
    function* (caller: Caller, expectedRevision: number) {
      if (!lease) return yield* new ActivationError({ reason: "ownership_required" });
      yield* lease.assertHeld;
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* owner.requireOwner(caller, scopes).pipe(
            Effect.mapError(
              (cause) =>
                new ActivationError({
                  reason:
                    cause.reason === "storage_failed" ? "storage_failed" : "authority_required",
                  cause,
                }),
            ),
          );
          const [current] = yield* sql<{
            revision: string;
            enabled: string;
          }>`SELECT CAST(revision AS TEXT) AS revision, CAST(enabled AS TEXT) AS enabled FROM coordinator_policy WHERE singleton = 1`;
          if (!current || Number(current.revision) !== expectedRevision)
            return yield* new ActivationError({ reason: "stale_revision" });
          if (current.enabled === "1")
            return yield* new ActivationError({ reason: "already_enabled" });
          const pending = yield* sql`SELECT singleton FROM coordinator_activation`;
          if (pending.length > 0) return;
          const epoch = yield* random.uuidV4();
          yield* sql`INSERT INTO coordinator_activation(singleton, proposed_epoch, requested_pid) VALUES (1, ${epoch}, ${lease.pid})`;
          yield* sql`UPDATE coordinator_policy SET revision = revision + 1, changed_at = ${DateTime.formatIso(yield* DateTime.now)} WHERE singleton = 1`;
        }),
      );
      yield* policy.reload;
      return { restartRequired: true as const };
    },
    Effect.mapError(storageError),
    Effect.uninterruptible,
  );
  const reverse = Effect.fn("CoordinatorActivation.reverse")(
    function* (caller: Caller, expectedRevision: number) {
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* owner.requireOwner(caller, scopes).pipe(
            Effect.catchTags({
              WorkspaceOwnerError: (error) =>
                error.reason === "owner_required" ||
                error.reason === "session_unavailable" ||
                error.reason === "fresh_pairing_required"
                  ? admin.requireHostLocalAdmin(caller, scopes)
                  : Effect.fail(error),
            }),
            Effect.mapError(
              (cause) => new ActivationError({ reason: "authority_required", cause }),
            ),
          );
          const [current] = yield* sql<{
            revision: string;
          }>`SELECT CAST(revision AS TEXT) AS revision FROM coordinator_policy WHERE singleton = 1`;
          if (!current || Number(current.revision) !== expectedRevision)
            return yield* new ActivationError({ reason: "stale_revision" });
          yield* sql`DELETE FROM coordinator_activation WHERE singleton = 1`;
          yield* sql`UPDATE coordinator_policy SET enabled = 0, revision = revision + 1, changed_at = ${DateTime.formatIso(yield* DateTime.now)} WHERE singleton = 1`;
        }),
      );
      // Reversal never releases a startup gate or resumes recorded work inside this process.
      yield* policy.sealForRestart;
      yield* policy.reload;
      return { restartRequired: true as const };
    },
    Effect.mapError(storageError),
    Effect.uninterruptible,
  );
  return CoordinatorActivation.of({ request, reverse });
});
export const layer = Layer.effect(CoordinatorActivation, make);
