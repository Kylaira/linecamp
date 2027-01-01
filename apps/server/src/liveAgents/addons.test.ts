// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch, effecttsgo/global-fetch-in-effect, effecttsgo/global-timers, effecttsgo/process-env-in-effect -- Runs the downloaded add-ons and the install script the way an agent's computer does.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";

import { expect, it } from "@effect/vitest";
import type { LiveAgentsSnapshot } from "@linecamp/contracts/liveAgent";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import { address, layerHttp, replyTo, setup, until, workOn } from "./LiveAgents.testkit.ts";
import * as LiveAgentTurns from "./LiveAgentTurns.ts";

/** Loads an add-on the way an agent tool does, from the file the server hands out. */
const loadAddon = (tool: "pi" | "opencode") =>
  Effect.gen(function* () {
    const base = yield* address;
    const folder = yield* Effect.acquireRelease(
      Effect.promise(() => NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "lc-live-addon-"))),
      (path) => Effect.promise(() => NodeFSP.rm(path, { recursive: true, force: true })),
    );
    return yield* Effect.promise(async () => {
      const file = NodePath.join(folder, `${tool}.mjs`);
      await NodeFSP.writeFile(
        file,
        await (await fetch(`${base}/api/live-agents/${tool}.js`)).text(),
      );
      const before = process.env.XDG_CONFIG_HOME;
      process.env.XDG_CONFIG_HOME = folder;
      try {
        const module = await import(NodeURL.pathToFileURL(file).href);
        return { base, folder, addon: module.default };
      } finally {
        if (before === undefined) delete process.env.XDG_CONFIG_HOME;
        else process.env.XDG_CONFIG_HOME = before;
      }
    });
  });
