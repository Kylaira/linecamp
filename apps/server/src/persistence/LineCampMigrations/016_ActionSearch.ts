import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as SqlClient from "effect/sql/SqlClient";

import {
  ACTION_TYPES,
  createActionSearchTriggers,
} from "../../orchestration-v2/actionSearchIndex.ts";

/**
 * What agents did, for thread search. Triggers only note which steps changed; the server reads
 * those later, hides credentials and writes the text, which SQL alone cannot do.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // As for the message index: an SQLite without these FTS5 options goes without it.
  const created = yield* sql`
    CREATE VIRTUAL TABLE linecamp_action_search_text USING fts5(
      text,
      content = '',
      contentless_delete = 1,
      tokenize = 'trigram remove_diacritics 1'
    )
  `.pipe(
    Effect.as(true),
    Effect.catchIf(
      (cause) =>
        Predicate.hasProperty(cause.reason.cause, "errcode") && cause.reason.cause.errcode === 1,
      (cause) =>
        Effect.logWarning(
          "Action search index unavailable; search finds messages only.",
          cause,
        ).pipe(Effect.as(false)),
    ),
  );
  if (!created) return;
  // `id` is declared, so VACUUM keeps it and the text index needs no rebuild.
  yield* sql`
    CREATE TABLE linecamp_action_search (
      id INTEGER PRIMARY KEY,
      turn_item_id TEXT NOT NULL UNIQUE,
      thread_id TEXT NOT NULL,
      run_id TEXT,
      ordinal INTEGER NOT NULL,
      kind TEXT NOT NULL,
      at TEXT NOT NULL,
      text TEXT NOT NULL
    )
  `;
  yield* sql`CREATE TABLE linecamp_action_search_pending (turn_item_id TEXT PRIMARY KEY)`;
  yield* createActionSearchTriggers(sql);
  yield* sql`
    INSERT INTO linecamp_action_search_pending (turn_item_id)
    SELECT turn_item_id FROM orchestration_v2_projection_turn_items
    WHERE type IN (${sql.literal(ACTION_TYPES)})
    ORDER BY rowid
  `;
});
