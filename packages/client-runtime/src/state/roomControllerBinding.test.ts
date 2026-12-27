import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as Schema from "effect/Schema";
import * as DateTime from "effect/DateTime";
import { roomSuggestionThreadFrame, offeredRoomThreadSuggestion } from "./roomSuggestionThread.ts";
import { expect, it, vi } from "@effect/vitest";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { AgentProfile } from "@linecamp/contracts/agentProfile";
import {
  AuthSessionId,
  EnvironmentId,
  EventId,
  MessageId,
  RunId,
  ThreadId,
} from "@linecamp/contracts/baseSchemas";
import type {
  OrchestrationV2PromptSuggestion,
  OrchestrationV2Run,
} from "@linecamp/contracts/orchestrationV2";
import { ProviderInstanceId } from "@linecamp/contracts/providerInstance";
import type { RoomMessage, RoomPost } from "@linecamp/contracts/room";
import { type WorkspaceOwnerAccess, WorkspaceOwnerError } from "@linecamp/contracts/workspaceOwner";
import { ConnectionBlockedError } from "../connection/model.ts";
import { RoomController, type RoomPort } from "../roomController.ts";
import {
  bindRoomController,
  ownerBoundControllerAtoms,
  roomConnectionGate,
  type RoomConnectionGate,
} from "./roomControllerBinding.ts";
function makeController() {
  const unavailable = async () => {
    throw new Error("unexpected request");
  };
  const port: RoomPort = {
    list: async () => ({ rooms: [], next: null }),
    profiles: async () => [],
    get: unavailable,
    history: unavailable,
    create: unavailable,
    post: unavailable,
    archive: unavailable,
    member: unavailable,
  };
  return new RoomController(port, () => "request");
}

it.effect("accepts live owner access and waits for a fresh stream value after reconnect", () =>
  Effect.gen(function* () {
    const registry = AtomRegistry.make({
      scheduleTask: (f) => {
        f();
        return () => {};
      },
    });
    const frames = yield* Queue.make<WorkspaceOwnerAccess>();
    const emit = (frame: WorkspaceOwnerAccess) => {
      Queue.offerUnsafe(frames, frame);
      Queue.flushUnsafe(frames);
    };
    const access = Atom.make(Stream.fromQueue(frames));
    const connection = Atom.make<RoomConnectionGate>("allowed");
    const controller = makeController();
    const unmount = registry.mount(access);
    const stop = bindRoomController(registry, controller, access, connection);
    try {
      const frame = { sessionId: AuthSessionId.make("session-a"), bindingRevision: "1" };
      emit(frame);
      expect(registry.get(access)).toMatchObject({ _tag: "Success", waiting: true });
      expect(controller.getSnapshot().access).toBe("allowed");
      controller.setTitle("private draft");

      registry.set(connection, "checking");
      registry.set(connection, "allowed");
      expect(registry.get(access)).toMatchObject({ _tag: "Success", value: frame, waiting: true });
      expect(controller.getSnapshot()).toMatchObject({
        access: "checking",
        title: "private draft",
      });

      emit({ ...frame });
      expect(controller.getSnapshot()).toMatchObject({ access: "allowed", title: "private draft" });
      emit(null);
      expect(controller.getSnapshot()).toMatchObject({ access: "denied", title: "" });
    } finally {
      stop();
      unmount();
      registry.dispose();
      Queue.shutdownUnsafe(frames);
    }
  }),
);

