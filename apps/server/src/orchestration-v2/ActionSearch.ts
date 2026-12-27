import { MessageId, ProjectId, ThreadId } from "@linecamp/contracts/baseSchemas";
import type {
  OrchestrationThreadSearchMatch,
  ThreadSearchActionKind,
  ThreadSearchFilters,
} from "@linecamp/contracts/threadSearch";
import * as NodeSqliteClient from "@linecamp/shared/nodeSqliteClient";
import { messageMatcher, messageSearchTokens } from "@linecamp/shared/paletteSearch";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { withoutWebhookUrlToken } from "../scheduledTasks/webhookUrlToken.ts";
import {
  createActionSearchTriggers,
  hasActionSearch,
  indexPendingActions,
} from "./actionSearchIndex.ts";
import { plainSearchText, searchableThreadCondition } from "./messageSearchIndex.ts";

// The newest hits graded per query, so a common word costs the same as history grows.
const HIT_LIMIT = 2_000;
// What a search reads into the index first: the steps since the last search, not a whole backlog.
const SEARCH_INDEX_LIMIT = 500;
const BACKLOG_BATCH = 200;
// Archived messages are not indexed, so a search reads the newest ones.
const ARCHIVED_SCAN_LIMIT = 20_000;
const NEAR_LENGTH = 80;

export interface ActionSearchInput {
  readonly query: string;
  readonly projectIds: ReadonlyArray<ProjectId> | null;
  readonly filters?: ThreadSearchFilters | undefined;
}

type Match = OrchestrationThreadSearchMatch & { readonly title: string };

const jsonList = (values: ReadonlyArray<string>) => JSON.stringify(values);

/** Conditions on `threads` for a search's agents, shared with the message search. */
export const agentFilter = (sql: SqlClient.SqlClient, instanceIds: string | null) =>
  instanceIds === null
    ? sql``
    : sql`AND COALESCE(
        CASE WHEN json_valid(threads.payload_json)
          THEN json_extract(threads.payload_json, '$.modelSelection.instanceId') END,
        threads.provider_instance_id
      ) IN (SELECT value FROM json_each(${instanceIds}))`;

const agentFilterValue = (filters: ThreadSearchFilters | undefined) =>
  filters?.providerInstanceIds === undefined ? null : jsonList(filters.providerInstanceIds);

