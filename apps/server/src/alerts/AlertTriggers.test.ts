import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  EventId,
  ProjectId,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from "@linecamp/contracts/baseSchemas";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ThreadShell,
} from "@linecamp/contracts/orchestrationV2";
import { ProviderInstanceId } from "@linecamp/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import type { AgentAwarenessSource } from "../relay/AgentAwarenessRelay.ts";
import type * as Alerts from "./Alerts.ts";
import * as AlertTriggers from "./AlertTriggers.ts";

const PROJECT_ID = ProjectId.make("project");
const at = (seconds: number) => DateTime.makeUnsafe(seconds * 1000);

function shell(
  id: string,
  overrides: Partial<OrchestrationV2ThreadShell> = {},
): OrchestrationV2ThreadShell {
  const threadId = ThreadId.make(id);
  return {
    id: threadId,
    projectId: PROJECT_ID,
    title: `Title of ${id}`,
    providerInstanceId: ProviderInstanceId.make("codex"),
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test-model" },
    runtimeMode: "full-access",
    interactionMode: "default",
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    activeRunId: null,
    latestVisibleMessage: null,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
    lastVisitedAt: null,
    deletedAt: null,
    branch: null,
    linkedPullRequest: null,
    status: "running",
    activityRunStatus: null,
    pendingRuntimeRequest: null,
    pendingBackgroundTasks: [],
    latestRunId: null,
    latestRunRequestedAt: null,
    latestRunStartedAt: null,
    latestRunCompletedAt: null,
    latestUserMessageAt: null,
    createdAt: at(0),
    updatedAt: at(0),
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    ...overrides,
  };
}
const asks = (id: string, kind: "command" | "user_input" = "command") => ({
  pendingRuntimeRequest: { id: RuntimeRequestId.make(id), kind, createdAt: at(0) },
});
const ended = (status: "completed" | "failed", run: string, seconds: number) => ({
  status,
  latestRunId: RunId.make(run),
  latestRunCompletedAt: at(seconds),
});

const testLayer = Layer.mergeAll(Sqlite.layerMemory, ServerEnvironment.layerIdentity).pipe(
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "lc-alert-triggers-test-" })),
  Layer.provide(NodeServices.layer),
  Layer.provide(NodeCrypto.layer),
);

const makeTriggers = Effect.fnUntraced(function* (
  initial: ReadonlyArray<OrchestrationV2ThreadShell>,
) {
  const shells = new Map(initial.map((thread) => [thread.id, thread]));
  const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
  const pulls = yield* Queue.unbounded<void>();
  const roomChanges = yield* Queue.unbounded<void>();
  const sent: Array<Alerts.Alert> = [];
  const threads: AgentAwarenessSource["threads"] = {
    getAgentAwarenessSnapshot: (threadId) =>
      Effect.sync(() => ({
        threads:
          threadId === undefined
            ? [...shells.values()]
            : [...shells.values()].filter((thread) => thread.id === threadId),
      })),
    streamReactorEvents: () =>
      Stream.fromEffectRepeat(
        Queue.offer(pulls, undefined).pipe(Effect.andThen(Queue.take(events))),
      ),
  };
  const project = {
    id: PROJECT_ID,
    title: "Project",
    workspaceRoot: "/workspace",
    defaultModelSelection: null,
    scripts: [],
    createdAt: "1970-01-01T00:00:00.000Z",
    updatedAt: "1970-01-01T00:00:00.000Z",
    deletedAt: null,
  };
  const triggers = yield* AlertTriggers.makeWithSource({
    threads,
    projects: {
      snapshot: Effect.succeed({ projects: [project], updatedAt: project.updatedAt }),
      getById: () => Effect.succeedSome(project),
    },
    roomChanges: Stream.fromQueue(roomChanges),
    agentName: () => Effect.succeed("Claude"),
    send: (alert) => Effect.sync(() => void sent.push(alert)),
  });
  yield* triggers.start();
  yield* Queue.take(pulls);
  yield* triggers.drain;
  let eventCount = 0;
  /** The thread as it is now, then the event that says it changed, then what was sent for it. */
  const change = Effect.fnUntraced(function* (thread: OrchestrationV2ThreadShell) {
    shells.set(thread.id, thread);
    sent.length = 0;
    yield* Queue.offer(events, {
      id: EventId.make(`event:${(eventCount += 1)}`),
      type: "thread.metadata-updated",
      threadId: thread.id,
      occurredAt: at(0),
      payload: {},
    } as OrchestrationV2DomainEvent);
    yield* Queue.take(pulls);
    yield* triggers.drain;
    return sent.map((alert) => alert.message);
  });
  const roomsChanged = Effect.gen(function* () {
    sent.length = 0;
    yield* Queue.offer(roomChanges, undefined);
    // The room worker takes the change on its own fiber.
    yield* Effect.yieldNow;
    yield* triggers.drain;
    return [...sent];
  });
  return { change, roomsChanged, sent, triggers };
});

