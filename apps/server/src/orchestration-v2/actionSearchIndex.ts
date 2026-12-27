import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import type { ThreadSearchActionKind } from "@linecamp/contracts/threadSearch";

import { withoutWebhookUrlToken } from "../scheduledTasks/webhookUrlToken.ts";
import { readableToolInput, redactSecrets } from "../redactSecrets.ts";

/** The turn items that record something an agent did, as a SQL list. */
export const ACTION_TYPES =
  "'command_execution', 'file_change', 'file_search', 'web_search', 'dynamic_tool'";

// Longer inputs, such as a script written in one command, are found by their start.
const TEXT_LIMIT = 16_000;
const TOOL_TEXT_LIMIT = 4_000;

/**
 * Notes steps for indexing when they appear and when their status changes, not as output streams.
 * They look before they note: the upsert that fires them overrides an OR IGNORE in here, so a
 * second note would fail the write of the step itself.
 */
export const createActionSearchTriggers = Effect.fn("ActionSearchIndex.createTriggers")(function* (
  sql: SqlClient.SqlClient,
) {
  const types = sql.literal(ACTION_TYPES);
  yield* sql`
    CREATE TRIGGER IF NOT EXISTS linecamp_action_search_insert
    AFTER INSERT ON orchestration_v2_projection_turn_items
    WHEN new.type IN (${types})
    BEGIN
      INSERT INTO linecamp_action_search_pending (turn_item_id)
      SELECT new.turn_item_id
      WHERE NOT EXISTS (
        SELECT 1 FROM linecamp_action_search_pending WHERE turn_item_id = new.turn_item_id
      );
    END
  `;
  yield* sql`
    CREATE TRIGGER IF NOT EXISTS linecamp_action_search_update
    AFTER UPDATE ON orchestration_v2_projection_turn_items
    WHEN (new.type IN (${types}) OR old.type IN (${types}))
      AND (
        old.status IS NOT new.status
        OR old.type IS NOT new.type
        OR old.thread_id IS NOT new.thread_id
        OR old.ordinal IS NOT new.ordinal
      )
    BEGIN
      INSERT INTO linecamp_action_search_pending (turn_item_id)
      SELECT new.turn_item_id
      WHERE NOT EXISTS (
        SELECT 1 FROM linecamp_action_search_pending WHERE turn_item_id = new.turn_item_id
      );
    END
  `;
  yield* sql`
    CREATE TRIGGER IF NOT EXISTS linecamp_action_search_delete
    AFTER DELETE ON orchestration_v2_projection_turn_items
    WHEN old.type IN (${types})
    BEGIN
      DELETE FROM linecamp_action_search_text WHERE rowid IN (
        SELECT id FROM linecamp_action_search WHERE turn_item_id = old.turn_item_id
      );
      DELETE FROM linecamp_action_search WHERE turn_item_id = old.turn_item_id;
      DELETE FROM linecamp_action_search_pending WHERE turn_item_id = old.turn_item_id;
    END
  `;
});

interface PendingRow {
  readonly pendingId: string;
  readonly turnItemId: string | null;
  readonly threadId: string;
  readonly runId: string | null;
  readonly ordinal: number;
  readonly type: string;
  readonly at: string;
  /** The parts that say what was done; outputs and diffs stay unread. */
  readonly parts: string | null;
}

