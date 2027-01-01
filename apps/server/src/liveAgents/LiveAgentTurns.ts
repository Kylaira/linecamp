import type { RunAttemptId, RunId, ThreadId } from "@linecamp/contracts/baseSchemas";
import type {
  LiveAgentActivityItem,
  LiveAgentDeliveryStatus,
  LiveAgentPermission,
  LiveAgentPermissionDecision,
} from "@linecamp/contracts/liveAgent";
import type { ProviderAdapterTurnMessage } from "@linecamp/provider-core/server/ProviderAdapter";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Hex from "effect/encoding/Hex";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as LiveAgentChanges from "./LiveAgentChanges.ts";

/** An agent asks for messages at least this often while its session is open. */
export const ONLINE_WINDOW = Duration.seconds(60);
const MAX_ITEMS = 2_000;
const MAX_MESSAGES = 100;
/** For one message. An add-on cuts a tool's output at 8,000 characters, so a long task still fits. */
const MAX_CHARACTERS = 20_000_000;
const MAX_PERMISSIONS = 50;
/** An add-on that stops asking had its answer at the agent's own computer, or lost its connection. */
const PERMISSION_LAPSE = Duration.seconds(10);
const characters = (item: LiveAgentActivityItem) =>
  (item.text?.length ?? 0) + (item.input?.length ?? 0);

const isOpen = (status: LiveAgentDeliveryStatus) =>
  status === "queued" || status === "sent" || status === "delivered";