it.effect("tells of a thread once it waits, finishes or fails, and only once", () =>
  Effect.gen(function* () {
    const { change, sent, triggers } = yield* makeTriggers([
      shell("waiting-before-start", asks("old-request")),
      shell("finished-before-start", ended("completed", "old-run", 0)),
    ]);
    const environmentId = yield* (yield* ServerEnvironment.ServerEnvironmentIdentity)
      .getEnvironmentId;
    const alert = (kind: string, id: string) => ({
      k: kind,
      a: "Claude",
      t: `Title of ${id}`,
      u: `/${environmentId}/${id}`,
      g: `thread:${id}`,
    });

    // What was already waiting or done when the server started is not told again.
    expect(yield* change(shell("waiting-before-start", asks("old-request")))).toEqual([]);
    expect(yield* change(shell("finished-before-start", ended("completed", "old-run", 0)))).toEqual(
      [],
    );
    expect(yield* change(shell("waiting-before-start", asks("new-request")))).toEqual([
      alert("approval", "waiting-before-start"),
    ]);

    // Each wait is told once, however many events repeat it; the next wait is told again.
    expect(yield* change(shell("a"))).toEqual([]);
    expect(yield* change(shell("a", asks("r1")))).toEqual([alert("approval", "a")]);
    expect(yield* change(shell("a", asks("r1")))).toEqual([]);
    expect(yield* change(shell("a", asks("r2", "user_input")))).toEqual([alert("input", "a")]);
    expect(yield* change(shell("a", ended("failed", "run-1", 1)))).toEqual([alert("failed", "a")]);
    expect(yield* change(shell("a", ended("failed", "run-1", 1)))).toEqual([]);

    // A finish is held, so a run that carries straight on says nothing.
    expect(yield* change(shell("b", ended("completed", "run-1", 1)))).toEqual([]);
    expect(yield* change(shell("b", { status: "running" }))).toEqual([]);
    yield* TestClock.adjust("5 seconds");
    yield* triggers.drain;
    expect(sent).toEqual([]);
    expect(yield* change(shell("b", ended("completed", "run-2", 6)))).toEqual([]);
    yield* TestClock.adjust("5 seconds");
    yield* triggers.drain;
    expect(sent.map((entry) => entry.message)).toEqual([alert("finished", "b")]);
    expect(yield* change(shell("b", ended("completed", "run-2", 6)))).toEqual([]);

    // A subagent that needs the person is told on the thread the person started.
    const child = shell("child", {
      lineage: {
        rootThreadId: ThreadId.make("parent"),
        parentThreadId: ThreadId.make("parent"),
        relationshipToParent: "subagent",
      },
      createdBy: "agent",
      creationSource: "mcp",
      activityRunStatus: "running",
      ...asks("child-request"),
    });
    yield* change(shell("parent"));
    yield* change(child);
    yield* triggers.drain;
    expect(sent.map((entry) => entry.message)).toEqual([alert("approval", "parent")]);

    // Archived and stopped threads have nothing to say.
    expect(yield* change(shell("c", { ...asks("r1"), archivedAt: at(1) }))).toEqual([]);
    expect(
      yield* change(
        shell("d", { ...ended("completed", "run-1", 20), latestRunStopRequested: true }),
      ),
    ).toEqual([]);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("tells one person of an agent's answer in their room, and of nothing older", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const environmentId = yield* (yield* ServerEnvironment.ServerEnvironmentIdentity)
      .getEnvironmentId;
    yield* sql`INSERT INTO workspace_owner (singleton, principal_id, created_at) VALUES (1, 'person', 'now')`;
    for (const id of ["room-a", "archived"]) {
      yield* sql`INSERT INTO rooms (id, owner_principal_id, title, archived_at, created_at, create_request, create_result)
        VALUES (${id}, 'person', ${`Title of ${id}`}, ${id === "archived" ? "now" : null}, 'now', '', '')`;
    }
    let count = 0;
    const post = (
      room: string,
      columns: { readonly agentReply?: object; readonly assignmentResult?: object } = {},
    ) =>
      // The text of a checked task's result is the outcome its person asked for.
      sql`INSERT INTO room_messages (id, room_id, author_principal_id, text, created_at, request, agent_reply, assignment_result)
        VALUES (${`message-${(count += 1)}`}, ${room}, 'person',
          ${columns.assignmentResult ? "Ship the docs\nand more" : "The words themselves"}, 'now', '',
          ${columns.agentReply ? JSON.stringify(columns.agentReply) : null},
          ${columns.assignmentResult ? JSON.stringify(columns.assignmentResult) : null})`;
    const reply = (status: string, taskTitle?: string, workflowRunId = "run") => ({
      agentReply: { profileId: "p", profileName: "Reviewer", status, taskTitle, workflowRunId },
    });
    yield* post("room-a", reply("completed"));

    const { roomsChanged } = yield* makeTriggers([]);
    expect(yield* roomsChanged).toEqual([]);

    yield* post("room-a");
    yield* post("room-a", reply("completed"));
    yield* post("room-a", reply("completed", "TASK: Fix the login test\nDetails"));
    // A task's name is told. An answer that names none is the agent's own words and stays home.
    yield* post("room-a", reply("completed", "The whole answer, which names no task"));
    yield* post("room-a", reply("completed", "Fix the docs", "live:1"));
    yield* post("room-a", reply("failed"));
    yield* post("room-a", reply("cancelled"));
    yield* post("archived", reply("completed"));
    yield* post("room-a", {
      assignmentResult: { profileName: "Builder", status: "completed", verdict: "failed" },
    });
    yield* post("room-a", {
      assignmentResult: { profileName: "Builder", status: "completed", verdict: "passed" },
    });
    const room = {
      r: "Title of room-a",
      u: `/rooms?env=${environmentId}&room=room-a`,
      g: "room:room-a",
    };
    expect(yield* roomsChanged).toEqual(
      [
        { k: "room-answer", a: "Reviewer", ...room },
        { k: "room-task", a: "Reviewer", t: "Fix the login test", ...room },
        { k: "room-task", a: "Reviewer", ...room },
        { k: "room-task", a: "Reviewer", t: "Fix the docs", ...room },
        { k: "room-failed", a: "Reviewer", ...room },
        { k: "room-failed", a: "Builder", t: "Ship the docs", ...room },
        { k: "room-task", a: "Builder", t: "Ship the docs", ...room },
      ].map((message) => ({ principalId: "person", message })),
    );
    expect(yield* roomsChanged).toEqual([]);
  }).pipe(Effect.provide(testLayer)),
);