/** Disconnect arrives between two of the add-on's requests, so no waiting request can pass it on. */
const betweenRequests = Effect.acquireRelease(
  Effect.sync(() => {
    const real = globalThis.fetch;
    globalThis.fetch = (input, init) =>
      String(input).endsWith("/poll") && String(init?.body).includes('"id"')
        ? Promise.resolve(Response.json({ delivery: null }))
        : real(input, init);
    return real;
  }),
  (real) => Effect.sync(() => void (globalThis.fetch = real)),
);
/** Everything the add-on sends from here on. */
const keepRequests = Effect.acquireRelease(
  Effect.sync(() => {
    const real = globalThis.fetch;
    const bodies: string[] = [];
    globalThis.fetch = (input, init) => {
      bodies.push(String(init?.body));
      return real(input, init);
    };
    return { real, bodies };
  }),
  ({ real }) => Effect.sync(() => void (globalThis.fetch = real)),
);
/** Holds back the add-on's answer until `release`, the way a server that restarts does. */
const holdAnswer = Effect.acquireRelease(
  Effect.sync(() => {
    const real = globalThis.fetch;
    const answered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    globalThis.fetch = async (input, init) => {
      if (String(input).endsWith("/report") && String(init?.body).includes('"replied"')) {
        answered.resolve();
        await release.promise;
      }
      return real(input, init);
    };
    return { real, answered: answered.promise, release: () => release.resolve() };
  }),
  ({ real }) => Effect.sync(() => void (globalThis.fetch = real)),
);
it.live("runs the Pi add-on inside an open session", () =>
  Effect.gen(function* () {
    const room = yield* setup;
    const { live, caller, rooms, add, post, messages } = room;
    const { base, folder, addon } = yield* loadAddon("pi");
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        delete process.env.LINECAMP_PI_SESSION;
      }),
    );
    let busy = false;
    const pi = (sessionId: string, file: string) => {
      const handlers: Record<string, (event: unknown, ctx: unknown) => unknown> = {};
      const entries: { type: string; message: unknown }[] = [];
      const notices: string[] = [];
      let idle = true;
      const disconnected = Promise.withResolvers<void>();
      const aborted = Promise.withResolvers<void>();
      let command: (args: string, ctx: unknown) => Promise<void> = async () => {};
      const ctx = {
        mode: "tui",
        cwd: "/work",
        isIdle: () => idle,
        hasPendingMessages: () => false,
        abort: () => {
          aborted.resolve();
          idle = true;
          say("assistant", [], "aborted");
          handlers.agent_settled?.({}, ctx);
        },
        ui: {
          notify: (text: string) => {
            notices.push(text);
            if (text === "LineCamp disconnected this agent.") disconnected.resolve();
          },
          setStatus: () => {},
        },
        sessionManager: {
          getSessionId: () => sessionId,
          getSessionFile: () => file,
          getBranch: () => entries,
        },
      };
      const say = (role: string, content: unknown, stopReason?: string) =>
        entries.push({
          type: "message",
          message: { role, content, stopReason, timestamp: entries.length },
        });
      addon({
        on: (event: string, handler: (typeof handlers)[string]) => (handlers[event] = handler),
        registerCommand: (_name: string, options: { handler: typeof command }) =>
          (command = options.handler),
        getSessionName: () => "Fix the build",
        sendUserMessage: (text: string) => {
          say("user", text);
          if (busy) {
            idle = false;
            const call = {
              type: "toolCall",
              id: "1",
              name: "bash",
              arguments: { command: "make" },
            };
            say(
              "assistant",
              [
                { type: "thinking", thinking: "A thought" },
                { type: "text", text: "TASK: Fix it" },
                call,
              ],
              "toolUse",
            );
            entries.push({
              type: "message",
              message: {
                role: "toolResult",
                toolCallId: "1",
                isError: true,
                content: [{ type: "text", text: "x".repeat(9_000) }],
              },
            });
            const message = {
              role: "assistant",
              timestamp: -1,
              content: [{ type: "text", text: "Nea" }],
            };
            handlers.message_update?.({ message }, ctx);
            return;
          }
          say("assistant", [{ type: "text", text: "Looking" }], "toolUse");
          say("assistant", [{ type: "text", text: `Answer from ${sessionId}` }], "stop");
          setTimeout(() => handlers.agent_settled?.({}, ctx), 10);
        },
      });
      return {
        notices,
        disconnected: disconnected.promise,
        aborted: aborted.promise,
        run: (args: string) => Effect.promise(() => command(args, ctx)),
        emit: (event: string, value: unknown) =>
          Effect.promise(async () => handlers[event]?.(value, ctx)),
      };
    };
    const session = pi("one", "/one.jsonl");
    yield* session.run("nonsense");
    yield* session.run(`${base} wrong`);
    const saved = NodePath.join(folder, "linecamp", "live");
    // What the invite script leaves for a session it only knows by its process.
    const invited = NodePath.join(saved, `pi-${process.pid}`);
    const joined = yield* live.join({
      code: (yield* live.invite(caller, { roomId: "room" })).code,
      tool: "pi",
      host: "mini",
      session: "work",
      name: "Work",
    });
    yield* Effect.promise(async () => {
      await NodeFSP.mkdir(invited, { recursive: true });
      await NodeFSP.writeFile(NodePath.join(invited, "address"), `${base}\n`);
      await NodeFSP.writeFile(NodePath.join(invited, "name"), "Work\n");
      await NodeFSP.writeFile(
        NodePath.join(invited, "token"),
        `authorization: Bearer ${joined.token}\n`,
      );
    });
    const guest = pi("guest", "/guest.jsonl");
    yield* guest.emit("session_start", { reason: "reload" });
    yield* post("hello", "Hello");
    expect((yield* until(room, messages, replyTo("hello"))).at(-1)?.text).toBe("Answer from guest");
    expect(guest.notices).toEqual([expect.stringContaining("Connected to LineCamp as Work")]);
    expect(process.env.LINECAMP_PI_SESSION).toBe("guest");
    yield* guest.run("off");
    yield* guest.emit("session_shutdown", { reason: "quit" });
    yield* live.disconnect(caller, joined.profileId);
    yield* rooms.setMember(caller, {
      roomId: "room",
      profileId: joined.profileId,
      present: false,
    });

    const code = yield* add("ava", "Ava");
    yield* session.run(`${base}/ ${code}`);
    expect(session.notices[0]).toContain("Copy the /linecamp line");
    expect(session.notices[1]).toContain("already used or has expired");
    expect(session.notices[2]).toContain("Connected to LineCamp as Ava");

    yield* post("a", "First");
    const history = yield* until(room, messages, replyTo("a"));
    expect(history.at(-1)?.text).toBe("Answer from one");
    const files = yield* Effect.promise(() => NodeFSP.readdir(saved));
    expect(files.map((name) => NodePath.extname(name)).toSorted()).toEqual([".json", ".room"]);
    for (const name of files)
      expect(
        (yield* Effect.promise(() => NodeFSP.stat(NodePath.join(saved, name)))).mode & 0o777,
      ).toBe(0o600);
    const roomFile = NodePath.join(
      saved,
      files.find((name) => name.endsWith(".room"))!,
    );
    const read = yield* Effect.promise(() =>
      NodeUtil.promisify(NodeChildProcess.execFile)("curl", ["-K", roomFile]),
    );
    expect(read.stdout).toContain("> Answer from one");

    const requests = yield* keepRequests;
    busy = true;
    yield* post("task", "Fix the build");
    const work = yield* workOn("task:ava", (turn) => turn.items.length === 3);
    // What the agent only thought stays in its session.
    expect(requests.bodies.join()).toContain("TASK: Fix it");
    expect(requests.bodies.join()).not.toContain("A thought");
    expect(work).toEqual([
      { kind: "text", status: "completed", text: "TASK: Fix it" },
      {
        kind: "tool",
        status: "failed",
        title: "bash",
        input: '{"command":"make"}',
        text: `${"x".repeat(8_000)}\n\n[The rest did not fit.]`,
      },
      { kind: "text", status: "running", text: "Nea" },
    ]);
    // Stopping the task ends the run, so the agent can take the next message.
    busy = false;
    yield* (yield* LiveAgentTurns.LiveAgentTurns).stop("task:ava");
    yield* post("after", "And now?");
    yield* until(room, messages, replyTo("after"));

    // The agent stays reachable when its person starts over with /new.
    yield* session.emit("session_shutdown", { reason: "new" });
    const fresh = pi("two", "/two.jsonl");
    yield* fresh.emit("session_start", { reason: "new", previousSessionFile: "/one.jsonl" });
    yield* post("b", "Second");
    expect((yield* until(room, messages, replyTo("b"))).at(-1)?.text).toBe("Answer from two");

    // Disconnecting also ends work the agent has started.
    busy = true;
    yield* betweenRequests;
    yield* post("last", "Keep going");
    yield* workOn("last:ava", (turn) => turn.items.length === 3);
    yield* live.disconnect(caller, "ava");
    const message = { role: "assistant", timestamp: -1, content: [{ type: "text", text: "Near" }] };
    yield* fresh.emit("message_update", { message });
    yield* Effect.promise(() => fresh.aborted).pipe(Effect.timeout("10 seconds"));
    yield* Effect.promise(() => fresh.disconnected).pipe(Effect.timeout("10 seconds"));
    expect(yield* Effect.promise(() => NodeFSP.readdir(saved))).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(layerHttp)),
);

