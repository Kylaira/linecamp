import type { AuthEnvironmentScope } from "@linecamp/contracts/auth";
import type { AuthSessionId } from "@linecamp/contracts/baseSchemas";
import {
  CoordinatorSetupError,
  type CoordinatorSetupStatus,
} from "@linecamp/contracts/coordinatorSetup";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as DatabaseStorage from "../persistence/DatabaseStorage.ts";
import * as CoordinatorActivation from "./CoordinatorActivation.ts";
import * as CoordinatorPolicy from "./CoordinatorPolicy.ts";
import * as WorkspaceOwner from "./WorkspaceOwner.ts";
import * as HostLocalAdmin from "./HostLocalAdmin.ts";

type Caller = {
  readonly sessionId: AuthSessionId;
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
};
export class CoordinatorSetup extends Context.Service<
  CoordinatorSetup,
  {
    readonly status: (
      caller: Caller,
    ) => Effect.Effect<CoordinatorSetupStatus, CoordinatorSetupError>;
    readonly activate: (
      caller: Caller,
      revision: number,
    ) => Effect.Effect<CoordinatorSetupStatus, CoordinatorSetupError>;
    readonly reverse: (
      caller: Caller,
      revision: number,
    ) => Effect.Effect<CoordinatorSetupStatus, CoordinatorSetupError>;
  }
>()("linecamp/auth/CoordinatorSetup") {}

const decodeBlockers = Schema.decodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)));
const make = Effect.gen(function* () {
  const owner = yield* WorkspaceOwner.WorkspaceOwner;
  const admin = yield* HostLocalAdmin.HostLocalAdmin;
  const policy = yield* CoordinatorPolicy.CoordinatorPolicy;
  const activation = yield* CoordinatorActivation.CoordinatorActivation;
  const sql = yield* SqlClient.SqlClient;
  const restart = yield* DatabaseStorage.ServerRestart;
  const lock = yield* Semaphore.make(1);
  const scopes = ["access:write", "orchestration:operate"] as const;
  let restartingRevision: number | undefined;
  const authorize = Effect.fn("CoordinatorSetup.authorize")((caller: Caller) =>
    owner.requireOwner(caller, scopes).pipe(
      Effect.catchTags({
        WorkspaceOwnerError: (error) =>
          error.reason === "owner_required" ||
          error.reason === "session_unavailable" ||
          error.reason === "fresh_pairing_required"
            ? admin.requireHostLocalAdmin(caller, scopes)
            : Effect.fail(error),
      }),
      Effect.asVoid,
      Effect.mapError(
        (cause) => new CoordinatorSetupError({ reason: "authority_required", cause }),
      ),
    ),
  );
  const read = Effect.gen(function* () {
    const current = yield* policy.status;
    const parked = yield* policy.executionParked;
    const [pending] = yield* sql<{
      blockers_json: string;
    }>`SELECT blockers_json FROM coordinator_activation WHERE singleton = 1`;
    const blockers = pending ? yield* decodeBlockers(pending.blockers_json) : [];
    const state: CoordinatorSetupStatus["state"] =
      restartingRevision === current.revision
        ? "restarting"
        : current.pending
          ? blockers.length
            ? "blocked"
            : restart
              ? "pending"
              : "restart_required"
          : parked
            ? "restart_required"
            : current.enabled
              ? "enabled"
              : "setup";
    return {
      revision: current.revision,
      enforcement: current.pending
        ? ("pending" as const)
        : current.enabled
          ? ("enabled" as const)
          : ("off" as const),
      state,
      blockers,
      supervised: restart !== null,
    };
  }).pipe(Effect.mapError((cause) => new CoordinatorSetupError({ reason: "unavailable", cause })));
  const status = Effect.fn("CoordinatorSetup.status")(function* (caller: Caller) {
    yield* authorize(caller);
    const result = yield* read;
    yield* authorize(caller);
    return result;
  });
  const change = Effect.fn("CoordinatorSetup.change")(
    function* (caller: Caller, revision: number, reverse: boolean) {
      yield* authorize(caller);
      const before = yield* policy.status.pipe(
        Effect.mapError((cause) => new CoordinatorSetupError({ reason: "unavailable", cause })),
      );
      yield* (
        reverse ? activation.reverse(caller, revision) : activation.request(caller, revision)
      ).pipe(
        Effect.mapError(
          (error) =>
            new CoordinatorSetupError({
              cause: error,
              reason:
                error.reason === "stale_revision" ||
                error.reason === "already_enabled" ||
                error.reason === "authority_required"
                  ? error.reason
                  : "unavailable",
            }),
        ),
      );
      const result = yield* read;
      // A pending retry is a read, never another restart. Reconnect reconciles the durable revision.
      if (
        restart &&
        result.revision !== before.revision &&
        restartingRevision !== result.revision
      ) {
        restartingRevision = result.revision;
        yield* restart;
        return { ...result, state: "restarting" as const };
      }
      return result;
    },
    lock.withPermits(1),
    Effect.uninterruptible,
  );
  return CoordinatorSetup.of({
    status,
    activate: Effect.fn("CoordinatorSetup.activate")((caller, revision) =>
      change(caller, revision, false),
    ),
    reverse: Effect.fn("CoordinatorSetup.reverse")((caller, revision) =>
      change(caller, revision, true),
    ),
  });
});
export const layer = Layer.effect(CoordinatorSetup, make);
