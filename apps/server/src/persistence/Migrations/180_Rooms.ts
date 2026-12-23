import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE rooms (id TEXT PRIMARY KEY, owner_principal_id TEXT NOT NULL REFERENCES workspace_owner(principal_id), title TEXT NOT NULL, archived_at TEXT, created_at TEXT NOT NULL, create_request TEXT NOT NULL, create_result TEXT NOT NULL)`;
  yield* sql`CREATE INDEX rooms_owner ON rooms(owner_principal_id, id)`;
  yield* sql`CREATE TABLE room_members (room_id TEXT NOT NULL REFERENCES rooms(id), profile_id TEXT NOT NULL REFERENCES agent_profiles(id), PRIMARY KEY(room_id, profile_id))`;
  yield* sql`CREATE TABLE room_messages (sequence INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, room_id TEXT NOT NULL REFERENCES rooms(id), author_principal_id TEXT NOT NULL REFERENCES workspace_owner(principal_id), text TEXT NOT NULL, parent_id TEXT REFERENCES room_messages(id), created_at TEXT NOT NULL, request TEXT NOT NULL)`;
  yield* sql`CREATE INDEX room_messages_history ON room_messages(room_id, sequence)`;
});