it.live("runs the OpenCode add-on inside an open session", () =>
  Effect.gen(function* () {
    const room = yield* setup;
    const { live, caller, add, post, messages, statuses } = room;
    const { base, folder, addon } = yield* loadAddon("opencode");
    const work = yield* Effect.promise(() => NodeFSP.realpath(folder));
    const events = new EventTarget();
    async function* subscribe() {
      for (;;) {
        const event = await new Promise((resolve) =>
          events.addEventListener("event", resolve, { once: true }),
        );
        yield (event as CustomEvent).detail;
      }
    }
    const log: unknown[] = [];
    let fail = false;
    let typing = false;
    let busy = false;
    let helping = false;
    const helped = Promise.withResolvers<void>();
    const replies: unknown[] = [];
    let interrupted = Promise.withResolvers<void>();
    type Command = { execute: (input: unknown) => Promise<void> };
    let command: Command | undefined;
    const ctx = {
      location: { directory: work },
      event: { subscribe },
      command: {
        transform: async (edit: (editor: { add: (value: Command) => void }) => void) =>
          edit({ add: (value) => (command = value) }),
      },
      session: {
        prompt: async ({ text }: { text: string }) => {
          const id = `msg_${log.length}`;
          log.push({ id, type: "user", text });
          if (busy) {
            const content = [
              { type: "text", text: "TASK: Fix it" },
              {
                type: "tool",
                name: "shell",
                state: {
                  status: "completed",
                  input: { command: "make" },
                  content: [{ type: "text", text: "built" }],
                },
              },
              { type: "reasoning", text: "A thought" },
            ];
            log.push({ id: `${id}a`, type: "assistant", content });
            return { id };
          }
          if (helping) {
            const state = {
              status: "completed",
              metadata: { sessionID: "ses_help", status: "running" },
            };
            const content = [
              { type: "tool", name: "subagent", state },
              { type: "text", text: "Started" },
            ];
            log.push({ id: `${id}a`, type: "assistant", finish: "stop", content });
            log.push({ id: `${id}i`, type: "idle", outcome: "succeeded" });
            return { id };
          }
          if (typing) log.push({ id: `${id}p`, type: "user", text: "my own work" });
          if (!fail)
            log.push({
              id: `${id}a`,
              type: "assistant",
              finish: "stop",
              content: [{ type: "text", text: "Done in OpenCode" }],
            });
          log.push({ id: `${id}i`, type: "idle", outcome: fail ? "failed" : "succeeded" });
          return { id };
        },
        wait: async ({ sessionID }: { sessionID: string }) => {
          if (sessionID === "ses_help") return helped.promise;
          if ((log.at(-1) as { type: string }).type !== "idle") await interrupted.promise;
        },
        interrupt: async () => {
          log.push({ id: `msg_${log.length}i`, type: "idle", outcome: "interrupted" });
          interrupted.resolve();
        },
        context: async () => log,
      },
      permission: {
        list: async ({ sessionID }: { sessionID: string }) =>
          helping && sessionID === "ses_help" && replies.length === 0
            ? [
                {
                  id: "per_1",
                  sessionID,
                  action: "external_directory",
                  resources: ["/tmp/*"],
                  save: ["/tmp/*"],
                },
              ]
            : [],
        reply: async (answer: unknown) => {
          replies.push(answer);
          const metadata = { source: "subagent", childID: "ses_help" };
          log.push({ id: "msg_back", type: "synthetic", metadata });
          const content = [{ type: "text", text: "With the help" }];
          log.push({ id: "msg_more", type: "assistant", finish: "stop", content });
          log.push({ id: "msg_done", type: "idle", outcome: "succeeded" });
          helped.resolve();
        },
      },
    };
    const cleanup = yield* Effect.promise(() => addon.setup(ctx) as Promise<() => void>);
    const run = (text: string) =>
      Effect.promise(() => command!.execute({ sessionID: "ses_1", prompt: { text } }));
    yield* run(`${base} ${yield* add("ava", "Ava")}`);
    yield* post("a", "First");
    expect((yield* until(room, messages, replyTo("a"))).at(-1)?.text).toBe("Done in OpenCode");

    // OpenCode can also load the add-on again while the answer is on its way.
    yield* Effect.gen(function* () {
      const held = yield* holdAnswer;
      yield* post("held", "And this?");
      yield* Effect.promise(() => held.answered).pipe(Effect.timeout("10 seconds"));
      const during = yield* Effect.promise(() => addon.setup(ctx) as Promise<() => void>);
      during();
      held.release();
      yield* until(room, messages, replyTo("held"));
    }).pipe(Effect.scoped);

    busy = true;
    const requests = yield* keepRequests;
    yield* post("task", "Fix the build");
    expect(yield* workOn("task:ava", (turn) => turn.items.length === 2)).toEqual([
      { kind: "text", status: "completed", text: "TASK: Fix it" },
      {
        kind: "tool",
        status: "completed",
        title: "shell",
        input: '{"command":"make"}',
        text: "built",
      },
    ]);
    expect(requests.bodies.join()).toContain("TASK: Fix it");
    expect(requests.bodies.join()).not.toContain("A thought");
    // OpenCode can load the add-on again for the very message that is being worked on.
    const loaded = yield* Effect.promise(() => addon.setup(ctx) as Promise<() => void>);
    loaded();
    busy = false;
    yield* (yield* LiveAgentTurns.LiveAgentTurns).stop("task:ava");
    yield* Effect.promise(() => interrupted.promise).pipe(Effect.timeout("10 seconds"));

    // A subagent works on after the agent's first answer, and what it asks still reaches LineCamp.
    helping = true;
    interrupted = Promise.withResolvers<void>();
    yield* post("help", "Get help");
    const turns = yield* LiveAgentTurns.LiveAgentTurns;
    const waiting = yield* turns.watch("help:ava").pipe(
      Stream.filter((turn) => turn.permissions.length === 1),
      Stream.runHead,
      Effect.flatMap(Effect.fromOption),
      Effect.timeout("10 seconds"),
    );
    expect(waiting.status).toBe("delivered");
    expect(waiting.permissions).toEqual([
      { key: "per_1", action: "external_directory", detail: "/tmp/*", always: "/tmp/*" },
    ]);
    yield* turns.decide("help:ava", "per_1", "once");
    yield* until(room, messages, replyTo("help"));
    expect((yield* messages).at(-1)?.text).toBe("With the help");
    expect(replies).toEqual([{ sessionID: "ses_help", requestID: "per_1", decision: "once" }]);
    helping = false;

    // What the session's own person typed into the same turn must not reach the room.
    typing = true;
    yield* post("c", "With private work");
    yield* until(room, statuses, (all) => all["c"]?.[0] === "failed");
    expect(replyTo("c")(yield* messages)).toBe(false);
    typing = false;

    // OpenCode unloads the add-on when the session was idle for an hour, and messages still arrive.
    cleanup();
    yield* post("idle", "Still there?");
    yield* until(room, messages, replyTo("idle"));

    // A copy that is loaded later takes the saved connection over.
    let again = yield* Effect.promise(() => addon.setup(ctx) as Promise<() => void>);
    // By the time this is answered, the server knows that the earlier copy no longer waits.
    yield* Effect.promise(async () => (await fetch(`${base}/api/live-agents/install.sh`)).text());
    fail = true;
    yield* post("b", "Second");
    yield* until(room, statuses, (all) => all["b"]?.[0] === "failed");

    // Disconnecting also ends work the agent has started.
    busy = true;
    interrupted = Promise.withResolvers<void>();
    yield* betweenRequests;
    yield* post("last", "Keep going");
    yield* workOn("last:ava", (turn) => turn.items.length === 2);
    yield* live.disconnect(caller, "ava");
    log.push({ id: "more", type: "assistant", content: [{ type: "text", text: "More" }] });
    yield* Effect.promise(() => interrupted.promise).pipe(Effect.timeout("10 seconds"));

    // The invite script leaves the invite for the add-on, which learns the session when it ends.
    const { code } = yield* live.invite(caller, { roomId: "room" });
    const saved = NodePath.join(folder, "linecamp", "live");
    const invited = NodePath.join(saved, "opencode-123");
    let asked = false;
    const taken = Promise.withResolvers<void>();
    const look = () => {
      if (asked && !NodeFS.existsSync(invited)) taken.resolve();
    };
    yield* Effect.acquireRelease(
      Effect.sync(() => NodeFS.watch(saved, look)),
      (watching) => Effect.sync(() => watching.close()),
    );
    yield* Effect.promise(async () => {
      await NodeFSP.mkdir(`${invited}.new`);
      for (const [name, value] of Object.entries({
        address: base,
        code,
        name: "B",
        directory: work,
      }))
        await NodeFSP.writeFile(NodePath.join(`${invited}.new`, name), value);
      await NodeFSP.rename(`${invited}.new`, invited);
      asked = true;
      look();
    });
    yield* Effect.promise(() => taken.promise).pipe(Effect.timeout("10 seconds"));
    // The invite updated the add-on, so OpenCode loads it again before the command ends.
    again();
    again = yield* Effect.promise(() => addon.setup(ctx) as Promise<() => void>);
    const shell = { command: `! curl -fsSL ${base}/api/live-agents/invite.sh | sh -s -- ${code}` };
    const ended = { type: "session.shell.ended", data: { sessionID: "ses_2", shell } };
    // OpenCode also reports what happens in other folders.
    const elsewhere = { ...ended, data: { sessionID: "ses_3", shell } };
    for (const detail of [
      { ...elsewhere, location: { directory: "/bank" } },
      { ...ended, location: { directory: work } },
    ]) {
      events.dispatchEvent(new CustomEvent("event", { detail }));
      yield* Effect.promise(() => new Promise(setImmediate));
    }
    const invitedAgent = (snapshot: Option.Option<LiveAgentsSnapshot>) =>
      Option.getOrThrow(snapshot).agents.find(({ name }) => name === "B");
    const joined = yield* until(
      room,
      live.subscribe(caller).pipe(Stream.runHead),
      (snapshot) => invitedAgent(snapshot)?.status === "online",
    );
    const connections = yield* Effect.promise(async () => {
      let text = "";
      for (const name of await NodeFSP.readdir(saved))
        if (name.endsWith(".json"))
          text += await NodeFSP.readFile(NodePath.join(saved, name), "utf8");
      return text;
    });
    expect(connections).toContain('"session":"ses_2"');
    expect(connections).not.toContain("ses_3");
    const forgotten = Promise.withResolvers<void>();
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        NodeFS.watch(saved, () => {
          if (NodeFS.readdirSync(saved).length === 0) forgotten.resolve();
        }),
      ),
      (watching) => Effect.sync(() => watching.close()),
    );
    yield* live.disconnect(caller, invitedAgent(joined)!.profileId);
    yield* Effect.promise(() => forgotten.promise).pipe(Effect.timeout("10 seconds"));
    yield* run("off");
    again();
  }).pipe(Effect.scoped, Effect.provide(layerHttp)),
);

