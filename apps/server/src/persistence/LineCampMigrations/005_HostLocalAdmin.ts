import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE host_local_admin_sessions (
    session_id TEXT PRIMARY KEY REFERENCES auth_sessions(session_id),
    expires_at TEXT NOT NULL
  )`;
});
