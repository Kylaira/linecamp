import type { AlertKind } from "@linecamp/contracts/alerts";
import type { ThreadId } from "@linecamp/contracts/baseSchemas";
import { PROVIDER_DISPLAY_NAMES } from "@linecamp/contracts/model";
import type { ProviderInstanceId } from "@linecamp/contracts/providerInstance";
import { isListedThreadLineage } from "@linecamp/contracts/orchestrationV2";
import { subagentUserWait } from "@linecamp/shared/agentAwareness";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as LiveAgentChanges from "../liveAgents/LiveAgentChanges.ts";
import { makeForegroundWorkTracker } from "../orchestration-v2/foregroundWork.ts";
import type { AgentAwarenessThread } from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import {
  type AgentAwarenessSource,
  hasSideChatResult,
  makeAgentAwarenessPublishWorker,
  resolveAgentAwarenessRelayActiveThreadIds,
  resolveAgentAwarenessRelayPublishSnapshot,
  shouldPublishAgentAwarenessEvent,
} from "../relay/AgentAwarenessRelay.ts";
import { parseRoomTask } from "../rooms/roomTask.ts";
import { forkParked } from "../serverActivation.ts";
import * as Workflows from "../workflows/Workflows.ts";
import * as Alerts from "./Alerts.ts";

/**
 * Decides when a device is told something. A thread alerts on what LineCamp Connect's publisher
 * alerts on: the same events, read through the same projection. A room alerts on an agent's answer.
 */
export class AlertTriggers extends Context.Service<
  AlertTriggers,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    /** Resolves once every thread and room change so far has been looked at. */
    readonly drain: Effect.Effect<void>;
  }
>()("linecamp/alerts/AlertTriggers") {}

const THREAD_KIND: Partial<Record<string, AlertKind>> = {
  waiting_for_approval: "approval",
  waiting_for_input: "input",
  completed: "finished",
  failed: "failed",
};
/** A run can end moments before its continuation starts, so a finish is told once it has held. */
const FINISH_HOLD_MS = 5_000;

interface RoomRow {
  readonly sequence: number;
  readonly roomId: string;
  readonly roomTitle: string;
  readonly principalId: string;
  readonly agent: string | null;
  readonly status: string | null;
  readonly task: string | null;
  readonly verdict: string | null;
  readonly checked: number;
  /** A connected agent's task is named already; a room's own agent names it in its answer. */
  readonly named: number;
  /** What the person asked a checked task to bring about, which is the text of its result. */
  readonly outcome: string | null;
}

function roomAlertKind(row: RoomRow): AlertKind | null {
  if (row.status === "failed" || row.verdict === "failed") return "room-failed";
  // A person stops, cancels and skips, so those are no news to them.
  if (row.status !== "completed") return null;
  return row.checked === 1 || row.task !== null ? "room-task" : "room-answer";
}

