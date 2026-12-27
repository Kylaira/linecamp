import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // One browser per paired device. No reference to auth_sessions: upstream owns that table and may
  // rebuild it, so the alert service removes the rows of devices that are gone.
  yield* sql`CREATE TABLE web_push_subscriptions (
    session_id TEXT PRIMARY KEY,
    endpoint TEXT NOT NULL,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    created_at TEXT NOT NULL,
    refused INTEGER NOT NULL DEFAULT 0
  )`;
  yield* sql`CREATE TRIGGER web_push_role_revoked AFTER UPDATE OF revoked_at ON workspace_owner_sessions
    WHEN NEW.revoked_at IS NOT NULL
    BEGIN
      DELETE FROM web_push_subscriptions WHERE session_id = NEW.session_id;
    END`;
  // A device that never had a role is removed by a row that is revoked from the start.
  yield* sql`CREATE TRIGGER web_push_role_removed AFTER INSERT ON workspace_owner_sessions
    WHEN NEW.revoked_at IS NOT NULL
    BEGIN
      DELETE FROM web_push_subscriptions WHERE session_id = NEW.session_id;
    END`;
});
