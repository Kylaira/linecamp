import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE workspace_owner (
    singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
    principal_id TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL
  )`;
  yield* sql`CREATE TABLE workspace_owner_sessions (
    session_id TEXT PRIMARY KEY REFERENCES auth_sessions(session_id),
    principal_id TEXT NOT NULL REFERENCES workspace_owner(principal_id),
    bound_at TEXT NOT NULL,
    bound_by_session_id TEXT NOT NULL REFERENCES auth_sessions(session_id),
    revision INTEGER NOT NULL DEFAULT 1,
    revoked_at TEXT
  )`;
});
