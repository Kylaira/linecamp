// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch-in-effect -- Runs the downloaded shell add-ons the way Codex and Claude Code do.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { address, layerHttp, replyTo, setup, until } from "./LiveAgents.testkit.ts";

const prepare = (tool: "codex" | "claude") =>
  Effect.gen(function* () {
    const base = yield* address;
    const folder = yield* Effect.acquireRelease(
      Effect.promise(() => NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "lc-shell-addon-"))),
      (path) =>
        Effect.promise(() => NodeFSP.rm(path, { recursive: true, force: true, maxRetries: 5 })),
    );
    const script = NodePath.join(folder, "addon.sh");
    yield* Effect.promise(async () =>
      NodeFSP.writeFile(script, await (await fetch(`${base}/api/live-agents/${tool}.sh`)).text()),
    );
    return { base, folder, script, saved: NodePath.join(folder, ".config/linecamp/live") };
  });
/** Runs a command to its end, or until the test does. */
const start = (
  command: string,
  args: readonly string[],
  env: Record<string, string>,
  input: string | null,
) =>
  Effect.gen(function* () {
    const child = yield* Effect.acquireRelease(
      Effect.sync(() => NodeChildProcess.spawn(command, args, { env })),
      (running) => Effect.sync(() => running.kill()),
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    if (input !== null) child.stdin.end(input);
    const ended = new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) =>
      child.on("close", (code) => resolve({ code, stdout, stderr })),
    );
    return { child, ended: Effect.promise(() => ended).pipe(Effect.timeout("20 seconds")) };
  });

/** Stands in for `codex queue`: records the turn the way Codex does. */
const FAKE_CODEX = `#!/bin/sh
[ "$2" != --help ] || exit 0
file="$CODEX_HOME/sessions/rollout-$3.jsonl"
first=$(printf '%s' "$5" | head -n 1)
printf '{"payload":{"item":{"type":"UserMessage","text":"%s"}}}\\n' "$first" >>"$file"
case $5 in
  *private*) printf '{"payload":{"item":{"type":"UserMessage","text":"my own work"}}}\\n' >>"$file" ;;
esac
printf '{"type":"event_msg","payload":{"type":"task_complete","last_agent_message":"Done in \\\\"Codex\\\\""}}\\n' >>"$file"
`;

it.live("answers from an open Codex session", () =>
  Effect.gen(function* () {
    const room = yield* setup;
    const { live, caller, add, post, messages, statuses } = room;
    const { base, folder, script, saved } = yield* prepare("codex");
    const bin = NodePath.join(folder, "bin");
    const session = NodePath.join(folder, "codex");
    yield* Effect.promise(async () => {
      await NodeFSP.mkdir(bin);
      await NodeFSP.mkdir(NodePath.join(folder, ".codex/sessions"), { recursive: true });
      await NodeFSP.writeFile(NodePath.join(folder, ".codex/sessions/rollout-thread-1.jsonl"), "");
      await NodeFSP.writeFile(NodePath.join(bin, "codex"), FAKE_CODEX, { mode: 0o755 });
      // The add-on looks for a parent process with this name and stops when it ends.
      await NodeFSP.symlink("/bin/bash", session);
    });
    const env = {
      HOME: folder,
      PATH: `${bin}:/usr/bin:/bin`,
      CODEX_HOME: NodePath.join(folder, ".codex"),
      CODEX_THREAD_ID: "thread-1",
    };
    const outside = yield* start("sh", [script, base, "code"], { ...env, CODEX_THREAD_ID: "" }, "");
    expect((yield* outside.ended).stdout).toContain("into the Codex session");

    const code = yield* add("ava", "Ava");
    yield* start(session, ["-c", `sh "${script}" "${base}" "${code}"; read -r _`], env, null);
    yield* post("a", "First");
    expect((yield* until(room, messages, replyTo("a"))).at(-1)?.text).toBe('Done in "Codex"');
    // What the session's own person typed into the same turn must not reach the room.
    yield* post("b", "Second, with private work");
    yield* until(room, statuses, (all) => all["b"]?.[0] === "failed");
    expect((yield* messages).some((message) => message.parentId === "b")).toBe(false);

    const [connection] = yield* Effect.promise(() => NodeFSP.readdir(saved));
    const mode = (path: string) =>
      Effect.promise(async () => (await NodeFSP.stat(path)).mode & 0o777);
    expect(yield* mode(NodePath.join(saved, connection!))).toBe(0o700);
    expect(yield* mode(NodePath.join(saved, connection!, "token"))).toBe(0o600);
    yield* live.disconnect(caller, "ava");
  }).pipe(Effect.scoped, Effect.provide(layerHttp)),
);

