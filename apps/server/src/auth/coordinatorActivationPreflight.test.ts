import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as HostProcess from "@linecamp/shared/HostProcess";
import * as ServerConfig from "../config.ts";
import { acquireServerOwnership } from "../serverOwnership.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as ProcessRunner from "../processRunner.ts";
import * as Sqlite from "../persistence/Sqlite.ts";

const Result = Schema.Struct({
  allowed: Schema.Boolean,
  policy: Schema.Struct({
    enabled: Schema.Boolean,
    pending: Schema.optional(Schema.Boolean),
    epoch: Schema.String,
    revision: Schema.Number,
  }),
});
const decodeResult = Schema.decodeEffect(Schema.fromJsonString(Result));
const fixture = Effect.fn("activationFixture")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const runner = yield* ProcessRunner.ProcessRunner;
  const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "lc-activation-boundary-" });
  const entry = yield* path.fromFileUrl(
    new URL("../../testkit/CoordinatorActivationProcess.ts", import.meta.url),
  );
  const run = Effect.fn("activationFixture.run")(function* (operation: string) {
    const result = yield* runner.run({
      command: process.execPath,
      args: [entry, baseDir, operation],
      maxOutputBytes: 32_768,
    });
    expect(result.code, result.stderr).toBe(0);
    const line = result.stdout.trim().split("\n").at(-1)!;
    return yield* decodeResult(line);
  });
  const database = Sqlite.layerFromPath(path.join(baseDir, "userdata", "statev2.sqlite"));
  return { run, database, baseDir, entry };
});
const platform = ProcessRunner.layer.pipe(
  Layer.provideMerge(NodeServices.layer),
  Layer.provideMerge(NodeCrypto.layer),
);

// Fill schema-required bookkeeping fields; each case explicitly supplies the execution state.
const seed = Effect.fn("activationFixture.seed")(function* (
  table: string,
  values: Record<string, string | number | null>,
) {
  const sql = yield* SqlClient.SqlClient;
  const columns = yield* sql.unsafe<{
    name: string;
    type: string;
    notnull: number;
    pk: number;
    dflt_value: string | null;
  }>(`PRAGMA table_info(${table})`);
  const row: Record<string, string | number | null> = {};
  for (const column of columns) {
    if ((column.notnull || column.pk) && column.dflt_value === null)
      row[column.name] =
        column.type === "INTEGER" ? 1 : column.name.endsWith("_json") ? "{}" : "fixture";
  }
  yield* sql`INSERT INTO ${sql(table)} ${sql.insert({ ...row, ...values })}`;
});

it.live(
  "only a new exclusively owning process commits the proposed epoch; reversal and ordinary restarts retain history",
  () =>
    Effect.gen(function* () {
      const { run, database } = yield* fixture();
      const pending = yield* run("request");
      expect(pending.allowed).toBe(false);
      expect(pending.policy.pending).toBe(true);
      const enabled = yield* run("preflight");
      expect(enabled.allowed).toBe(true);
      expect(enabled.policy.enabled).toBe(true);
      expect(enabled.policy.epoch).not.toBe(pending.policy.epoch);
      expect(enabled.policy.revision).toBe(pending.policy.revision + 1);
      expect((yield* run("preflight")).policy).toEqual(enabled.policy);
      const reversed = yield* run("reverse");
      expect(reversed.allowed).toBe(false);
      expect(reversed.policy.enabled).toBe(false);
      expect(reversed.policy.epoch).toBe(enabled.policy.epoch);
      expect((yield* run("preflight")).allowed).toBe(true);
      const nextPending = yield* run("request");
      expect(nextPending.allowed).toBe(false);
      const reenabled = yield* run("preflight");
      expect(reenabled.allowed).toBe(true);
      expect(reenabled.policy.epoch).not.toBe(enabled.policy.epoch);
      const history = yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* sql`SELECT principal_id FROM workspace_owner`;
      }).pipe(Effect.provide(database));
      expect(history).toHaveLength(1);
    }).pipe(Effect.provide(platform), Effect.scoped),
);

