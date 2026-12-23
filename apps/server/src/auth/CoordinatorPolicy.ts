import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Result from "effect/Result";
import type * as Scope from "effect/Scope";
import * as Schema from "effect/Schema";
import * as SynchronizedRef from "effect/SynchronizedRef";
import * as SqlClient from "effect/sql/SqlClient";

const Policy = Schema.Struct({
  enabled: Schema.Boolean,
  pending: Schema.optional(Schema.Literal(true)),
  epoch: Schema.NonEmptyString,
  revision: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER })),
  changedAt: Schema.NonEmptyString,
});
type Policy = typeof Policy.Type;
const decodePolicy = Schema.decodeEffect(Policy);

export class CoordinatorPolicyUnavailable extends Schema.TaggedError<CoordinatorPolicyUnavailable>()(
  "CoordinatorPolicyUnavailable",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Coordinator policy could not be loaded. Restore the policy before retrying.";
  }
}

export class AutomaticRootDisabled extends Schema.TaggedError<AutomaticRootDisabled>()(
  "AutomaticRootDisabled",
  {},
) {
  override get message(): string {
    return "Automatic root work is disabled while the coordinator owns execution.";
  }
}

export class CoordinatorPolicy extends Context.Service<
  CoordinatorPolicy,
  {
    readonly status: Effect.Effect<Policy, CoordinatorPolicyUnavailable>;
    readonly registerStartupBlocker: (
      category: string,
      check: Effect.Effect<boolean>,
    ) => Effect.Effect<void, never, Scope.Scope>;
    readonly hasStartupBlocker: (category: string) => Effect.Effect<boolean>;
    readonly inspectStartupBlockers: Effect.Effect<ReadonlyArray<string>>;
    readonly executionParked: Effect.Effect<boolean>;
    readonly sealForRestart: Effect.Effect<void>;
    readonly requireNewWorkAllowed: Effect.Effect<
      void,
      CoordinatorPolicyUnavailable | AutomaticRootDisabled
    >;
    readonly reload: Effect.Effect<void, CoordinatorPolicyUnavailable>;
    readonly subscribeChanges: Effect.Effect<PubSub.Subscription<void>, never, Scope.Scope>;
    readonly requireAutomaticRootsAllowed: Effect.Effect<
      void,
      CoordinatorPolicyUnavailable | AutomaticRootDisabled
    >;
  }
>()("linecamp/auth/CoordinatorPolicy") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const changes = yield* PubSub.unbounded<void>();
  const read = Effect.gen(function* () {
    const rows = yield* sql<{
      enabled: string;
      epoch: string;
      revision: string;
      changedAt: string;
    }>`
      SELECT CAST(enabled AS TEXT) AS enabled, epoch, CAST(revision AS TEXT) AS revision, changed_at AS "changedAt" FROM coordinator_policy WHERE singleton = 1`;
    const row = rows[0];
    if (!row || (row.enabled !== "0" && row.enabled !== "1"))
      return yield* new CoordinatorPolicyUnavailable({ cause: "missing or invalid policy" });
    const pending = yield* sql`SELECT singleton FROM coordinator_activation WHERE singleton = 1`;
    if (pending.length > 0 && row.enabled === "1")
      return yield* new CoordinatorPolicyUnavailable({ cause: "inconsistent activation state" });
    return yield* decodePolicy({
      ...(pending.length > 0 ? { pending: true } : {}),
      ...row,
      enabled: row.enabled === "1",
      revision: Number(row.revision),
    });
  }).pipe(
    Effect.catchTags({
      SqlError: (cause) => new CoordinatorPolicyUnavailable({ cause }),
      SchemaError: (cause) => new CoordinatorPolicyUnavailable({ cause }),
    }),
  );
  const state = yield* SynchronizedRef.make<Result.Result<Policy, CoordinatorPolicyUnavailable>>(
    Result.succeed(yield* read),
  );
  const status = SynchronizedRef.get(state).pipe(Effect.flatMap(Effect.fromResult));
  const reload = SynchronizedRef.updateEffect(state, () => read.pipe(Effect.result)).pipe(
    Effect.andThen(PubSub.publish(changes, undefined)),
    Effect.andThen(status),
    Effect.asVoid,
    Effect.uninterruptible,
  );
  const startupChecks = new Map<symbol, { category: string; check: Effect.Effect<boolean> }>();
  let sealedForRestart = false;
  return CoordinatorPolicy.of({
    registerStartupBlocker: Effect.fn("CoordinatorPolicy.registerStartupBlocker")(
      (category, check) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            const key = Symbol(category);
            startupChecks.set(key, { category, check });
            return key;
          }),
          (key) =>
            Effect.sync(() => {
              startupChecks.delete(key);
            }),
        ).pipe(Effect.asVoid),
    ),
    hasStartupBlocker: Effect.fn("CoordinatorPolicy.hasStartupBlocker")((category) =>
      Effect.sync(() => [...startupChecks.values()].some((check) => check.category === category)),
    ),
    inspectStartupBlockers: Effect.suspend(() =>
      Effect.forEach(startupChecks.values(), ({ category, check }) =>
        check.pipe(Effect.map((blocked) => (blocked ? [category] : []))),
      ),
    ).pipe(Effect.map((entries) => entries.flat())),
    executionParked: Effect.sync(() => sealedForRestart),
    sealForRestart: Effect.sync(() => {
      sealedForRestart = true;
    }),
    requireNewWorkAllowed: status.pipe(
      Effect.flatMap((policy) =>
        policy.pending || sealedForRestart
          ? Effect.fail(new AutomaticRootDisabled({}))
          : Effect.void,
      ),
    ),
    status,
    reload,
    subscribeChanges: PubSub.subscribe(changes),
    requireAutomaticRootsAllowed: status.pipe(
      Effect.flatMap((policy) =>
        policy.enabled || policy.pending || sealedForRestart
          ? Effect.fail(new AutomaticRootDisabled({}))
          : Effect.void,
      ),
    ),
  });
});

export const layer = Layer.effect(CoordinatorPolicy, make);

// External publication never inherits owner/provider authority. Retain the original policy
// revision so an off/on/off transition cannot revive admitted work.
export const externalAdmission = Effect.gen(function* () {
  const policy = yield* CoordinatorPolicy;
  const initial = yield* policy.status;
  yield* policy.requireAutomaticRootsAllowed;
  if (initial.enabled || initial.pending) return yield* new AutomaticRootDisabled({});
  const check = policy.requireAutomaticRootsAllowed.pipe(
    Effect.andThen(policy.status),
    Effect.flatMap((current) =>
      current.enabled ||
      current.pending ||
      current.epoch !== initial.epoch ||
      current.revision !== initial.revision
        ? Effect.fail(new AutomaticRootDisabled({}))
        : Effect.void,
    ),
  );
  const invalidated: Effect.Effect<never, AutomaticRootDisabled | CoordinatorPolicyUnavailable> =
    Effect.scoped(
      Effect.gen(function* () {
        const changes = yield* policy.subscribeChanges;
        while (true) {
          yield* check;
          yield* PubSub.take(changes);
        }
      }),
    );
  const run = <A, E, R>(work: Effect.Effect<A, E, R>) =>
    Effect.raceFirst(
      check.pipe(
        Effect.andThen(work),
        Effect.tap(() => check),
      ),
      invalidated,
    );
  return { check, invalidated, run };
});
