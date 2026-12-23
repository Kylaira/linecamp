import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE auth_sessions ADD COLUMN audience TEXT NOT NULL DEFAULT 'unknown' CHECK (audience IN ('client', 'agent', 'mcp', 'peer', 'unknown'))`;
  yield* sql`ALTER TABLE auth_pairing_links ADD COLUMN audience TEXT NOT NULL DEFAULT 'unknown' CHECK (audience IN ('client', 'agent', 'mcp', 'peer', 'unknown'))`;
});