export class LiveAgentTurnError extends Schema.TaggedError<LiveAgentTurnError>()(
  "LiveAgentTurnError",
  { message: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {}

export interface LiveAgentTurn {
  readonly status: LiveAgentDeliveryStatus;
  readonly ended: boolean;
  readonly answer: string | null;
  readonly items: ReadonlyArray<LiveAgentActivityItem>;
  /** What the agent's tool is waiting for a person to allow. */
  readonly permissions: ReadonlyArray<LiveAgentPermission>;
}
interface AskedPermission {
  readonly permission: LiveAgentPermission;
  readonly answer: Deferred.Deferred<LiveAgentPermissionDecision>;
  decided: boolean;
  /** The add-on's requests that wait for the answer now, and a mark that each one changes. */
  waiting: number;
  visit: object;
}

/**
 * Carries a thread's turns to a connected agent and its work back. It sits below the provider
 * drivers, so it knows deliveries but nothing about rooms, sign-in, or how threads start.
 */
export class LiveAgentTurns extends Context.Service<
  LiveAgentTurns,
  {
    readonly agents: Effect.Effect<
      ReadonlyArray<{ readonly profileId: string; readonly name: string }>,
      LiveAgentTurnError
    >;
    /** The message a turn runs: the room task the thread was opened for, or a new one. */
    readonly open: (input: {
      readonly profileId: string;
      readonly threadId: ThreadId;
      readonly threadTitle: string;
      readonly runId: RunId;
      readonly attemptId: RunAttemptId;
      readonly continuationOf: RunId | undefined;
      readonly message: ProviderAdapterTurnMessage;
    }) => Effect.Effect<string, LiveAgentTurnError>;
    readonly watch: (id: string) => Stream.Stream<LiveAgentTurn, LiveAgentTurnError>;
    readonly stop: (id: string) => Effect.Effect<void, LiveAgentTurnError>;
    /** The thread now holds the work, so nothing here has to. */
    readonly release: (id: string) => Effect.Effect<void>;
    readonly record: (
      id: string,
      items: ReadonlyArray<LiveAgentActivityItem>,
    ) => Effect.Effect<void>;
    /** Shows what the agent's tool asks, and waits for the answer of a person. */
    readonly ask: (
      id: string,
      permission: LiveAgentPermission,
    ) => Effect.Effect<LiveAgentPermissionDecision>;
    /** False when the agent's tool no longer asks this. */
    readonly decide: (
      id: string,
      key: string,
      decision: LiveAgentPermissionDecision,
    ) => Effect.Effect<boolean>;
    /** Gives a room message a thread, unless it already has one. */
    readonly asTask: (id: string, title: string) => Effect.Effect<void, LiveAgentTurnError>;
    /** Forgets the work of a message that no thread will show. */
    readonly forget: (id: string) => Effect.Effect<void>;
  }
>()("linecamp/liveAgents/LiveAgentTurns") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const changes = yield* LiveAgentChanges.LiveAgentChanges;
  const digest = yield* Digest.Digest;
  // Kept apart from the shared hub, which wakes every waiting agent and open room.
  const recorded = yield* PubSub.unbounded<string>();
  // In memory only: a thread stores each step it shows, and later steps still arrive after a restart.
  const work = new Map<string, Map<string, LiveAgentActivityItem>>();

  // In memory too: after a restart, the add-on's next request brings back what is still open.
  const asked = new Map<string, Map<string, AskedPermission>>();
  const scope = yield* Effect.scope;

  const storage = (cause: unknown) =>
    new LiveAgentTurnError({ message: "LineCamp could not read this agent's messages.", cause });
  const isoNow = DateTime.now.pipe(Effect.map(DateTime.formatIso));

  const agents = sql<{ profileId: string; name: string }>`
    SELECT l.profile_id AS "profileId", p.name FROM live_agents l
    JOIN agent_profiles p ON p.id = l.profile_id
    WHERE l.token_hash IS NOT NULL AND p.archived_at IS NULL ORDER BY p.name, p.id`.pipe(
    Effect.mapError(storage),
  );

  const open: LiveAgentTurns["Service"]["open"] = Effect.fn("LiveAgentTurns.open")(
    function* (input) {
      const id = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const now = yield* isoNow;
            const rows = yield* sql<{
              id: string;
              status: LiveAgentDeliveryStatus;
              messageId: string | null;
              runId: string | null;
              answer: string | null;
            }>`SELECT id, status, message_id AS "messageId", run_id AS "runId", answer FROM live_agent_deliveries
              WHERE thread_id = ${input.threadId} AND profile_id = ${input.profileId}`;
            const unfinished = rows.filter((row) => isOpen(row.status) || row.answer !== null);
            const existing =
              unfinished.find((row) => row.runId === input.runId) ??
              (input.continuationOf === undefined
                ? undefined
                : unfinished.find((row) => row.runId === input.continuationOf)) ??
              rows.find((row) => row.messageId !== null && row.runId === null);
            if (existing) {
              yield* sql`UPDATE live_agent_deliveries SET run_id = ${input.runId} WHERE id = ${existing.id}`;
              return existing.id;
            }
            if (input.continuationOf !== undefined)
              return yield* new LiveAgentTurnError({
                message:
                  "The agent's work ended while LineCamp restarted. Send the message again to go on.",
              });
            if (input.message.createdBy !== "user")
              return yield* new LiveAgentTurnError({
                message: "Only people can write to a connected agent.",
              });
            if (input.message.attachments.length > 0)
              return yield* new LiveAgentTurnError({
                message:
                  "A connected agent works on another computer and cannot open attachments. Send the message without them.",
              });
            const agent = (yield* sql<{
              name: string;
              token: string | null;
              lastSeenAt: string | null;
            }>`SELECT p.name, l.token_hash AS token, l.last_seen_at AS "lastSeenAt" FROM live_agents l
              JOIN agent_profiles p ON p.id = l.profile_id
              WHERE l.profile_id = ${input.profileId} AND p.archived_at IS NULL`)[0];
            if (!agent || agent.token === null)
              return yield* new LiveAgentTurnError({
                message: `${agent?.name ?? "This agent"} is not connected to LineCamp. Connect it again from a room.`,
              });
            const onlineSince = DateTime.formatIso(
              DateTime.subtractDuration(yield* DateTime.now, ONLINE_WINDOW),
            );
            if ((agent.lastSeenAt ?? "") < onlineSince)
              return yield* new LiveAgentTurnError({
                message: `${agent.name} is offline. Open its session on its own computer, then send the message again.`,
              });
            // A thread runs one turn at a time, so any older message still open lost its turn.
            yield* sql`UPDATE live_agent_deliveries SET status = 'cancelled', updated_at = ${now}
              WHERE thread_id = ${input.threadId} AND status IN ('queued','sent','delivered')`;
            const next = `live-turn:${input.attemptId}`;
            yield* sql`INSERT INTO live_agent_deliveries(id, profile_id, profile_name, status, created_at, updated_at,
              prompt, task_title, thread_id, run_id)
              VALUES (${next}, ${input.profileId}, ${agent.name}, 'queued', ${now}, ${now},
                ${input.message.text}, ${input.threadTitle}, ${input.threadId}, ${input.runId})`;
            return next;
          }),
        )
        .pipe(Effect.catchTags({ SqlError: storage }));
      yield* changes.notify;
      return id;
    },
  );

  const read = Effect.fn("LiveAgentTurns.read")(function* (id: string) {
    const rows = yield* sql<{ status: LiveAgentDeliveryStatus; answer: string | null }>`
      SELECT status, answer FROM live_agent_deliveries WHERE id = ${id}`.pipe(
      Effect.mapError(storage),
    );
    const row = rows[0] ?? { status: "cancelled" as const, answer: null };
    return {
      ...row,
      ended: !isOpen(row.status),
      items: [...(work.get(id)?.values() ?? [])],
      permissions: [...(asked.get(id)?.values() ?? [])]
        .filter((entry) => !entry.decided)
        .map((entry) => entry.permission),
    };
  });
  const watch = (id: string) =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Subscribed before the first read, so a change in between is not missed.
        const moved = yield* PubSub.subscribe(changes.hub);
        const active = yield* PubSub.subscribe(recorded);
        const wake = Stream.merge(
          Stream.fromSubscription(moved),
          Stream.fromSubscription(active).pipe(
            Stream.filter((other) => other === id),
            Stream.map(() => undefined),
          ),
        );
        return Stream.concat(Stream.succeed(undefined), wake).pipe(
          Stream.mapEffect(() => read(id)),
          Stream.takeUntil((turn) => turn.ended),
        );
      }),
    );

  const stop = Effect.fn("LiveAgentTurns.stop")(function* (id: string) {
    yield* sql`UPDATE live_agent_deliveries SET status = 'cancelled', updated_at = ${yield* isoNow}
      WHERE id = ${id} AND status IN ('queued','sent','delivered')`.pipe(Effect.mapError(storage));
    yield* changes.notify;
  });
  const forget = (id: string) =>
    Effect.sync(() => {
      work.delete(id);
      asked.delete(id);
    });
  const release = Effect.fn("LiveAgentTurns.release")(function* (id: string) {
    yield* forget(id);
    yield* sql`UPDATE live_agent_deliveries SET answer = NULL WHERE id = ${id}`.pipe(
      Effect.ignore({ log: true }),
    );
  });
  const record = Effect.fn("LiveAgentTurns.record")(function* (
    id: string,
    items: ReadonlyArray<LiveAgentActivityItem>,
  ) {
    const known = work.get(id) ?? new Map<string, LiveAgentActivityItem>();
    work.set(id, known);
    if (work.size > MAX_MESSAGES) work.delete([...work.keys()][0]!);
    let held = 0;
    for (const item of known.values()) held += characters(item);
    for (const item of items) {
      const before = known.get(item.key);
      // Claude Code logs a tool's result apart from its call, so the result alone names no tool.
      if (!before && item.kind === "tool" && item.title === undefined) continue;
      const next = { ...before, ...item };
      const grown = held + characters(next) - (before ? characters(before) : 0);
      if ((!before && known.size >= MAX_ITEMS) || grown > MAX_CHARACTERS) continue;
      known.set(item.key, next);
      held = grown;
    }
    yield* PubSub.publish(recorded, id);
  });

  const ask = Effect.fn("LiveAgentTurns.ask")(function* (
    id: string,
    permission: LiveAgentPermission,
  ) {
    const open = asked.get(id) ?? new Map<string, AskedPermission>();
    asked.set(id, open);
    let entry = open.get(permission.key);
    if (!entry) {
      if (open.size >= MAX_PERMISSIONS) open.delete([...open.keys()][0]!);
      entry = {
        permission,
        answer: yield* Deferred.make<LiveAgentPermissionDecision>(),
        decided: false,
        waiting: 0,
        visit: {},
      };
      open.set(permission.key, entry);
      yield* PubSub.publish(recorded, id);
    }
    const current = entry;
    const visit = {};
    const lapse = Effect.gen(function* () {
      yield* Effect.sleep(PERMISSION_LAPSE);
      if (current.decided || current.waiting > 0 || current.visit !== visit) return;
      if (open.get(permission.key) === current) open.delete(permission.key);
      yield* PubSub.publish(recorded, id);
    });
    return yield* Effect.acquireUseRelease(
      Effect.sync(() => {
        current.waiting += 1;
        current.visit = visit;
      }),
      () => Deferred.await(current.answer),
      () =>
        Effect.suspend(() => {
          current.waiting -= 1;
          return current.waiting > 0 || current.decided
            ? Effect.void
            : lapse.pipe(Effect.forkIn(scope), Effect.asVoid);
        }),
    );
  });
  const decide = Effect.fn("LiveAgentTurns.decide")(function* (
    id: string,
    key: string,
    decision: LiveAgentPermissionDecision,
  ) {
    const entry = asked.get(id)?.get(key);
    if (!entry || entry.decided) return false;
    entry.decided = true;
    yield* Deferred.succeed(entry.answer, decision);
    yield* PubSub.publish(recorded, id);
    return true;
  });

  const asTask = Effect.fn("LiveAgentTurns.asTask")(function* (id: string, title: string) {
    const hash = yield* digest
      .digest(Digest.sha256, new TextEncoder().encode(id))
      .pipe(Effect.orDie);
    yield* sql`UPDATE live_agent_deliveries SET task_title = ${title}, thread_id = ${`live-task:${Hex.encode(hash)}`}
      WHERE id = ${id} AND message_id IS NOT NULL AND thread_id IS NULL`.pipe(
      Effect.mapError(storage),
    );
  });

  return LiveAgentTurns.of({
    agents,
    open,
    watch,
    stop,
    release,
    record,
    ask,
    decide,
    asTask,
    forget,
  });
});

export const layer = Layer.effect(LiveAgentTurns, make).pipe(Layer.provide(LiveAgentChanges.layer));