/** The reply's first line as the thread shows it, for a client to scroll to. */
function nearText(markdown: string): string | null {
  for (const line of plainSearchText(markdown).split("\n")) {
    const text = line
      .replace(/^[\s>#*+-]+|^\s*\d+[.)]\s+/g, "")
      // Marks and code split the line on screen, so the text stops at the first one.
      .split(/[*_`~|<[\]\\]/)[0]!
      .trim();
    if (text.length >= 8) return text.slice(0, NEAR_LENGTH).trim();
  }
  return null;
}

const SNIPPET_LENGTH = 240;
const SNIPPET_LEAD = 24;

/** A command's text around its match on one line. Unlike a message's, its marks are not Markdown. */
function actionSnippet(text: string, offset: number): string {
  const lead = Math.max(0, offset - SNIPPET_LEAD);
  const space = lead === 0 ? -1 : text.slice(lead, offset).search(/\s/);
  const start = lead === 0 ? 0 : space === -1 ? lead : lead + space + 1;
  const line = text
    .slice(start, start + SNIPPET_LENGTH * 2)
    .replace(/\s+/g, " ")
    .trim();
  const shown = `${start === 0 ? "" : "…"}${line}`;
  // A cut inside a surrogate pair would leave half a character.
  return shown.length <= SNIPPET_LENGTH
    ? shown
    : `${shown.slice(0, SNIPPET_LENGTH - 1).replace(/[\ud800-\udbff]$/, "")}…`;
}

/** Thread search over what agents did, and over the messages of archived threads. */
export const makeActionSearch = (
  sql: SqlClient.SqlClient,
  snippet: (text: string, offset: number) => string,
) => {
  const better = (left: { quality: number; at: string }, right: { quality: number; at: string }) =>
    left.quality > right.quality || (left.quality === right.quality && left.at > right.at);

  const searchActions = Effect.fn("ActionSearch.searchActions")(function* (
    input: ActionSearchInput & { readonly limit: number },
  ) {
    const { filters } = input;
    const { long } = messageSearchTokens(input.query);
    const indexed = long.filter((token) => Array.from(token).length >= 3);
    if (filters?.kind === "messages" || indexed.length === 0) return [];
    if (!(yield* hasActionSearch(sql))) return [];
    const waiting = yield* sql`SELECT 1 FROM linecamp_action_search_pending LIMIT 1`;
    if (waiting.length > 0) yield* indexPendingActions(sql, SEARCH_INDEX_LIMIT);

    const match = indexed.map((token) => `"${token.replaceAll('"', '""')}"`).join(" ");
    const kinds =
      filters?.kind === "files"
        ? sql`AND actions.kind = 'file'`
        : filters?.kind === "commands"
          ? sql`AND actions.kind <> 'file'`
          : sql``;
    return yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const hits = yield* sql<{
            readonly threadId: string;
            readonly runId: string | null;
            readonly ordinal: number;
            readonly kind: ThreadSearchActionKind;
            readonly at: string;
            readonly text: string;
          }>`
            SELECT actions.thread_id AS "threadId", actions.run_id AS "runId", actions.ordinal,
              actions.kind, actions.at, actions.text
            FROM linecamp_action_search_text
            CROSS JOIN linecamp_action_search AS actions
              ON actions.id = linecamp_action_search_text.rowid
            WHERE linecamp_action_search_text MATCH ${match}
              ${kinds}
              ${filters?.after === undefined ? sql`` : sql`AND actions.at >= ${filters.after}`}
              ${filters?.before === undefined ? sql`` : sql`AND actions.at < ${filters.before}`}
              AND NOT EXISTS (
                SELECT 1 FROM orchestration_v2_projection_runs AS runs
                WHERE runs.run_id = actions.run_id AND runs.status = 'rolled_back'
              )
            ORDER BY linecamp_action_search_text.rowid DESC
            LIMIT ${HIT_LIMIT}
          `;
          const matchText = messageMatcher(input.query);
          const best = new Map<
            string,
            {
              hit: (typeof hits)[number];
              quality: number;
              offset: number;
              at: string;
              hits: number;
            }
          >();
          for (const hit of hits) {
            const graded = matchText(hit.text);
            if (graded === null) continue;
            const candidate = { hit, ...graded, at: hit.at, hits: 1 };
            const current = best.get(hit.threadId);
            const hitCount = (current?.hits ?? 0) + 1;
            best.set(hit.threadId, {
              ...(current === undefined || better(candidate, current) ? candidate : current),
              hits: hitCount,
            });
          }
          if (best.size === 0) return [];
          // A subagent's steps count as those of the thread it works for, which is the one listed.
          const listed = yield* sql<{
            readonly origin: string;
            readonly threadId: string;
            readonly projectId: string;
            readonly title: string;
          }>`
            WITH RECURSIVE up (origin, thread_id, depth) AS (
              SELECT value, value, 0 FROM json_each(${jsonList([...best.keys()])})
              UNION ALL
              SELECT up.origin, json_extract(child.payload_json, '$.lineage.parentThreadId'),
                up.depth + 1
              FROM up
              CROSS JOIN orchestration_v2_projection_threads AS child
                ON child.thread_id = up.thread_id
              WHERE up.depth < 5
                AND child.deleted_at IS NULL
                AND json_valid(child.payload_json)
                AND json_extract(child.payload_json, '$.lineage.relationshipToParent') = 'subagent'
            )
            SELECT up.origin, threads.thread_id AS "threadId", threads.project_id AS "projectId",
              threads.title
            FROM up
            CROSS JOIN orchestration_v2_projection_threads AS threads
              ON threads.thread_id = up.thread_id
            INNER JOIN projection_projects AS projects ON projects.project_id = threads.project_id
            WHERE ${searchableThreadCondition(sql, "threads", filters?.archived === true)}
              AND projects.deleted_at IS NULL
              ${input.projectIds === null ? sql`` : sql`AND threads.project_id IN (SELECT value FROM json_each(${jsonList(input.projectIds)}))`}
              ${agentFilter(sql, agentFilterValue(filters))}
          `;
          const byThread = new Map<
            string,
            typeof best extends Map<string, infer Found>
              ? Found & { readonly thread: (typeof listed)[number] }
              : never
          >();
          for (const thread of listed) {
            const found = best.get(thread.origin)!;
            const current = byThread.get(thread.threadId);
            const hitCount = (current?.hits ?? 0) + found.hits;
            byThread.set(thread.threadId, {
              ...(current === undefined || better(found, current) ? { ...found, thread } : current),
              hits: hitCount,
            });
          }
          const ranked = [...byThread.values()]
            .toSorted((left, right) => (better(left, right) ? -1 : better(right, left) ? 1 : 0))
            .slice(0, input.limit);
          return yield* Effect.forEach(ranked, ({ hit, thread, quality, offset, hits: hitCount }) =>
            Effect.gen(function* () {
              // A subagent's own replies are in its thread, not the one that opens.
              const [reply] =
                thread.origin === thread.threadId
                  ? yield* sql<{ readonly messageId: string; readonly text: string }>`
                      SELECT json_extract(payload_json, '$.messageId') AS "messageId",
                        json_extract(payload_json, '$.text') AS text
                      FROM orchestration_v2_projection_turn_items
                      WHERE thread_id = ${hit.threadId} AND type = 'assistant_message'
                        AND run_id IS ${hit.runId} AND ordinal < ${hit.ordinal}
                      ORDER BY ordinal DESC LIMIT 1
                    `
                  : [];
              const text = reply === undefined ? null : nearText(reply.text);
              return {
                threadId: ThreadId.make(thread.threadId),
                projectId: ProjectId.make(thread.projectId),
                title: thread.title,
                source: "assistant",
                snippet: actionSnippet(hit.text, offset),
                messageCreatedAt: hit.at,
                quality,
                hits: hitCount,
                action: {
                  kind: hit.kind,
                  ...(reply === undefined || text === null
                    ? {}
                    : { near: { messageId: MessageId.make(reply.messageId), text } }),
                },
              } satisfies Match;
            }),
          );
        }),
      )
      .pipe(NodeSqliteClient.readOnly);
  });

  const searchArchivedMessages = Effect.fn("ActionSearch.searchArchivedMessages")(function* (
    input: ActionSearchInput & { readonly limit: number },
  ) {
    const { filters } = input;
    if (filters?.archived !== true || (filters.kind ?? "messages") !== "messages") return [];
    const rows = yield* sql<{
      readonly messageId: string;
      readonly threadId: string;
      readonly projectId: string;
      readonly title: string;
      readonly role: "user" | "assistant";
      readonly at: string;
      readonly text: string | null;
    }>`
      SELECT messages.message_id AS "messageId", threads.thread_id AS "threadId",
        threads.project_id AS "projectId", threads.title, messages.role,
        messages.created_at AS at,
        COALESCE(messages.search_text, json_extract(messages.payload_json, '$.text')) AS text
      FROM orchestration_v2_projection_threads AS threads
      INNER JOIN projection_projects AS projects ON projects.project_id = threads.project_id
      INNER JOIN orchestration_v2_projection_messages AS messages
        ON messages.thread_id = threads.thread_id
      WHERE threads.archived_at IS NOT NULL
        AND ${searchableThreadCondition(sql, "threads", true)}
        AND projects.deleted_at IS NULL
        ${input.projectIds === null ? sql`` : sql`AND threads.project_id IN (SELECT value FROM json_each(${jsonList(input.projectIds)}))`}
        ${agentFilter(sql, agentFilterValue(filters))}
        AND messages.role IN ('user', 'assistant')
        AND json_valid(messages.payload_json)
        AND COALESCE(json_extract(messages.payload_json, '$.createdBy'), 'user') <> 'system'
        ${filters.after === undefined ? sql`` : sql`AND messages.created_at >= ${filters.after}`}
        ${filters.before === undefined ? sql`` : sql`AND messages.created_at < ${filters.before}`}
      ORDER BY messages.created_at DESC
      LIMIT ${ARCHIVED_SCAN_LIMIT}
    `.pipe(NodeSqliteClient.readOnly);
    const matchText = messageMatcher(input.query);
    const best = new Map<
      string,
      { row: (typeof rows)[number]; text: string; quality: number; offset: number; at: string }
    >();
    for (const row of rows) {
      const text = withoutWebhookUrlToken(plainSearchText(row.text ?? ""));
      const graded = matchText(text);
      if (graded === null) continue;
      const candidate = { row, text, ...graded, at: row.at };
      const current = best.get(row.threadId);
      if (current === undefined || better(candidate, current)) best.set(row.threadId, candidate);
    }
    return [...best.values()]
      .toSorted((left, right) => (better(left, right) ? -1 : better(right, left) ? 1 : 0))
      .slice(0, input.limit)
      .map(({ row, text, quality, offset }): Match => ({
        threadId: ThreadId.make(row.threadId),
        projectId: ProjectId.make(row.projectId),
        title: row.title,
        source: row.role,
        snippet: snippet(text, offset),
        messageCreatedAt: row.at,
        messageId: MessageId.make(row.messageId),
        quality,
      }));
  });

  return { searchActions, searchArchivedMessages };
};

