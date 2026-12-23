import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE agent_profiles (
    id TEXT PRIMARY KEY,
    owner_principal_id TEXT NOT NULL REFERENCES workspace_owner(principal_id),
    revision INTEGER NOT NULL CHECK(revision > 0),
    name TEXT NOT NULL,
    purpose TEXT NOT NULL,
    environment_id TEXT NOT NULL,
    model_selection_json TEXT NOT NULL,
    runtime_mode_ceiling TEXT NOT NULL,
    concurrency INTEGER NOT NULL CHECK(concurrency BETWEEN 1 AND 32),
    archived_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    create_request_json TEXT NOT NULL,
    create_result_json TEXT NOT NULL
  )`;
});
