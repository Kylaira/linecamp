import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE coordinator_activation (
    singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
    proposed_epoch TEXT NOT NULL CHECK(length(proposed_epoch) > 0),
    requested_pid INTEGER NOT NULL CHECK(requested_pid > 0),
    blockers_json TEXT NOT NULL DEFAULT '[]',
    inspected_pid INTEGER CHECK(inspected_pid > 0)
  )`;
});
