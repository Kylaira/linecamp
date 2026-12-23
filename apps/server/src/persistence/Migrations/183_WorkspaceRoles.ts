import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE workspace_owner_sessions ADD COLUMN role TEXT NOT NULL DEFAULT 'owner' CHECK(role IN ('owner', 'controller', 'viewer'))`;
});