it.live("installs the add-ons without replacing files it did not write", () =>
  Effect.gen(function* () {
    const { base, folder } = yield* loadAddon("pi");
    const run = NodeUtil.promisify(NodeChildProcess.execFile);
    yield* Effect.promise(async () => {
      const extensions = NodePath.join(folder, ".pi/agent/extensions");
      const plugins = NodePath.join(folder, ".config/opencode/plugins");
      await NodeFSP.mkdir(extensions, { recursive: true });
      await NodeFSP.mkdir(plugins, { recursive: true });
      const script = NodePath.join(folder, "install.sh");
      await NodeFSP.writeFile(
        script,
        await (await fetch(`${base}/api/live-agents/install.sh`)).text(),
      );
      const install = (tool: string) =>
        run("sh", [script, base, tool], { env: { HOME: folder, PATH: "/usr/bin:/bin" } });
      await expect(install("")).rejects.toThrow("Pick the agent's tool");
      expect((await install("pi")).stdout).toContain("/reload");
      expect(await NodeFSP.readFile(NodePath.join(extensions, "linecamp.js"), "utf8")).toContain(
        "export default function linecampLiveAgent",
      );
      // Only the chosen tool is touched, even when this computer has others.
      expect(await NodeFSP.readdir(plugins)).toEqual([]);
      const plugin = NodePath.join(plugins, "linecamp.js");
      await NodeFSP.writeFile(plugin, "// mine\n");
      await expect(install("opencode")).rejects.toThrow("was left alone");
      expect(await NodeFSP.readFile(plugin, "utf8")).toBe("// mine\n");
      const rejected = await fetch(`${base}/api/live-agents/poll`, { method: "POST", body: "{}" });
      expect(rejected.status).toBe(401);
      const large = await fetch(`${base}/api/live-agents/join`, {
        method: "POST",
        body: "x".repeat(1100 * 1024),
      });
      expect(large.status).toBe(400);
    });
  }).pipe(Effect.scoped, Effect.provide(layerHttp)),
);
