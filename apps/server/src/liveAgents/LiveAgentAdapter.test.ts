import { expect, it } from "@effect/vitest";
import { RunId, ThreadId } from "@linecamp/contracts/baseSchemas";
import {
  LIVE_AGENT_INSTANCE_ID,
  type LiveAgentActivityItem,
  type LiveAgentPermission,
  type LiveAgentReport,
} from "@linecamp/contracts/liveAgent";
import * as AdapterContract from "@linecamp/provider-testing/adapterContract";
import * as AdapterHarness from "@linecamp/provider-testing/adapterHarness";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { LIVE_AGENT_DRIVER, makeLiveAgentAdapter } from "./LiveAgentAdapter.ts";
import { layerServices, setup } from "./LiveAgents.testkit.ts";
import * as LiveAgentTurns from "./LiveAgentTurns.ts";

interface Script {
  readonly items?: ReadonlyArray<LiveAgentActivityItem>;
  /** `null` keeps the agent working. */
  readonly report: Omit<LiveAgentReport, "id"> | null;
}

/** A connected agent that takes messages like an add-on does and answers from a script. */
const makeAgent = Effect.fn(function* (script: Script) {
  const room = yield* setup;
  const { token } = yield* room.live.join({
    tool: "pi",
    host: "laptop",
    session: "work",
    code: yield* room.add("ava", "Ava"),
  });
  const taken = yield* Deferred.make<string>();
  const prompts: Array<string> = [];
  const connect = Effect.gen(function* () {
    while (true) {
      const { delivery } = yield* room.live.poll(token, false);
      if (!delivery) continue;
      prompts.push(delivery.prompt);
      yield* room.live.report(token, { id: delivery.id, status: "delivered" });
      if (script.items) yield* room.live.activity(token, { id: delivery.id, items: script.items });
      yield* Deferred.succeed(taken, delivery.id);
      if (!script.report) return;
      yield* room.live.report(token, { id: delivery.id, ...script.report });
    }
  });
  const adapter = yield* makeLiveAgentAdapter({
    instanceId: LIVE_AGENT_INSTANCE_ID,
    turns: yield* LiveAgentTurns.LiveAgentTurns,
  });
  return { ...room, token, taken, prompts, connect, adapter };
});
const connected = Effect.fn(function* (script: Script) {
  const agent = yield* makeAgent(script);
  yield* agent.connect.pipe(Effect.orDie, Effect.forkScoped);
  return agent;
});
const answer = { report: { status: "replied", text: "Done here." } } as const;
const working = connected({ report: null }).pipe(
  Effect.map((agent) => ({ ...agent, awaitTurnStarted: Deferred.await(agent.taken) })),
);

AdapterContract.suite("LiveAgentAdapter", {
  driver: LIVE_AGENT_DRIVER,
  defaultModel: "ava",
  layer: layerServices.pipe(Layer.orDie),
  idle: () => connected(answer).pipe(Effect.orDie),
  basicTurn: () => connected(answer).pipe(Effect.orDie),
  multiTurn: () => connected(answer).pipe(Effect.orDie),
  interruptTurn: () => working.pipe(Effect.orDie),
  runtimeRequest: () =>
    Effect.gen(function* () {
      const agent = yield* connected({ report: null });
      yield* Effect.gen(function* () {
        const id = yield* Deferred.await(agent.taken);
        const permission = { key: "1", action: "bash", detail: "make" };
        const { decision } = yield* agent.live.permission(agent.token, { id, permission });
        if (decision !== "once") return;
        yield* agent.live.report(agent.token, { id, status: "replied", text: "Made." });
      }).pipe(Effect.orDie, Effect.forkScoped);
      return agent;
    }).pipe(Effect.orDie),
  turnFailure: () => connected({ report: { status: "failed" } }).pipe(Effect.orDie),
  usageLimitFailure: { unsupported: "Add-ons do not report why an agent stopped." },
  transportCrashMidTurn: () =>
    working.pipe(
      Effect.map((agent) => ({
        ...agent,
        // A new session never saw the message the old one had.
        triggerCrash: Effect.gen(function* () {
          const { code } = yield* agent.live.renewCode(agent.caller, "ava");
          yield* agent.live.join({ code, tool: "pi", host: "laptop", session: "next" });
        }).pipe(Effect.orDie),
      })),
      Effect.orDie,
    ),
  hungOpen: { unsupported: "Opening a session asks nothing of the agent." },
});

const layerTest = layerServices.pipe(Layer.provideMerge(AdapterHarness.testLayer()));

