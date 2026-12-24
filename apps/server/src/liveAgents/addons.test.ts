// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch-in-effect, effecttsgo/global-timers, effecttsgo/process-env-in-effect -- Runs the downloaded add-ons and the install script the way an agent's computer does.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";

import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { expect, it } from "@effect/vitest";
import type { RoomMessage } from "@linecamp/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { HttpRouter, HttpServer } from "effect/http";

import * as LiveAgentsHttp from "./http.ts";
import { layerServices, setup } from "./LiveAgents.testkit.ts";

const layerHttp = HttpRouter.serve(LiveAgentsHttp.layer, {
  disableListenLog: true,
  disableLogger: true,
}).pipe(Layer.provideMerge(layerServices), Layer.provideMerge(NodeHttpServer.layerTest));

const address = HttpServer.HttpServer.pipe(
  Effect.map((server) => `http://127.0.0.1:${(server.address as { readonly port: number }).port}`),
);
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
/** Rechecks a room each time the server says a live agent or one of its messages moved on. */
const until = <A, E, R>(
  { live, caller }: Effect.Success<typeof setup>,
  effect: Effect.Effect<A, E, R>,
  done: (value: A) => boolean,
) =>
  live.subscribe(caller).pipe(
    Stream.mapEffect(() => effect),
    Stream.filter(done),
    Stream.runHead,
    Effect.flatMap(Effect.fromOption),
    Effect.timeout("10 seconds"),
  );
const replyTo = (id: string) => (messages: readonly RoomMessage[]) =>
  messages.some((message) => message.parentId === id && message.agentReply);

it.live("runs the Pi add-on inside an open session", () =>
  Effect.gen(function* () {
    const room = yield* setup;
    const { live, caller, add, post, messages } = room;
    const { base, folder, addon } = yield* loadAddon("pi");
    const pi = (sessionId: string, file: string) => {
      const handlers: Record<string, (event: unknown, ctx: unknown) => unknown> = {};
      const entries: { type: string; message: unknown }[] = [];
      const notices: string[] = [];
      const disconnected = Promise.withResolvers<void>();
      let command: (args: string, ctx: unknown) => Promise<void> = async () => {};
      const ctx = {
        mode: "tui",
        cwd: "/work",
        isIdle: () => true,
        hasPendingMessages: () => false,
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
      addon({
        on: (event: string, handler: (typeof handlers)[string]) => (handlers[event] = handler),
        registerCommand: (_name: string, options: { handler: typeof command }) =>
          (command = options.handler),
        getSessionName: () => "Fix the build",
        sendUserMessage: (text: string) => {
          const say = (role: string, content: unknown, stopReason?: string) =>
            entries.push({ type: "message", message: { role, content, stopReason } });
          say("user", text);
          say("assistant", [{ type: "text", text: "Looking" }], "toolUse");
          say("assistant", [{ type: "text", text: `Answer from ${sessionId}` }], "stop");
          setTimeout(() => handlers.agent_settled?.({}, ctx), 10);
        },
      });
      return {
        notices,
        disconnected: disconnected.promise,
        run: (args: string) => Effect.promise(() => command(args, ctx)),
        emit: (event: string, value: unknown) =>
          Effect.promise(async () => handlers[event]?.(value, ctx)),
      };
    };
    const session = pi("one", "/one.jsonl");
    yield* session.run("nonsense");
    yield* session.run(`${base} wrong`);
    const code = yield* add("ava", "Ava");
    yield* session.run(`${base}/ ${code}`);
    expect(session.notices[0]).toContain("Copy the /linecamp line");
    expect(session.notices[1]).toContain("already used or has expired");
    expect(session.notices[2]).toContain("Connected to LineCamp as Ava");
    const saved = NodePath.join(folder, "linecamp", "live");
    const [file] = yield* Effect.promise(() => NodeFSP.readdir(saved));
    expect(
      (yield* Effect.promise(() => NodeFSP.stat(NodePath.join(saved, file!)))).mode & 0o777,
    ).toBe(0o600);

    yield* post("a", "First");
    const history = yield* until(room, messages, replyTo("a"));
    expect(history.at(-1)?.text).toBe("Answer from one");

    // The agent stays reachable when its person starts over with /new.
    yield* session.emit("session_shutdown", { reason: "new" });
    const fresh = pi("two", "/two.jsonl");
    yield* fresh.emit("session_start", { reason: "new", previousSessionFile: "/one.jsonl" });
    yield* post("b", "Second");
    expect((yield* until(room, messages, replyTo("b"))).at(-1)?.text).toBe("Answer from two");

    yield* live.disconnect(caller, "ava");
    yield* Effect.promise(() => fresh.disconnected).pipe(Effect.timeout("10 seconds"));
    expect(yield* Effect.promise(() => NodeFSP.readdir(saved))).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(layerHttp)),
);

it.live("runs the OpenCode add-on inside an open session", () =>
  Effect.gen(function* () {
    const room = yield* setup;
    const { add, post, messages, statuses } = room;
    const { base, addon } = yield* loadAddon("opencode");
    const log: unknown[] = [];
    let fail = false;
    type Command = { execute: (input: unknown) => Promise<void> };
    let command: Command | undefined;
    const ctx = {
      location: { directory: "/work" },
      command: {
        transform: async (edit: (editor: { add: (value: Command) => void }) => void) =>
          edit({ add: (value) => (command = value) }),
      },
      session: {
        prompt: async ({ text }: { text: string }) => {
          const id = `msg_${log.length}`;
          log.push({ id, type: "user", text });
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
        wait: async () => {},
        context: async () => log,
      },
    };
    const cleanup = yield* Effect.promise(() => addon.setup(ctx) as Promise<() => void>);
    const run = (text: string) =>
      Effect.promise(() => command!.execute({ sessionID: "ses_1", prompt: { text } }));
    yield* run(`${base} ${yield* add("ava", "Ava")}`);
    yield* post("a", "First");
    expect((yield* until(room, messages, replyTo("a"))).at(-1)?.text).toBe("Done in OpenCode");

    // An OpenCode restart picks the saved connection up again.
    cleanup();
    const again = yield* Effect.promise(() => addon.setup(ctx) as Promise<() => void>);
    fail = true;
    yield* post("b", "Second");
    yield* until(room, statuses, (all) => all["b"]?.[0] === "failed");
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
      const install = () =>
        run("sh", [script, base], { env: { HOME: folder, PATH: "/usr/bin:/bin" } });
      const { stdout } = await install();
      expect(stdout).toContain("/reload");
      expect(await NodeFSP.readFile(NodePath.join(extensions, "linecamp.js"), "utf8")).toContain(
        "export default function linecampLiveAgent",
      );
      const plugin = NodePath.join(plugins, "linecamp.js");
      await NodeFSP.writeFile(plugin, "// mine\n");
      expect((await install()).stderr).toContain("was left alone");
      expect(await NodeFSP.readFile(plugin, "utf8")).toBe("// mine\n");
      const rejected = await fetch(`${base}/api/live-agents/poll`, { method: "POST", body: "{}" });
      expect(rejected.status).toBe(401);
      const large = await fetch(`${base}/api/live-agents/join`, {
        method: "POST",
        body: "x".repeat(600 * 1024),
      });
      expect(large.status).toBe(400);
    });
  }).pipe(Effect.scoped, Effect.provide(layerHttp)),
);
