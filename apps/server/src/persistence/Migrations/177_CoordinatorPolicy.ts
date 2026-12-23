import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE coordinator_policy (
    singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
    enabled INTEGER NOT NULL CHECK(enabled IN (0, 1)),
    epoch TEXT NOT NULL CHECK(length(epoch) > 0),
    revision INTEGER NOT NULL CHECK(revision > 0),
    changed_at TEXT NOT NULL
  )`;
  yield* sql`INSERT INTO coordinator_policy (singleton, enabled, epoch, revision, changed_at)
    VALUES (1, 0, lower(hex(randomblob(32))), 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`;
});