it.effect("shows a room task's work once, without the line that named it", () =>
  Effect.gen(function* () {
    const items: ReadonlyArray<LiveAgentActivityItem> = [
      { key: "1", kind: "text", status: "completed", text: "TASK: Fix it\n\nLooking now." },
      {
        key: "2",
        kind: "tool",
        status: "completed",
        title: "bash",
        input: '{"command":"ls"}',
        text: "a.ts",
      },
      { key: "3", kind: "tool", status: "running", title: "read", input: '{"path":"a.ts"}' },
      { key: "4", kind: "text", status: "completed", text: "Fixed\nin a.ts." },
    ];
    const agent = yield* connected({
      items,
      report: { status: "replied", text: "Fixed in a.ts." },
    });
    yield* agent.post("fix", "Fix the thing");
    yield* Deferred.await(agent.taken);
    const threadId = yield* agent.taskThread("fix");
    const harness = yield* AdapterHarness.open(agent.adapter, {
      threadId: ThreadId.make(threadId!),
      model: "ava",
    });
    const thread = yield* harness.ensureThread();
    const { turn, terminal } = yield* thread.turn("Fix the thing");
    expect(terminal.status).toBe("completed");
    expect(
      harness.turnItems(turn).map((item) => [item.type, item.status, "text" in item && item.text]),
    ).toEqual([
      ["assistant_message", "completed", "Looking now."],
      ["command_execution", "completed", false],
      ["dynamic_tool", "completed", false],
      ["assistant_message", "completed", "Fixed\nin a.ts."],
    ]);
    const request = (yield* agent.messages).find((message) => message.id === "fix")?.liveRequests;
    expect(request?.[0]?.task?.threadId).toBe(threadId);
    // The task's own message was not sent to the agent a second time.
    expect(agent.prompts).toHaveLength(1);

    yield* thread.turn("Now the other one");
    expect(agent.prompts[1]).toMatch(/^\[LineCamp thread: Adapter harness thread, message /);
    expect(agent.prompts[1]).toContain("Now the other one");
    expect(yield* agent.messages).toHaveLength(2);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("goes on with the same message after a restart, and refuses what cannot work", () =>
  Effect.gen(function* () {
    const agent = yield* connected({ report: null });
    const first = yield* Scope.make();
    const before = yield* AdapterHarness.open(agent.adapter, { model: "ava" }).pipe(
      Scope.provide(first),
    );
    const running = yield* (yield* before.ensureThread()).startTurn("Build it");
    const id = yield* Deferred.await(agent.taken);
    yield* Scope.close(first, Exit.void);
    yield* agent.live.report(agent.token, { id, status: "replied", text: "Built." });

    const after = yield* AdapterHarness.open(agent.adapter, { model: "ava" });
    const thread = yield* after.ensureThread({ existingProviderThread: running.providerThread });
    const resumed = yield* thread.turn("Continue where you left off.", {
      runId: RunId.make("run:next"),
      createdBy: "system",
      restartContinuationOfRunId: running.runId,
    });
    expect(resumed.terminal.status).toBe("completed");
    expect(after.assistantText(resumed.turn)).toBe("Built.");
    expect(agent.prompts).toHaveLength(1);

    const refusal = Effect.fn(function* (options: AdapterHarness.StartTurnOptions) {
      const { terminal } = yield* thread.turn("Hello", options);
      return terminal.failure?.message;
    });
    expect(yield* refusal({ runId: RunId.make("run:a"), createdBy: "agent" })).toContain(
      "Only people can write",
    );
    yield* agent.live.disconnect(agent.caller, "ava");
    expect(yield* refusal({ runId: RunId.make("run:b") })).toContain("Ava is not connected");
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("lets a person answer what the agent's tool asks, here or in its own session", () =>
  Effect.gen(function* () {
    const agent = yield* connected({ report: null });
    yield* agent.post("fix", "Fix the thing");
    const id = yield* Deferred.await(agent.taken);
    const ask = (permission: LiveAgentPermission) =>
      agent.live.permission(agent.token, { id, permission }).pipe(Effect.forkScoped);
    const bash = { key: "1", action: "bash", detail: "git push", always: "git *" };
    const first = yield* ask(bash);
    // Only a thread can show the question, so the message gets one without waiting a minute.
    const turns = yield* LiveAgentTurns.LiveAgentTurns;
    yield* turns.watch(id).pipe(
      Stream.filter((turn) => turn.permissions.length === 1),
      Stream.runHead,
    );
    const threadId = ThreadId.make((yield* agent.taskThread("fix"))!);
    const harness = yield* AdapterHarness.open(agent.adapter, { threadId, model: "ava" });
    const turn = yield* (yield* harness.ensureThread()).startTurn("Fix the thing");
    const asked = yield* turn.awaitRequest();
    yield* turn.respond({ requestId: asked.id, decision: "acceptAlways" });
    expect((yield* Fiber.join(first)).decision).toBe("always");
    // The add-on asks again when the answer got lost on its way.
    expect((yield* Fiber.join(yield* ask(bash))).decision).toBe("always");

    const second = yield* ask({ key: "2", action: "question", detail: "Which?", elsewhere: true });
    const question = yield* turn.awaitRequest();
    expect(
      Exit.isFailure(
        yield* Effect.exit(turn.respond({ requestId: question.id, decision: "accept" })),
      ),
    ).toBe(true);
    // The add-on stops asking once the person answered in the session itself.
    yield* Fiber.interrupt(second);
    yield* TestClock.adjust("10 seconds");
    yield* turns.watch(id).pipe(
      Stream.filter((state) => state.permissions.length === 0),
      Stream.runHead,
    );
    yield* agent.live.report(agent.token, { id, status: "replied", text: "Fixed." });
    expect((yield* turn.awaitTerminal()).status).toBe("completed");
    expect(
      harness
        .turnItems(turn)
        .flatMap((item) =>
          item.type === "approval_request" ? [[item.prompt, item.options?.length]] : [],
        ),
    ).toEqual([
      ["git push", 3],
      ["Which?", 0],
    ]);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);
