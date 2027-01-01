import { expect, it } from "@effect/vitest";
import { ProjectId } from "@linecamp/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";

import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import { layerServices, setup } from "./LiveAgents.testkit.ts";
import * as LiveAgentThreads from "./LiveAgentThreads.ts";
import { taskTitleFromMessage } from "./taskTitle.ts";

it("names a task after its message", () => {
  const name = (text: string) => taskTitleFromMessage(text, "Ava");
  expect(name("@Ava, fix the login page\nIt is broken.")).toBe("fix the login page");
  expect(name("@Ava")).toBe("Room task");
  const long = name(`Please look at ${"every single page ".repeat(9)}`);
  expect(long).toMatch(/\S…$/);
  expect(long.length).toBeLessThanOrEqual(61);
});

it.effect("opens one thread per task, also when the agent never said it was one", () =>
  Effect.gen(function* () {
    const launched = yield* Queue.unbounded<ThreadLaunch.ThreadLaunchInput>();
    const folders = Layer.succeed(ManagedProjectFolders.ManagedProjectFolders, {
      ensureScratchProject: Effect.succeed({ projectId: ProjectId.make("scratch") }),
    } as never);
    let failures = 0;
    const launches = Layer.succeed(ThreadLaunch.ThreadLaunchService, {
      launch: (input: ThreadLaunch.ThreadLaunchInput) =>
        failures-- > 0 ? Effect.fail("busy") : Queue.offer(launched, input),
    } as never);
    yield* Effect.gen(function* () {
      const { live, add, post } = yield* setup;
      const { token } = yield* live.join({
        tool: "pi",
        host: "laptop",
        session: "work",
        code: yield* add("ava", "Ava"),
      });
      const take = Effect.fn(function* (id: string, text: string) {
        yield* post(id, text);
        const delivery = (yield* live.poll(token, false)).delivery!;
        yield* live.report(token, { id: delivery.id, status: "delivered" });
        return delivery.id;
      });

      const quick = yield* take("quick", "What time is it?");
      yield* TestClock.adjust("20 seconds");
      yield* live.report(token, { id: quick, status: "replied", text: "Noon." });

      const named = yield* take("named", "The build is red");
      yield* live.activity(token, {
        id: named,
        items: [{ key: "1", kind: "text", status: "completed", text: "TASK: Fix the build" }],
      });
      const first = yield* Queue.take(launched);
      expect(first).toMatchObject({
        projectId: "scratch",
        title: "Fix the build",
        modelSelection: { instanceId: "live", model: "ava" },
        runtimeMode: "approval-required",
        initialMessage: { text: "The build is red" },
      });
      yield* live.report(token, { id: named, status: "replied", text: "Green." });

      failures = 2;
      yield* take("slow", "@Ava tidy the docs");
      yield* TestClock.adjust("45 seconds");
      expect(yield* Queue.size(launched)).toBe(0);
      yield* TestClock.adjust("75 seconds");
      expect((yield* Queue.take(launched)).title).toBe("tidy the docs");
      yield* TestClock.adjust("5 minutes");
      expect(yield* Queue.size(launched)).toBe(0);
    }).pipe(
      Effect.provide(
        LiveAgentThreads.layer.pipe(
          Layer.provide(Layer.merge(folders, launches)),
          Layer.provideMerge(layerServices),
        ),
      ),
    );
  }),
);