const cases = [
  {
    category: "workflow_cleanup_unverified",
    rows: [["workflow_runs", { status: "cancelled", ended_at: "2026-12-22T00:00:00Z" }]],
  },
  {
    category: "provider_threads",
    rows: [["orchestration_v2_projection_provider_threads", { status: "active" }]],
  },
  {
    category: "delegated_results",
    rows: [
      [
        "orchestration_v2_projection_subagents",
        { status: "completed", origin: "app_owned", completion_delivery_state: "pending" },
      ],
    ],
  },
  {
    category: "delegated_delivery",
    rows: [
      [
        "orchestration_v2_projection_runs",
        {
          status: "completed",
          payload_json:
            '{"delegatedCompletion":{"disposition":"open","delivery":{"messageId":"late"}}}',
        },
      ],
    ],
  },
  {
    category: "unread_steers",
    rows: [
      [
        "orchestration_v2_projection_turn_items",
        { status: "pending", type: "user_message", payload_json: '{"inputIntent":"steer"}' },
      ],
    ],
  },
  {
    category: "background_items",
    rows: [
      ["orchestration_v2_projection_turn_items", { status: "running", type: "command_execution" }],
    ],
  },
  {
    category: "workflow_cancellation",
    rows: [
      ["workflow_runs", { status: "cancelled", ended_at: "2026-12-22T00:00:00Z" }],
      ["workflow_steps", { status: "running" }],
    ],
  },
  { category: "workflows", rows: [["workflow_runs", { status: "waiting", ended_at: null }]] },
  { category: "provider_work", rows: [["orchestration_v2_projection_runs", { status: "queued" }]] },
  {
    category: "provider_sessions",
    rows: [["orchestration_v2_projection_provider_sessions", { status: "ready" }]],
  },
  {
    category: "provider_turns",
    rows: [["orchestration_v2_projection_provider_turns", { status: "running" }]],
  },
  {
    category: "runtime_requests",
    rows: [["orchestration_v2_projection_runtime_requests", { status: "pending" }]],
  },
  {
    category: "delegated_tasks",
    rows: [["orchestration_v2_projection_subagents", { status: "waiting" }]],
  },
  {
    category: "provider_background_work",
    rows: [
      [
        "orchestration_v2_projection_provider_threads",
        {
          status: "idle",
          payload_json: '{"pendingBackgroundTasks":[{"taskId":"late","kind":"command"}]}',
        },
      ],
    ],
  },
  {
    category: "execution_outbox",
    rows: [
      [
        "orchestration_v2_effect_outbox",
        {
          status: "pending",
          effect_type: "provider-runtime.continue",
          payload_json: '{"type":"provider-runtime.continue","sourceRunId":"fixture"}',
        },
      ],
    ],
  },
  {
    category: "webhook_dispatch",
    rows: [
      ["scheduled_tasks", { task_id: "fixture", last_run_status: "succeeded" }],
      ["scheduled_task_webhook_pending", { task_id: "fixture", state: "pending" }],
    ],
  },
  { category: "scheduled_occurrence", rows: [["scheduled_tasks", { last_run_status: "running" }]] },
  { category: "settle_scripts", rows: [["pending_settle_scripts", {}]] },
] satisfies ReadonlyArray<{
  category: string;
  rows: Array<[string, Record<string, string | number | null>]>;
}>;

it.live.each(cases)(
  "preserves late durable $category work and remains pending after restart",
  ({ category, rows }) =>
    Effect.gen(function* () {
      const { run, database } = yield* fixture();
      const pending = yield* run("request");
      yield* Effect.forEach(rows, ([table, values]) => seed(table, values)).pipe(
        Effect.provide(database),
      );
      const blocked = yield* run("preflight");
      expect(blocked.allowed).toBe(false);
      expect(blocked.policy).toEqual(pending.policy);
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const [state] = yield* sql<{
          blockers_json: string;
        }>`SELECT blockers_json FROM coordinator_activation`;
        expect(state!.blockers_json).toContain(category);
        for (const [table] of rows) expect(yield* sql`SELECT * FROM ${sql(table)}`).toHaveLength(1);
      }).pipe(Effect.provide(database));
    }).pipe(Effect.provide(platform), Effect.scoped),
);