it("keeps registry-owned drafts across view mounts, fences stale access, refreshes rebind and disposes", () => {
  const access = Atom.family((_env: string) =>
    Atom.make<AsyncResult.AsyncResult<WorkspaceOwnerAccess, unknown>>(AsyncResult.initial()),
  );
  const connection = Atom.family((_env: string) => Atom.make<RoomConnectionGate>("allowed"));
  const controllers = ownerBoundControllerAtoms(makeController, access, connection);
  const registry = AtomRegistry.make({
      scheduleTask: (f) => {
        f();
        return () => {};
      },
    }),
    second = AtomRegistry.make({
      scheduleTask: (f) => {
        f();
        return () => {};
      },
    });
  try {
    const state = controllers("a"),
      a = registry.get(state);
    const b = registry.get(controllers("b"));
    const another = second.get(state);
    const frame = { sessionId: AuthSessionId.make("session-a"), bindingRevision: "1" };
    registry.set(access("a"), AsyncResult.success(frame));
    expect(a.getSnapshot().access).toBe("allowed");
    a.setTitle("private draft");
    const unmount = registry.mount(state);
    unmount();
    registry.set(connection("a"), "checking");
    expect(a.getSnapshot().access).toBe("checking");
    expect(registry.get(state)).toBe(a);
    expect(a.getSnapshot().title).toBe("private draft");
    expect(b.getSnapshot().title).toBe("");
    expect(another.getSnapshot().title).toBe("");
    registry.set(connection("a"), "allowed");
    expect(a.getSnapshot().access).toBe("checking");
    registry.set(access("a"), AsyncResult.success({ ...frame }));
    expect(a.getSnapshot().title).toBe("private draft");
    registry.set(access("a"), AsyncResult.success(null));
    expect(a.getSnapshot()).toMatchObject({ access: "denied", title: "" });
    registry.refresh(access("a"));
    registry.set(access("a"), AsyncResult.success({ ...frame, bindingRevision: "2" }));
    expect(a.getSnapshot().access).toBe("allowed");
    a.setTitle("retained on storage failure");
    registry.set(
      access("a"),
      AsyncResult.failure(Cause.fail(new WorkspaceOwnerError({ reason: "storage_failed" }))),
    );
    expect(a.getSnapshot()).toMatchObject({
      access: "checking",
      title: "retained on storage failure",
    });
    registry.set(
      access("a"),
      AsyncResult.failure(Cause.fail(new WorkspaceOwnerError({ reason: "owner_required" }))),
    );
    expect(a.getSnapshot()).toMatchObject({ access: "denied", title: "" });
    registry.set(access("a"), AsyncResult.success({ ...frame, bindingRevision: "2" }));
    a.setTitle("another draft");
    registry.set(connection("a"), "ended");
    registry.set(access("a"), AsyncResult.success({ ...frame, bindingRevision: "3" }));
    expect(a.getSnapshot()).toMatchObject({ access: "denied", title: "" });
    registry.dispose();
    expect(a.getSnapshot().access).toBe("denied");
    expect(() => registry.set(access("a"), AsyncResult.success(frame))).toThrow(
      "registry is disposed",
    );
  } finally {
    registry.dispose();
    second.dispose();
  }
});

it("keeps rooms shown while access is asked again, for ten seconds or until a refusal", async () => {
  vi.useFakeTimers();
  try {
    const controller = makeController();
    const owner = { sessionId: AuthSessionId.make("session-a"), bindingRevision: "1" };
    controller.checking();
    expect(controller.getSnapshot().shown).toBe(false);
    controller.authorize(owner);
    await vi.advanceTimersByTimeAsync(0);

    controller.checking();
    controller.checking();
    expect(controller.getSnapshot()).toMatchObject({
      access: "checking",
      shown: true,
      rooms: { _tag: "Success" },
    });
    await vi.advanceTimersByTimeAsync(9_000);
    controller.authorize(owner);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(controller.getSnapshot().shown).toBe(true);

    controller.checking();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(controller.getSnapshot()).toMatchObject({ access: "checking", shown: false });

    controller.authorize(owner);
    controller.checking();
    controller.authorize(null);
    expect(controller.getSnapshot()).toMatchObject({ access: "denied", shown: false });
  } finally {
    vi.useRealTimers();
  }
});

