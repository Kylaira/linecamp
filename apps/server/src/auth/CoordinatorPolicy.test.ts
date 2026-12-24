import * as NodeSqliteClient from "@linecamp/shared/nodeSqliteClient";
import PolicyMigration from "../persistence/LineCampMigrations/004_CoordinatorPolicy.ts";
import ActivationMigration from "../persistence/LineCampMigrations/006_CoordinatorActivation.ts";
import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as SqlClient from "effect/sql/SqlClient";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as CoordinatorPolicy from "./CoordinatorPolicy.ts";

const database = Sqlite.layerMemory.pipe(Layer.provide(NodeServices.layer));

it.effect(
  "defaults off, retains persisted state on restart, and invalidates on authoritative reload",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const policy = yield* CoordinatorPolicy.CoordinatorPolicy;
        const sql = yield* SqlClient.SqlClient;
        const initial = yield* policy.status;
        expect(initial.enabled).toBe(false);
        expect(initial.revision).toBe(1);
        expect(initial.epoch.length).toBeGreaterThan(0);
        yield* policy.requireAutomaticRootsAllowed;
        const changes = yield* policy.subscribeChanges;
        yield* sql`UPDATE coordinator_policy SET enabled = 1, epoch = 'activation-epoch', revision = 2,
      changed_at = '2026-12-21T00:00:00.000Z'`;
        yield* policy.reload;
        yield* PubSub.take(changes);
        const active = yield* policy.status;
        expect(active).toEqual({
          enabled: true,
          epoch: "activation-epoch",
          revision: 2,
          changedAt: "2026-12-21T00:00:00.000Z",
        });
        expect((yield* policy.requireAutomaticRootsAllowed.pipe(Effect.flip))._tag).toBe(
          "AutomaticRootDisabled",
        );
        const restarted = yield* Layer.build(Layer.fresh(CoordinatorPolicy.layer)).pipe(
          Effect.provideService(SqlClient.SafeIntegers, true),
        );
        expect(yield* Context.get(restarted, CoordinatorPolicy.CoordinatorPolicy).status).toEqual(
          active,
        );
        yield* policy.reload.pipe(Effect.provideService(SqlClient.SafeIntegers, true));
        expect(yield* policy.status).toEqual(active);
      }),
    ).pipe(Effect.provide(CoordinatorPolicy.layer.pipe(Layer.provideMerge(database)))),
);

it.effect(
  "fails closed on missing or malformed policy and recovers only after a valid reload",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const policy = yield* CoordinatorPolicy.CoordinatorPolicy;
        const sql = yield* SqlClient.SqlClient;
        yield* sql`DELETE FROM coordinator_policy`;
        expect((yield* policy.reload.pipe(Effect.flip))._tag).toBe("CoordinatorPolicyUnavailable");
        expect((yield* policy.requireAutomaticRootsAllowed.pipe(Effect.flip))._tag).toBe(
          "CoordinatorPolicyUnavailable",
        );
        expect(
          (yield* Layer.build(Layer.fresh(CoordinatorPolicy.layer)).pipe(Effect.flip))._tag,
        ).toBe("CoordinatorPolicyUnavailable");
        yield* sql`INSERT INTO coordinator_policy VALUES (1, 0, 'recovered-epoch', 3, '')`;
        expect((yield* policy.reload.pipe(Effect.flip))._tag).toBe("CoordinatorPolicyUnavailable");
        yield* sql`UPDATE coordinator_policy SET changed_at = '2026-12-21T00:00:00.000Z'`;
        yield* policy.reload;
        yield* policy.requireAutomaticRootsAllowed;
        expect((yield* policy.status).revision).toBe(3);
        yield* sql`UPDATE coordinator_policy SET revision = 9007199254740992`;
        expect((yield* policy.reload.pipe(Effect.flip))._tag).toBe("CoordinatorPolicyUnavailable");
      }),
    ).pipe(Effect.provide(CoordinatorPolicy.layer.pipe(Layer.provideMerge(database)))),
);

it.effect("activation migration preserves off and enabled policies and unrelated history", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* PolicyMigration;
    const original = yield* sql`SELECT * FROM coordinator_policy`;
    yield* sql`CREATE TABLE retained_history (id TEXT PRIMARY KEY, payload TEXT)`;
    yield* sql`INSERT INTO retained_history VALUES ('history', 'kept')`;
    yield* ActivationMigration;
    expect(yield* sql`SELECT * FROM coordinator_policy`).toEqual(original);
    expect(yield* sql`SELECT * FROM coordinator_activation`).toEqual([]);
    yield* sql`DROP TABLE coordinator_activation`;
    yield* sql`UPDATE coordinator_policy SET enabled = 1, epoch = 'accepted', revision = 18`;
    const enabled = yield* sql`SELECT * FROM coordinator_policy`;
    yield* ActivationMigration;
    expect(yield* sql`SELECT * FROM coordinator_policy`).toEqual(enabled);
    expect(yield* sql`SELECT * FROM retained_history`).toEqual([
      { id: "history", payload: "kept" },
    ]);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