it.live("inspection failure stays recoverably pending and completed history does not block", () =>
  Effect.gen(function* () {
    const { run, database } = yield* fixture();
    yield* run("request");
    yield* seed("workflow_runs", { status: "completed", ended_at: "2026-12-22T00:00:00Z" }).pipe(
      Effect.provide(database),
    );
    expect((yield* run("preflight")).allowed).toBe(true);
    yield* run("reverse");
    yield* run("request");
    // Corrupt only this disposable database to exercise an unavailable authoritative store.
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`DROP TABLE pending_settle_scripts`;
    }).pipe(Effect.provide(database));
    expect((yield* run("preflight")).allowed).toBe(false);
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      expect(
        (yield* sql<{
          blockers_json: string;
        }>`SELECT blockers_json FROM coordinator_activation`)[0]!.blockers_json,
      ).toContain("inspection_failed");
      expect(yield* sql`SELECT * FROM workflow_runs`).toHaveLength(1);
    }).pipe(Effect.provide(database));
  }).pipe(Effect.provide(platform), Effect.scoped),
);

it.live("exclusive ownership prevents a competing process from inspecting or enabling", () =>
  Effect.gen(function* () {
    const { run, baseDir, entry, database } = yield* fixture();
    const pending = yield* run("request");
    yield* Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      yield* acquireServerOwnership(config.serverRuntimeStatePath);
      const runner = yield* ProcessRunner.ProcessRunner;
      const other = yield* runner.run({
        command: process.execPath,
        args: [entry, baseDir, "preflight"],
        maxOutputBytes: 32_768,
      });
      expect(other.code).not.toBe(0);
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        expect(
          (yield* sql<{ enabled: number }>`SELECT enabled FROM coordinator_policy`)[0]!.enabled,
        ).toBe(0);
        expect(yield* sql`SELECT * FROM coordinator_activation`).toHaveLength(1);
      }).pipe(Effect.provide(database));
    }).pipe(
      Effect.provide(ServerConfig.layerTest(baseDir, baseDir)),
      Effect.provideService(HostProcess.HomeDirectory, baseDir),
      Effect.scoped,
    );
    const enabled = yield* run("preflight");
    expect(enabled.allowed).toBe(true);
    expect(enabled.policy.revision).toBe(pending.policy.revision + 1);
  }).pipe(Effect.provide(platform), Effect.scoped),
);

// There is no authoritative read-only relay inventory in the current protocol. Linked
// environments are unknown even if the remote queue is actually empty; never wake to inspect.
it.live.each([
  { operation: "request-relay-linked", category: "relay_held_work_unverified" },
  { operation: "request-relay-partial", category: "relay_held_work_unverified" },
  { operation: "request-relay-empty-value", category: "relay_held_work_unverified" },
  { operation: "request-relay-unreadable", category: "relay_link_inspection_failed" },
])(
  "relay inspection $operation remains recoverably blocked across a real process boundary",
  ({ operation, category }) =>
    Effect.gen(function* () {
      const { run, database } = yield* fixture();
      const pending = yield* run(operation);
      const blocked = yield* run("preflight");
      expect(blocked.allowed).toBe(false);
      expect(blocked.policy).toEqual(pending.policy);
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const [state] = yield* sql<{
          blockers_json: string;
        }>`SELECT blockers_json FROM coordinator_activation`;
        expect(state!.blockers_json).toContain(category);
        expect(yield* sql`SELECT * FROM workspace_owner`).toHaveLength(1);
      }).pipe(Effect.provide(database));
      expect((yield* run("preflight")).allowed).toBe(false);
      const reversed = yield* run("reverse");
      expect(reversed.policy.enabled).toBe(false);
      expect(reversed.policy.epoch).toBe(pending.policy.epoch);
      expect(reversed.policy.pending).toBeUndefined();
    }).pipe(Effect.provide(platform), Effect.scoped),
);