it("hides rooms at once when the server refuses the device, and keeps the draft", () => {
  const blocked = (reason: "authentication" | "permission" | "configuration") =>
    roomConnectionGate({
      desired: true,
      network: "online",
      phase: "blocked",
      stage: null,
      attempt: 1,
      generation: 1,
      lastFailure: new ConnectionBlockedError({ reason, detail: "Sign in to continue." }),
      retryAt: null,
      refusedRouteIds: [],
    });
  expect(blocked("configuration")).toBe("checking");
  const registry = AtomRegistry.make();
  const access = Atom.make<AsyncResult.AsyncResult<WorkspaceOwnerAccess, unknown>>(
    AsyncResult.initial(),
  );
  for (const reason of ["authentication", "permission"] as const) {
    const connection = Atom.make<RoomConnectionGate>("allowed");
    const controller = makeController();
    const stop = bindRoomController(registry, controller, access, connection);
    controller.authorize({ sessionId: AuthSessionId.make("session-a"), bindingRevision: "1" });
    controller.setTitle("private draft");
    registry.set(connection, "checking");
    expect(controller.getSnapshot().shown).toBe(true);
    registry.set(connection, blocked(reason));
    expect(controller.getSnapshot()).toMatchObject({
      access: "checking",
      shown: false,
      title: "private draft",
    });
    stop();
  }
  registry.dispose();
});

const decodeProfile = Schema.decodeSync(AgentProfile);
async function roomComposerHarness() {
  const profile = decodeProfile({
    id: "reviewer",
    name: "Reviewer",
    purpose: "Review changes",
    environmentId: "host",
    modelSelection: { instanceId: "fixture", model: "fixture" },
    runtimeModeCeiling: "approval-required",
    concurrency: 1,
    revision: 1,
    archivedAt: null,
    createdAt: "2026-01-01",
    updatedAt: "2026-01-01",
  });
  const room = { id: "room-a", title: "Review", archivedAt: null, createdAt: "2026-01-01" };
  const reply = (runId: string): RoomMessage => ({
    id: `reply-${runId}`,
    roomId: room.id,
    sequence: 1,
    parentId: null,
    authorPrincipalId: "agent",
    text: "Review finished.",
    createdAt: "2026-01-01",
    agentReply: {
      profileId: profile.id,
      profileName: profile.name,
      workflowRunId: "workflow",
      threadId: "agent-thread",
      runId,
      status: "completed",
    },
  });
  let messages: readonly RoomMessage[] = [reply("run-1")];
  const posts: RoomPost[] = [];
  const predictions: Array<(suggestion: OrchestrationV2PromptSuggestion) => void> = [];
  const port: RoomPort = {
    list: async () => ({ rooms: [room], next: null }),
    get: async (id) => ({ room: { ...room, id }, memberIds: [profile.id] }),
    profiles: async () => [profile],
    history: async (roomId) => ({
      messages: roomId === room.id ? messages : [],
      next: messages.length,
      hasMore: false,
    }),
    create: async () => room,
    post: async (input) => {
      posts.push(input);
      const message = {
        ...input,
        sequence: 2,
        authorPrincipalId: "owner",
        createdAt: "2026-01-01",
      };
      messages = [message];
      return message;
    },
    archive: async () => room,
    member: async () => ({ room, memberIds: [profile.id] }),
    watchSuggestion: (_threadId, listener) => {
      predictions.push(listener);
      return () => {};
    },
  };
  const controller = new RoomController(port, () => "post-id");
  const stop = controller.subscribe(() => {});
  controller.setMentionSupport(true);
  controller.authorize({ sessionId: AuthSessionId.make("session-a"), bindingRevision: "1" });
  controller.open(room.id);
  await controller.refresh();
  return {
    controller,
    port,
    profile,
    room,
    stop,
    posts,
    predictions,
    complete: async (runId: string, environmentId?: string) => {
      const message = reply(runId);
      messages = [
        environmentId
          ? { ...message, agentReply: { ...message.agentReply!, environmentId } }
          : message,
      ];
      await controller.refresh();
    },
  };
}