const parseJson = (text: string | null): unknown => {
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

const strings = (values: ReadonlyArray<unknown>) =>
  values.filter((value): value is string => typeof value === "string" && value.trim() !== "");

/** What search reads and shows of one step, or null when there is nothing to find. */
function actionSearchText(
  type: string,
  parts: ReadonlyArray<unknown>,
): { readonly kind: ThreadSearchActionKind; readonly text: string } | null {
  const [input, description, fileName, changes, pattern, patterns, toolName] = parts;
  const text = (values: ReadonlyArray<unknown>, limit = TEXT_LIMIT) =>
    withoutWebhookUrlToken(redactSecrets(strings(values).join(" · ").slice(0, limit)));
  const found: { readonly kind: ThreadSearchActionKind; readonly text: string } =
    type === "command_execution"
      ? { kind: "command", text: text([input, description]) }
      : type === "file_change"
        ? {
            kind: "file",
            text: text([
              ...new Set([
                fileName,
                ...(Array.isArray(changes)
                  ? changes.map((change) => (change as { path?: unknown } | null)?.path)
                  : []),
              ]),
            ]),
          }
        : type === "dynamic_tool"
          ? {
              kind: "tool",
              text: text([
                toolName,
                // Its input is the secret itself.
                typeof toolName === "string" && toolName.endsWith("request_secret")
                  ? null
                  : readableToolInput(input, TOOL_TEXT_LIMIT),
              ]),
            }
          : { kind: "tool", text: text([pattern, ...(Array.isArray(patterns) ? patterns : [])]) };
  return found.text === "" ? null : found;
}

/** Reads up to `limit` noted steps into the index, newest first, and says how many it read. */
export const indexPendingActions = Effect.fn("ActionSearchIndex.indexPending")(function* (
  sql: SqlClient.SqlClient,
  limit: number,
) {
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const rows = yield* sql<PendingRow>`
        SELECT
          pending.turn_item_id AS "pendingId",
          items.turn_item_id AS "turnItemId",
          items.thread_id AS "threadId",
          items.run_id AS "runId",
          items.ordinal AS ordinal,
          items.type AS type,
          CASE WHEN json_valid(items.payload_json)
            THEN COALESCE(json_extract(items.payload_json, '$.startedAt'), items.updated_at)
            ELSE items.updated_at END AS at,
          CASE WHEN json_valid(items.payload_json) THEN json_extract(
            items.payload_json,
            '$.input', '$.description', '$.fileName', '$.changes', '$.pattern', '$.patterns',
            '$.toolName'
          ) END AS parts
        FROM (
          SELECT turn_item_id FROM linecamp_action_search_pending ORDER BY rowid DESC LIMIT ${limit}
        ) AS pending
        LEFT JOIN orchestration_v2_projection_turn_items AS items
          ON items.turn_item_id = pending.turn_item_id
          AND items.type IN (${sql.literal(ACTION_TYPES)})
      `;
      for (const row of rows) {
        yield* sql`
          DELETE FROM linecamp_action_search_text WHERE rowid IN (
            SELECT id FROM linecamp_action_search WHERE turn_item_id = ${row.pendingId}
          )
        `;
        yield* sql`DELETE FROM linecamp_action_search WHERE turn_item_id = ${row.pendingId}`;
        yield* sql`
          DELETE FROM linecamp_action_search_pending WHERE turn_item_id = ${row.pendingId}
        `;
        // LineCamp's own "Preparing workspace" step opens many threads and is no one's command.
        if (row.turnItemId === null || row.turnItemId.includes("workspace-preparation")) continue;
        const parts = parseJson(row.parts);
        const action = Array.isArray(parts) ? actionSearchText(row.type, parts) : null;
        if (action === null) continue;
        const [inserted] = yield* sql<{ readonly id: number }>`
          INSERT INTO linecamp_action_search (turn_item_id, thread_id, run_id, ordinal, kind, at, text)
          VALUES (
            ${row.turnItemId}, ${row.threadId}, ${row.runId}, ${row.ordinal}, ${action.kind},
            ${row.at}, ${action.text}
          )
          RETURNING id
        `;
        yield* sql`
          INSERT INTO linecamp_action_search_text (rowid, text) VALUES (${inserted!.id}, ${action.text})
        `;
      }
      return rows.length;
    }),
  );
});

export const hasActionSearch = (sql: SqlClient.SqlClient) =>
  sql`
    SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'linecamp_action_search_pending'
  `.pipe(Effect.map((rows) => rows.length > 0));