/** @public */
export const makeWithSource = Effect.fn("AlertTriggers.makeWithSource")(function* ({
  threads,
  projects,
  roomChanges,
  agentName,
  send,
}: Pick<AgentAwarenessSource, "threads" | "projects"> & {
  /** Emits whenever a room may have a new message. */
  readonly roomChanges: Stream.Stream<unknown>;
  /** The name the app shows for the agent a thread runs on, when it has one. */
  readonly agentName: (instanceId: ProviderInstanceId) => Effect.Effect<string | undefined>;
  readonly send: Alerts.Alerts["Service"]["send"];
}) {
  const sql = yield* SqlClient.SqlClient;
  const environmentId = yield* (yield* ServerEnvironment.ServerEnvironmentIdentity)
    .getEnvironmentId;
  const scope = yield* Effect.scope;
  const startedAt = yield* Clock.currentTimeMillis;
  const baselineRead = yield* Deferred.make<void>();

  // What each thread last alerted on, so the same wait or result is told once.
  const alerted = new Map<ThreadId, string>();
  const finishHolds = new Map<ThreadId, number>();
  // A waiting subagent or side chat, by the top-level thread that shows its wait.
  const waitingChildren = new Map<ThreadId, ThreadId>();
  let enqueue: (threadId: ThreadId) => Effect.Effect<void> = () => Effect.void;

  const readThread = (threadId: ThreadId) =>
    threads
      .getAgentAwarenessSnapshot(threadId)
      .pipe(Effect.map((snapshot) => snapshot.threads[0] ?? null));

  const findTopLevelThreadId = Effect.fnUntraced(function* (child: AgentAwarenessThread) {
    const seen = new Set<ThreadId>([child.id]);
    let current: AgentAwarenessThread | null = child;
    while (
      current?.lineage.relationshipToParent === "subagent" ||
      current?.lineage.sideChat === true
    ) {
      const parentId: ThreadId | null = current.lineage.parentThreadId;
      if (parentId === null || seen.has(parentId)) return null;
      seen.add(parentId);
      current = yield* readThread(parentId);
    }
    return current?.id ?? null;
  });

  const trackWaitingChild = Effect.fnUntraced(function* (
    thread: AgentAwarenessThread | null,
    threadId: ThreadId,
    quiet: boolean,
  ) {
    const waits = thread !== null && thread.archivedAt === null && subagentUserWait(thread);
    const known = waitingChildren.get(threadId);
    if (thread === null || !waits) {
      if (known === undefined) return;
      waitingChildren.delete(threadId);
      return yield* enqueue(known);
    }
    const topLevel = known ?? (yield* findTopLevelThreadId(thread));
    if (topLevel === null) return;
    waitingChildren.set(threadId, topLevel);
    if (!quiet) yield* enqueue(topLevel);
  });

  const childWaitFor = Effect.fnUntraced(function* (topLevel: ThreadId) {
    let newest: Parameters<
      typeof resolveAgentAwarenessRelayPublishSnapshot
    >[0]["pendingSubagentRequest"] = null;
    for (const [childId, parent] of waitingChildren) {
      if (parent !== topLevel) continue;
      const child = yield* readThread(childId);
      const wait = child !== null && child.archivedAt === null ? subagentUserWait(child) : null;
      if (child === null || wait === null) {
        waitingChildren.delete(childId);
        continue;
      }
      if (newest === null || DateTime.isGreaterThan(child.updatedAt, newest.updatedAt)) {
        newest = {
          child: { topLevelThreadId: topLevel },
          requestId: wait.id,
          updatedAt: child.updatedAt,
          waitsForInput: wait.waitsForInput,
        };
      }
    }
    return newest;
  });

  // The room tells of an answer an agent gives there, so the thread behind it stays silent.
  const answersInRoom = (threadId: ThreadId) =>
    sql`SELECT 1 FROM room_conversations c JOIN workflow_steps s ON s.run_id = c.workflow_run_id
      WHERE s.thread_id = ${threadId} LIMIT 1`.pipe(Effect.map((rows) => rows.length > 0));

  /** `quiet` records what a thread shows without telling anyone: what was true before the start. */
  const lookAtThread = Effect.fnUntraced(function* (threadId: ThreadId, quiet: boolean) {
    const thread = yield* readThread(threadId);
    yield* trackWaitingChild(thread, threadId, quiet);
    if (
      thread === null ||
      thread.archivedAt !== null ||
      (!isListedThreadLineage(thread.lineage) && !hasSideChatResult(environmentId, thread))
    ) {
      finishHolds.delete(threadId);
      return;
    }
    const project = yield* projects.getById(thread.projectId);
    let snapshot = resolveAgentAwarenessRelayPublishSnapshot({
      environmentId,
      thread: Option.some(thread),
      project,
      pendingSubagentRequest: yield* childWaitFor(threadId),
    });
    // Settled while its finish was held: the finish still happened.
    if (
      snapshot.state === null &&
      finishHolds.has(threadId) &&
      thread.settledOverride === "settled"
    ) {
      const unsettled = resolveAgentAwarenessRelayPublishSnapshot({
        environmentId,
        thread: Option.some({ ...thread, settledOverride: null }),
        project,
        pendingSubagentRequest: null,
      });
      if (unsettled.state?.phase === "completed") snapshot = unsettled;
    }
    const state = snapshot.state;
    const kind = state === null ? undefined : THREAD_KIND[state.phase];
    if (state === null || kind === undefined) {
      finishHolds.delete(threadId);
      // A wait without a request of its own is a new wait after the thread has worked again.
      if (state !== null && alerted.get(threadId)?.endsWith(":")) alerted.delete(threadId);
      return;
    }
    const ended = kind === "finished" || kind === "failed";
    const identity = `${kind}:${(ended ? thread.latestRunId : snapshot.waitRequestId) ?? ""}`;
    if (alerted.get(threadId) === identity) {
      finishHolds.delete(threadId);
      return;
    }
    if (quiet) {
      alerted.set(threadId, identity);
      return;
    }
    if (
      ended &&
      (thread.latestRunCompletedAt == null ||
        DateTime.toEpochMillis(thread.latestRunCompletedAt) <= startedAt)
    ) {
      return;
    }
    if (kind === "finished") {
      const now = yield* Clock.currentTimeMillis;
      const heldUntil = finishHolds.get(threadId);
      if (heldUntil === undefined) {
        finishHolds.set(threadId, now + FINISH_HOLD_MS);
        yield* Effect.sleep(FINISH_HOLD_MS).pipe(
          Effect.andThen(Effect.suspend(() => enqueue(threadId))),
          Effect.forkIn(scope),
        );
        return;
      }
      if (now < heldUntil) return;
    }
    finishHolds.delete(threadId);
    alerted.set(threadId, identity);
    if (kind === "finished" && (yield* answersInRoom(threadId))) return;
    yield* send({
      message: {
        k: kind,
        a: (yield* agentName(thread.modelSelection.instanceId)) ?? state.modelTitle,
        t: state.threadTitle,
        // The snapshot's own link is the phone app's; this is the web app's thread address.
        u: `/${encodeURIComponent(environmentId)}/${encodeURIComponent(threadId)}`,
        g: `thread:${threadId}`,
      },
    });
  });

  const worker = yield* makeAgentAwarenessPublishWorker((threadId: ThreadId) =>
    Deferred.await(baselineRead).pipe(
      Effect.andThen(lookAtThread(threadId, false)),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Effect.logWarning("a thread could not be checked for an alert", { threadId, cause }),
      ),
    ),
  );
  enqueue = worker.enqueue;

  // Waits that were already there are not told again each time the server starts.
  const readBaseline = Effect.gen(function* () {
    const [{ projects: allProjects }, snapshot] = yield* Effect.all([
      projects.snapshot,
      threads.getAgentAwarenessSnapshot(undefined, {
        completedAfter: DateTime.formatIso(DateTime.makeUnsafe(startedAt)),
      }),
    ]);
    const active = new Set(
      resolveAgentAwarenessRelayActiveThreadIds({
        environmentId,
        startedAt,
        projects: allProjects,
        threads: snapshot.threads,
      }),
    );
    // Children first, so each top-level thread is read with its child's wait.
    const ordered = snapshot.threads
      .filter((thread) => active.has(thread.id))
      .toSorted(
        (a, b) =>
          Number(isListedThreadLineage(a.lineage)) - Number(isListedThreadLineage(b.lineage)),
      );
    yield* Effect.forEach(ordered, (thread) => lookAtThread(thread.id, true), { discard: true });
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("threads that were already waiting could not be read", { cause }),
    ),
    Effect.ensuring(Deferred.succeed(baselineRead, undefined)),
  );

  let roomCursor: number | undefined;
  const lookAtRooms = Effect.gen(function* () {
    if (roomCursor === undefined) {
      const [newest] = yield* sql<{
        readonly sequence: number | null;
      }>`SELECT MAX(sequence) AS sequence FROM room_messages`;
      roomCursor = newest?.sequence ?? 0;
      return;
    }
    while (true) {
      const rows: ReadonlyArray<RoomRow> = yield* sql<RoomRow>`
        SELECT m.sequence, m.room_id AS "roomId", r.title AS "roomTitle",
          r.owner_principal_id AS "principalId",
          COALESCE(json_extract(m.agent_reply, '$.profileName'),
            json_extract(m.assignment_result, '$.profileName')) AS agent,
          COALESCE(json_extract(m.agent_reply, '$.status'),
            json_extract(m.assignment_result, '$.status')) AS status,
          json_extract(m.agent_reply, '$.taskTitle') AS task,
          json_extract(m.assignment_result, '$.verdict') AS verdict,
          m.assignment_result IS NOT NULL AS checked,
          COALESCE(json_extract(m.agent_reply, '$.workflowRunId') LIKE 'live:%', 0) AS named,
          CASE WHEN m.assignment_result IS NOT NULL THEN m.text END AS outcome
        FROM room_messages m JOIN rooms r ON r.id = m.room_id
        WHERE m.sequence > ${roomCursor} AND r.archived_at IS NULL
          AND (m.agent_reply IS NOT NULL OR m.assignment_result IS NOT NULL)
        ORDER BY m.sequence LIMIT 50
      `;
      for (const row of rows) {
        roomCursor = row.sequence;
        const kind = roomAlertKind(row);
        if (kind === null) continue;
        // Only a title: an answer that names no task is the agent's own words and stays here.
        // A checked task is named by the outcome the person asked for.
        const task =
          row.task === null
            ? (row.outcome?.split("\n")[0] ?? undefined)
            : (parseRoomTask(row.task)?.title ?? (row.named === 1 ? row.task : undefined));
        yield* send({
          principalId: row.principalId,
          message: {
            k: kind,
            ...(row.agent ? { a: row.agent } : {}),
            ...(task ? { t: task } : {}),
            r: row.roomTitle,
            u: `/rooms?env=${encodeURIComponent(environmentId)}&room=${encodeURIComponent(row.roomId)}`,
            g: `room:${row.roomId}`,
          },
        });
      }
      if (rows.length < 50) return;
    }
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.void
        : Effect.logWarning("rooms could not be checked for an alert", { cause }),
    ),
  );
  const roomWorker = yield* makeAgentAwarenessPublishWorker(() => lookAtRooms);
  const ROOMS = "rooms" as ThreadId;

  return AlertTriggers.of({
    start: Effect.fn("AlertTriggers.start")(function* () {
      const isForegroundItem = makeForegroundWorkTracker();
      yield* forkParked(
        Stream.runForEach(threads.streamReactorEvents("withTurnItems"), (event) =>
          shouldPublishAgentAwarenessEvent(event, isForegroundItem(event))
            ? worker.enqueue(event.threadId)
            : Effect.void,
        ),
      );
      yield* forkParked(readBaseline);
      yield* roomWorker.enqueue(ROOMS);
      yield* forkParked(Stream.runForEach(roomChanges, () => roomWorker.enqueue(ROOMS)));
    }),
    drain: Deferred.await(baselineRead).pipe(
      Effect.andThen(roomWorker.drain),
      Effect.andThen(worker.drain),
    ),
  });
});

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;
  const workflows = yield* Workflows.Workflows;
  const liveAgentChanges = yield* LiveAgentChanges.LiveAgentChanges;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  return yield* makeWithSource({
    threads,
    projects,
    agentName: (instanceId) =>
      providers.getProviders.pipe(
        Effect.map((all) => {
          const provider = all.find((candidate) => candidate.instanceId === instanceId);
          return provider?.displayName ?? (provider && PROVIDER_DISPLAY_NAMES[provider.driver]);
        }),
      ),
    send: (yield* Alerts.Alerts).send,
    roomChanges: Stream.merge(workflows.watch, Stream.fromPubSub(liveAgentChanges.hub)),
  });
});

export const layer = Layer.effect(AlertTriggers, make).pipe(Layer.provide(LiveAgentChanges.layer));