it("accepts only the current room prediction into an empty draft and preserves its explicit recipient", async () => {
  const h = await roomComposerHarness();
  const { controller } = h;
  try {
    const emit = h.predictions[0]!;
    emit({ runId: RunId.make("older-run"), text: "Discard this" });
    expect(controller.offeredSuggestion()).toBeNull();
    emit({ runId: RunId.make("run-1"), text: "Explain the findings" });
    expect(controller.offeredSuggestion()).toBe("@Reviewer Explain the findings");
    for (const modifier of [
      { shiftKey: true },
      { ctrlKey: true },
      { altKey: true },
      { metaKey: true },
      { isComposing: true },
      { keyCode: 229 },
    ]) {
      expect(controller.composerKey({ key: "Tab", ...modifier })).toBe(false);
    }
    expect(controller.getSnapshot().text).toBe("");
    controller.setText("My own follow-up");
    expect(controller.acceptSuggestion()).toBe(false);
    expect(controller.getSnapshot().text).toBe("My own follow-up");
    controller.setText("");
    expect(controller.composerKey({ key: "Tab" })).toBe(true);
    expect(controller.getSnapshot().text).toBe("@Reviewer Explain the findings");
    expect(h.posts).toEqual([]);
    await controller.post();
    await controller.refresh();
    expect(h.posts).toMatchObject([
      { text: "@Reviewer Explain the findings", mentionProfileIds: ["reviewer"] },
    ]);
    expect(controller.offeredSuggestion()).toBeNull();

    await h.complete("run-2");
    const current = h.predictions.at(-1)!;
    emit({ runId: RunId.make("run-1"), text: "Old answer" });
    expect(controller.offeredSuggestion()).toBeNull();
    current({ runId: RunId.make("run-2"), text: "Summarize it" });
    expect(controller.composerKey({ key: "Escape" })).toBe(true);
    current({ runId: RunId.make("run-2"), text: "Still dismissed" });
    expect(controller.composerKey({ key: "Tab" })).toBe(false);
    expect(controller.getSnapshot().text).toBe("");

    controller.setText("@Rev");
    expect(controller.composerKey({ key: "Tab" })).toBe(true);
    expect(controller.getSnapshot().text).toBe("@Reviewer ");
    controller.setText("@Review ");
    expect(controller.getSnapshot().mentions).toEqual([]);
    await controller.post();
    await controller.refresh();
    expect(h.posts[1]).not.toHaveProperty("mentionProfileIds");
    expect(h.posts).toHaveLength(2);
  } finally {
    h.stop();
    controller.clear();
    await controller.refresh();
  }
});

it("ignores late prediction callbacks after changing rooms or owner sessions, including reopening the same room", async () => {
  const h = await roomComposerHarness();
  const { controller } = h;
  try {
    const previous = h.predictions[0]!;
    controller.open("room-b");
    await controller.refresh();
    previous({ runId: RunId.make("run-1"), text: "Room A private text" });
    expect(controller.getSnapshot().suggestion).toBeNull();
    expect(controller.offeredSuggestion()).toBeNull();

    controller.clear();
    controller.authorize({ sessionId: AuthSessionId.make("session-b"), bindingRevision: "2" });
    controller.open("room-a");
    await controller.refresh();
    previous({ runId: RunId.make("run-1"), text: "Previous session private text" });
    expect(controller.getSnapshot().suggestion).toBeNull();
    expect(controller.offeredSuggestion()).toBeNull();
    h.predictions.at(-1)!({ runId: RunId.make("run-1"), text: "Current session suggestion" });
    expect(controller.offeredSuggestion()).toBe("@Reviewer Current session suggestion");
    expect(h.posts).toEqual([]);
  } finally {
    h.stop();
    controller.clear();
    await controller.refresh();
  }
});

