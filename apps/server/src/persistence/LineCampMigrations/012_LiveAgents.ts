import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Codes and tokens are stored only as SHA-256 hashes.
  yield* sql`CREATE TABLE live_agents (
    profile_id TEXT PRIMARY KEY REFERENCES agent_profiles(id),
    code_hash TEXT UNIQUE,
    code_expires_at TEXT,
    token_hash TEXT UNIQUE,
    tool TEXT,
    host TEXT,
    session TEXT,
    connected_at TEXT,
    last_seen_at TEXT
  )`;
  yield* sql`CREATE TABLE live_agent_deliveries (
    id TEXT PRIMARY KEY,
    message_id TEXT NOT NULL REFERENCES room_messages(id),
    room_id TEXT NOT NULL REFERENCES rooms(id),
    profile_id TEXT NOT NULL REFERENCES live_agents(profile_id),
    profile_name TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('queued','sent','delivered','replied','failed','expired','cancelled')),
    created_at TEXT NOT NULL,
    claimed_at TEXT,
    updated_at TEXT NOT NULL,
    UNIQUE(message_id, profile_id)
  )`;
  yield* sql`CREATE INDEX live_agent_deliveries_open ON live_agent_deliveries(profile_id, status, created_at)`;
});