it.live("answers from an open Claude Code session", () =>
  Effect.gen(function* () {
    const room = yield* setup;
    const { live, caller, add, post, messages, statuses } = room;
    const { base, folder, script, saved } = yield* prepare("claude");
    const transcript = NodePath.join(folder, "transcript.jsonl");
    const record = (entry: unknown) =>
      Effect.promise(() => NodeFSP.appendFile(transcript, `${JSON.stringify(entry)}\n`));
    const hook = (session: string, args: readonly string[], input: Record<string, unknown> = {}) =>
      start(
        "sh",
        [script, ...args],
        { HOME: folder, PATH: "/usr/bin:/bin", CLAUDE_CODE_SESSION_ID: session },
        JSON.stringify({ transcript_path: transcript, ...input }),
      );
    const run = (...args: Parameters<typeof hook>) =>
      hook(...args).pipe(Effect.flatMap((started) => started.ended));

    const wrong = yield* run("one", ["connect"], { command_args: `${base} wrong` });
    expect(JSON.parse(wrong.stdout)).toMatchObject({
      decision: "block",
      reason: expect.stringContaining("already used or has expired"),
    });
    const code = yield* add("ava", "Ava");
    // Claude Code can start the same background hook twice.
    const listeners = yield* Effect.all([
      hook("one", ["listen", "fresh"]),
      hook("one", ["listen", "fresh"]),
    ]);
    const joined = yield* run("one", ["connect"], { command_args: `${base} ${code}` });
    expect(JSON.parse(joined.stdout).reason).toContain("Connected to LineCamp as Ava");

    yield* post("a", "First");
    yield* post("b", "Second");
    const woken = yield* Effect.raceAll(
      listeners.map((listener) =>
        listener.ended.pipe(
          Effect.filterOrElse(
            (end) => end.code === 2,
            () => Effect.never,
          ),
        ),
      ),
    );
    expect(woken.stderr).toContain("First");
    yield* until(room, statuses, (all) => all["a"]?.[0] === "delivered");
    expect((yield* statuses)["b"]?.[0]).toBe("queued");
    const submit = (prompt: string) =>
      Effect.all([record({ type: "user", text: prompt }), run("one", ["submit"], { prompt })]);
    yield* submit(woken.stderr);
    yield* run("one", ["answered"], { last_assistant_message: 'Done in "Claude"' });
    expect((yield* until(room, messages, replyTo("a"))).at(-1)?.text).toBe('Done in "Claude"');

    // What the session's own person typed into the same turn must not reach the room.
    const second = yield* run("one", ["listen"]);
    expect(second.stderr).toContain("Second");
    yield* submit(second.stderr);
    yield* record({ attachment: { type: "queued_command", commandMode: "prompt" } });
    yield* run("one", ["answered"], { last_assistant_message: "About my own work" });
    yield* until(room, statuses, (all) => all["b"]?.[0] === "failed");
    expect((yield* messages).some((message) => message.parentId === "b")).toBe(false);

    // A message waits while the session does its person's own work.
    const listening = yield* hook("one", ["listen"]);
    yield* run("one", ["submit"], { prompt: "my own work" });
    yield* post("c", "Third");
    yield* run("one", ["answered"], { last_assistant_message: "Also private" });
    expect((yield* listening.ended).stderr).toContain("Third");
    expect((yield* messages).some((message) => message.text === "Also private")).toBe(false);

    // /clear starts a new session in the same window, and the agent moves along.
    yield* run("one", ["end"], { reason: "clear" });
    yield* run("two", ["start"]);
    expect(yield* Effect.promise(() => NodeFSP.readdir(saved))).toEqual(["claude-two"]);
    const ended = yield* hook("two", ["listen"]);
    yield* live.disconnect(caller, "ava");
    expect((yield* ended.ended).code).toBe(0);
    expect(yield* Effect.promise(() => NodeFSP.readdir(saved))).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(layerHttp)),
);