it("withdraws a room prediction when the linked agent thread starts another turn, including after that turn is cancelled", () => {
  const now = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");
  const threadId = ThreadId.make("room-agent-thread");
  const first: OrchestrationV2Run = {
    id: RunId.make("room-reply"),
    threadId,
    ordinal: 1,
    providerInstanceId: ProviderInstanceId.make("fixture"),
    modelSelection: { instanceId: ProviderInstanceId.make("fixture"), model: "fixture" },
    providerThreadId: null,
    userMessageId: MessageId.make("room-question"),
    rootNodeId: null,
    activeAttemptId: null,
    status: "completed",
    requestedAt: now,
    startedAt: now,
    completedAt: now,
    checkpointId: null,
    contextHandoffId: null,
  };
  const second: OrchestrationV2Run = {
    ...first,
    id: RunId.make("direct-thread-follow-up"),
    ordinal: 2,
    status: "running",
    completedAt: null,
  };
  const suggestion = { runId: first.id, text: "Explain the result" };
  expect(offeredRoomThreadSuggestion(suggestion, null)).toBeNull();
  let state = roomSuggestionThreadFrame(null, {
    kind: "snapshot",
    snapshotSequence: 10,
    projection: { thread: { deletedAt: null }, runs: [first] },
  });
  expect(offeredRoomThreadSuggestion(suggestion, state)).toBe(suggestion);
  state = roomSuggestionThreadFrame(state, {
    kind: "event",
    sequence: 11,
    event: {
      id: EventId.make("new-turn"),
      threadId,
      occurredAt: now,
      type: "run.created",
      payload: second,
    },
  });
  expect(offeredRoomThreadSuggestion(suggestion, state)).toBeNull();
  const cancelled = {
    ...second,
    status: "cancelled" as const,
    completedAt: DateTime.add(now, { seconds: 1 }),
  };
  state = roomSuggestionThreadFrame(state, {
    kind: "event",
    sequence: 12,
    event: {
      id: EventId.make("cancel-turn"),
      threadId,
      occurredAt: now,
      type: "run.updated",
      payload: cancelled,
    },
  });
  expect(offeredRoomThreadSuggestion(suggestion, state)).toBeNull();
  state = roomSuggestionThreadFrame(state, {
    kind: "snapshot",
    snapshotSequence: 12,
    projection: { thread: { deletedAt: null }, runs: [first, cancelled] },
  });
  expect(offeredRoomThreadSuggestion(suggestion, state)).toBeNull();
});

it("retries room membership after a lost response without toggling it off and fences abandoned setup", async () => {
  const h = await roomComposerHarness();
  const { controller, profile, room, port } = h;
  const members = new Set<string>();
  let attempts = 0;
  port.get = async () => ({ room, memberIds: [...members] });
  port.member = async (_roomId, profileId, present) => {
    attempts++;
    if (present) members.add(profileId);
    else members.delete(profileId);
    if (attempts === 1) throw new Error("response lost after commit");
    return { room, memberIds: [...members] };
  };
  try {
    await controller.refresh();
    controller.setupAgent("create");
    const capture = controller.getSnapshot();
    await controller.addAgent(
      profile,
      room.id,
      capture.authorityGeneration,
      capture.agentSetupGeneration,
    );
    expect(members.has(profile.id)).toBe(true);
    expect(controller.getSnapshot()).toMatchObject({ error: true, savedAgent: profile });
    await controller.addAgent(
      profile,
      room.id,
      capture.authorityGeneration,
      capture.agentSetupGeneration,
    );
    expect(members.has(profile.id)).toBe(true);
    expect(controller.getSnapshot()).toMatchObject({
      error: false,
      agentSetup: "closed",
      savedAgent: null,
    });
    expect(attempts).toBe(2);
    controller.setupAgent("create");
    const whileSaving = controller.getSnapshot();
    const mutation = Promise.withResolvers<typeof room>();
    port.archive = () => mutation.promise;
    const updatingRoom = controller.archive();
    await controller.addAgent(
      profile,
      room.id,
      whileSaving.authorityGeneration,
      whileSaving.agentSetupGeneration,
    );
    expect(controller.getSnapshot()).toMatchObject({ busy: true, savedAgent: profile });
    expect(attempts).toBe(2);
    mutation.resolve(room);
    await updatingRoom;
    await controller.addAgent(
      profile,
      room.id,
      whileSaving.authorityGeneration,
      whileSaving.agentSetupGeneration,
    );
    expect(controller.getSnapshot()).toMatchObject({ savedAgent: null, agentSetup: "closed" });
    expect(attempts).toBe(3);
    controller.setupAgent("connect");
    const abandoned = controller.getSnapshot();
    controller.setupAgent("closed");
    controller.connectedAgentHost(
      EnvironmentId.make("other-host"),
      room.id,
      abandoned.authorityGeneration,
      abandoned.agentSetupGeneration,
    );
    await controller.addAgent(
      profile,
      room.id,
      abandoned.authorityGeneration,
      abandoned.agentSetupGeneration,
    );
    expect(controller.getSnapshot().agentSetup).toBe("closed");
    expect(attempts).toBe(3);
    controller.setupAgent("create");
    const leftRoom = controller.getSnapshot();
    controller.open(null);
    controller.open(room.id);
    await controller.refresh();
    await controller.addAgent(
      profile,
      room.id,
      leftRoom.authorityGeneration,
      leftRoom.agentSetupGeneration,
    );
    expect(attempts).toBe(3);
    controller.clear();
    controller.authorize({ sessionId: AuthSessionId.make("different"), bindingRevision: "3" });
    controller.open(room.id);
    await controller.refresh();
    await controller.addAgent(
      profile,
      room.id,
      capture.authorityGeneration,
      capture.agentSetupGeneration,
    );
    expect(attempts).toBe(3);
  } finally {
    h.stop();
    controller.clear();
    await controller.refresh();
  }
});