/** Keeps the better match per thread; what was written wins over what was done when they tie. */
export function mergeThreadMatches<
  M extends Pick<OrchestrationThreadSearchMatch, "threadId" | "quality">,
>(messages: ReadonlyArray<M>, others: ReadonlyArray<M>): ReadonlyArray<M> {
  const byThread = new Map(messages.map((match) => [match.threadId, match]));
  for (const other of others) {
    const current = byThread.get(other.threadId);
    if (current === undefined || (other.quality ?? 0) > (current.quality ?? 0)) {
      byThread.set(other.threadId, other);
    }
  }
  return [...byThread.values()];
}

/**
 * Reads what is waiting into the index, a few steps at a time beside other work: everything from
 * before this version at first, later mostly imported chats, as a search reads the newest itself.
 */
export const layerIndexer = Layer.effectDiscard(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* Effect.gen(function* () {
      // Startup has better uses for the database.
      yield* Effect.sleep("20 seconds");
      if (!(yield* hasActionSearch(sql))) return;
      // An upstream migration that rebuilds the steps' table takes the triggers with it.
      yield* createActionSearchTriggers(sql);
      const waiting = sql`SELECT 1 FROM linecamp_action_search_pending LIMIT 1`.pipe(
        NodeSqliteClient.readOnly,
        Effect.map((rows) => rows.length > 0),
      );
      while (true) {
        while (yield* waiting) {
          yield* indexPendingActions(sql, BACKLOG_BATCH);
          yield* Effect.sleep("50 millis");
        }
        yield* Effect.sleep("30 seconds");
      }
    }).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Could not index what agents did for search.", { cause }),
      ),
      Effect.forkScoped,
    );
  }),
);
