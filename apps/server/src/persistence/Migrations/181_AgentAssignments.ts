import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE workflow_pool_caps (pool TEXT PRIMARY KEY, cap INTEGER NOT NULL CHECK(cap >= 0))`;
  yield* sql`INSERT INTO workflow_pool_caps(pool, cap) SELECT 'agent-profile:' || id, CASE WHEN archived_at IS NULL THEN concurrency ELSE 0 END FROM agent_profiles`;
  yield* sql`CREATE TABLE agent_assignments (
    id TEXT PRIMARY KEY,
    owner_principal_id TEXT NOT NULL REFERENCES workspace_owner(principal_id),
    profile_id TEXT NOT NULL REFERENCES agent_profiles(id),
    room_id TEXT REFERENCES rooms(id),
    workflow_run_id TEXT NOT NULL UNIQUE REFERENCES workflow_runs(run_id),
    request_json TEXT NOT NULL,
    receipt_json TEXT NOT NULL
  )`;
  yield* sql`CREATE INDEX agent_assignments_owner ON agent_assignments(owner_principal_id, id)`;
  yield* sql`CREATE INDEX agent_assignments_room ON agent_assignments(room_id, id)`;
});