it("does not query local prompt suggestions for a reply produced on another machine", async () => {
  const h = await roomComposerHarness();
  try {
    const count = h.predictions.length;
    await h.complete("remote-run", "worker-host");
    expect(h.predictions).toHaveLength(count);
    h.predictions.at(-1)!({ runId: RunId.make("remote-run"), text: "Wrong host" });
    expect(h.controller.offeredSuggestion()).toBeNull();
  } finally {
    h.stop();
    h.controller.clear();
    await h.controller.refresh();
  }
});

it("inserts room-member shortcuts without losing draft or recipient identities", async () => {
  const h = await roomComposerHarness();
  const { controller } = h;
  try {
    const second = { ...h.profile, id: "second", name: "Second Agent" };
    h.port.profiles = async () => [
      h.profile,
      second,
      { ...h.profile, id: "archived", archivedAt: "now" },
      { ...h.profile, id: "outsider" },
    ];
    h.port.get = async () => ({ room: h.room, memberIds: [h.profile.id, second.id, "archived"] });
    await controller.refresh();
    expect(controller.mentionShortcuts().map((p) => p.id)).toEqual([h.profile.id, second.id]);
    controller.setText("Keep this draft.");
    controller.insertMention(h.profile.id);
    controller.insertMention(second.id);
    controller.insertMention(h.profile.id);
    expect(controller.getSnapshot().text).toBe("Keep this draft. @Reviewer @Second Agent ");
    expect(controller.getSnapshot().mentions.map((mention) => mention.profileId)).toEqual([
      h.profile.id,
      second.id,
    ]);
    expect(h.posts).toHaveLength(0);
    expect(controller.getSnapshot().caret).toBe(controller.getSnapshot().text.length);
    controller.setText(controller.getSnapshot().text + "Continue");
    expect(controller.getSnapshot().mentions).toHaveLength(2);
    controller.insertMention("outsider");
    controller.insertMention("archived");
    expect(controller.getSnapshot().mentions).toHaveLength(2);
    await controller.post();
    expect(h.posts[0]?.mentionProfileIds).toEqual([h.profile.id, second.id].sort());
    controller.setText("x".repeat(16000));
    controller.insertMention(second.id);
    expect(controller.getSnapshot().text).toHaveLength(16000);
    expect(controller.getSnapshot().mentions).toHaveLength(0);
    h.port.get = async () => ({
      room: { ...h.room, archivedAt: "now" },
      memberIds: [h.profile.id],
    });
    await controller.refresh();
    controller.setText("Archived draft");
    controller.insertMention(h.profile.id);
    expect(controller.getSnapshot().text).toBe("Archived draft");
  } finally {
    h.stop();
  }
});
