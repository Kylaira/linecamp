import { expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@linecamp/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";

it.effect("finds the steps of a thread without reading every step", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations({ toMigrationInclusive: 188 });
    // The join and the other conditions are the ones of agentOfThread.
    const plan = yield* sql<{ detail: string }>`EXPLAIN QUERY PLAN
      SELECT m.id FROM workflow_steps s JOIN room_conversations c ON c.workflow_run_id = s.run_id
      JOIN room_messages m ON m.id = c.message_id, json_each(c.receipt_json, '$.profiles') p
      WHERE s.thread_id = ${"thread"} AND s.environment_id IS NULL
        AND s.name IN ('reply/' || p.key, 'task/' || p.key)`;
    expect(plan.map((step) => step.detail)).toContain(
      "SEARCH s USING INDEX workflow_steps_by_thread (thread_id=?)",
    );
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
