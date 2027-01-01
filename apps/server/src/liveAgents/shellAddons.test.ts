// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch-in-effect -- Runs the downloaded shell add-ons the way Codex and Claude Code do.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import { address, layerHttp, replyTo, setup, until, workOn } from "./LiveAgents.testkit.ts";
import * as LiveAgentTurns from "./LiveAgentTurns.ts";
import { permissionInCodex } from "./permissionHook.ts";

const CURL = `#!/bin/sh
for option in "$@"; do
  case $option in log@* | event@*) cat "\${option#*@}" >>"$HOME/sent" ;; esac
done
exec /usr/bin/curl "$@"
`;

const prepare = (tool: "antigravity" | "codex" | "claude" | "invite") =>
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
    // Stands in front of curl, and keeps what the add-on sends from the session's own file.
    const bin = NodePath.join(folder, "bin");
    const sent = NodePath.join(folder, "sent");
    yield* Effect.promise(async () => {
      await NodeFSP.mkdir(bin);
      await NodeFSP.writeFile(NodePath.join(bin, "curl"), CURL, { mode: 0o755 });
    });
    return {
      base,
      folder,
      bin,
      script,
      saved: NodePath.join(folder, ".config/linecamp/live"),
      leftTheSession: Effect.sync(() => NodeFS.readFileSync(sent, "utf8")),
    };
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
    // A script may finish without reading its input.
    child.stdin.on("error", () => {});
    if (input !== null) child.stdin.end(input);
    const ended = new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) =>
      child.on("close", (code) => resolve({ code, stdout, stderr })),
    );
    return { child, ended: Effect.promise(() => ended).pipe(Effect.timeout("20 seconds")) };
  });

/**
 * Stands in for Codex: records turns the way it does, works on "fix" until it is told to stop, and
 * then holds the next message until it is told to start it.
 */
const FAKE_CODEX = `#!/bin/sh
[ "$2" != --help ] || exit 0
item() { printf '{"type":"event_msg","payload":{"type":"item_completed","turn_id":"turn-1","item":%s}}\\n' "$1" >>"$file"; }
held="$CODEX_HOME/held"
if [ "$1" = app-server ]; then
  tr -d '\\000' >>"$CODEX_HOME/sent"
  if [ -f "$held" ]; then
    set -- queue --thread thread-1 --message "$(cat "$held")"
    rm "$held"
  else
  file="$CODEX_HOME/sessions/rollout-thread-1.jsonl"
  item '{"type":"AgentMessage","id":"m2","content":[{"type":"Text","text":"Wrapping up."}]}'
  printf '{"type":"event_msg","payload":{"type":"turn_aborted"}}\\n' >>"$file"
  exit
  fi
elif [ -f "$CODEX_HOME/sent" ]; then
  printf %s "$5" >"$held"
  echo "Queued message 0a-1 for thread thread-1."
  exit
fi
file="$CODEX_HOME/sessions/rollout-$3.jsonl"
first=$(printf '%s' "$5" | head -n 1)
printf '{"type":"response_item","payload":{"type":"message","role":"user","content":"%s"}}\\n' "$first" >>"$file"
printf '{"payload":{"item":{"type":"UserMessage","text":"%s"}}}\\n' "$first" >>"$file"
case $5 in
  # Later messages quote the earlier ones.
  *Fourth*) ;;
  *"fix it"*)
    item '{"type":"AgentMessage","id":"m1","content":[{"type":"Text","text":"TASK: Fix it\\n\\nLooking."}]}'
    item '{"type":"CommandExecution","id":"c1","command":["/bin/zsh","-lc","ls"],"status":"failed","aggregated_output":"no \\"files\\""}'
    item '{"type":"FileChange","id":"f1","status":"completed","changes":{"/a b.txt":{"type":"update","unified_diff":"-1\\n+2"}}}'
    printf '{"type":"event_msg","payload":{"type":"item_comp' >>"$file"
    (sleep 3; printf 'leted","item":{"type":"Reasoning","id":"r1","summary_text":["A thought"]}}}\\n' >>"$file"
      item '{"type":"AgentMessage","id":"m3","content":[{"type":"Text","text":"Found it."}]}') >/dev/null 2>&1 &
    exit ;;
  *private*) printf '{"payload":{"item":{"type":"UserMessage","text":"my own work"}}}\\n' >>"$file" ;;
esac
printf '{"type":"event_msg","payload":{"type":"task_complete","last_agent_message":"Done in \\\\"Codex\\\\""}}\\n' >>"$file"
`;

/** A room, and a Codex session that the add-on can be pasted into. */
const openCodex = Effect.gen(function* () {
  const room = yield* setup;
  const { base, folder, bin, script, saved, leftTheSession } = yield* prepare("codex");
  const session = NodePath.join(folder, "codex");
  yield* Effect.promise(async () => {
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
  const connect = Effect.gen(function* () {
    const code = yield* room.add("ava", "Ava");
    yield* start(session, ["-c", `sh "${script}" "${base}" "${code}"; read -r _`], env, null);
  });
  return { room, base, folder, script, saved, leftTheSession, env, connect };
});

it.live("answers from an open Codex session", () =>
  Effect.gen(function* () {
    const { room, base, folder, script, saved, leftTheSession, env, connect } = yield* openCodex;
    const { live, caller, post, messages, statuses, taskThread } = room;
    const outside = yield* start("sh", [script, base, "code"], { ...env, CODEX_THREAD_ID: "" }, "");
    expect((yield* outside.ended).stdout).toContain("into the Codex session");

    yield* connect;
    yield* post("a", "First");
    expect((yield* until(room, messages, replyTo("a"))).at(-1)?.text).toBe('Done in "Codex"');
    // What the session's own person typed into the same turn must not reach the room.
    yield* post("b", "Second, with private work");
    yield* until(room, statuses, (all) => all["b"]?.[0] === "failed");
    expect((yield* messages).some((message) => message.parentId === "b")).toBe(false);

    yield* post("c", "Please fix it");
    const steps = [
      { kind: "text", status: "completed", text: "TASK: Fix it\n\nLooking." },
      {
        kind: "tool",
        status: "failed",
        title: "shell",
        input: '{"command":"ls"}',
        text: 'no "files"',
      },
      {
        kind: "tool",
        status: "completed",
        title: "edit",
        input: '{"path":"/a b.txt","diff":"-1\\n+2"}',
        text: "",
      },
      { kind: "text", status: "completed", text: "Found it." },
    ];
    expect(yield* workOn("c:ava", (turn) => turn.items.length === 4)).toEqual(steps);
    expect(yield* leftTheSession).not.toContain("A thought");
    expect(yield* taskThread("c")).not.toBeNull();
    yield* (yield* LiveAgentTurns.LiveAgentTurns).stop("c:ava");
    // It takes the next message only once the stopped turn has ended, and Codex then holds it.
    yield* post("d", "Fourth");
    yield* until(room, messages, replyTo("d"));
    const sent = NodePath.join(folder, ".codex/sent");
    const requests = yield* Effect.promise(() => NodeFSP.readFile(sent, "utf8"));
    for (const request of [
      '{"id":2,"method":"turn/interrupt","params":{"threadId":"thread-1","turnId":"turn-1"}}',
      '{"id":2,"method":"thread/queue/start","params":{"threadId":"thread-1","queuedSubmissionId":"0a-1"}}',
    ])
      expect(requests).toContain(request);

    const [connection] = yield* Effect.promise(() => NodeFSP.readdir(saved));
    const mode = (path: string) =>
      Effect.promise(async () => (await NodeFSP.stat(path)).mode & 0o777);
    expect(yield* mode(NodePath.join(saved, connection!))).toBe(0o700);
    expect(yield* mode(NodePath.join(saved, connection!, "token"))).toBe(0o600);
    const roomFile = NodePath.join(saved, connection!, "room");
    expect(yield* mode(roomFile)).toBe(0o600);
    const read = yield* start("curl", ["-K", roomFile, "-d", "search=fix it"], env, null);
    expect((yield* read.ended).stdout).toMatch(/^Room: Operations\n[^]*> Please fix it/);
    yield* live.disconnect(caller, "ava");
  }).pipe(Effect.scoped, Effect.provide(layerHttp)),
);

it.live("ends a Codex session's work when it is disconnected", () =>
  Effect.gen(function* () {
    const { room, env, connect } = yield* openCodex;
    yield* connect;
    yield* room.post("a", "Please fix it");
    yield* workOn("a:ava", (turn) => turn.items.length === 4);
    const sent = NodePath.join(env.CODEX_HOME, "sent");
    const interrupted = Promise.withResolvers<void>();
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        NodeFS.watch(env.CODEX_HOME, () => {
          if (
            NodeFS.existsSync(sent) &&
            NodeFS.readFileSync(sent, "utf8").includes("turn/interrupt")
          )
            interrupted.resolve();
        }),
      ),
      (watching) => Effect.sync(() => watching.close()),
    );
    yield* room.live.disconnect(room.caller, "ava");
    yield* Effect.promise(() => interrupted.promise).pipe(Effect.timeout("15 seconds"));
  }).pipe(Effect.scoped, Effect.provide(layerHttp)),
);

/**
 * Stands in for Antigravity's sender: records the message and the turn it starts the way Antigravity
 * does. It leaves the command for the first message running, and works on "fix" until the agent is told
 * to stop. Then the session's own person starts a turn.
 */
const FAKE_SENDER = `#!/bin/sh
[ "$1 $2 $3" = "agentapi send-message conversation-1" ] || exit 1
line() { printf '{"step_index":%s,"source":"%s","type":"%s","status":"DONE",%s}\\n' "$@" >>"$ANTIGRAVITY_LOG"; }
before=$(tail -n 1 "$ANTIGRAVITY_LOG")
line 1 SYSTEM SYSTEM_MESSAGE "\\"content\\":\\"$(printf '%s' "$4" | head -n 1)\\""
case $4 in
  *"pressed Stop"*)
    line 5 MODEL PLANNER_RESPONSE '"content":"Stopped."'
    line 6 USER_EXPLICIT USER_INPUT '"content":"my own work"'
    ;;
  *Fourth*)
    case $before in
      *USER_INPUT*) line 8 MODEL PLANNER_RESPONSE '"content":"Too early"' ;;
      *) line 8 MODEL PLANNER_RESPONSE '"content":"Fourth done"' ;;
    esac
    ;;
  *"fix it"*)
    line 2 MODEL PLANNER_RESPONSE '"thinking":"A \\"thought\\"","content":"TASK: Fix it\\n\\nLooking.","tool_calls":[{"name":"run_command","args":{"CommandLine":"\\"ls\\"","toolSummary":"\\"List\\""}},{"name":"read_file","args":{"Path":"\\"/a b.txt\\""}}]'
    line 3 MODEL GENERIC '"exit_code":1,"content":"Created At: now\\nCompleted At: now\\nno \\"files\\""'
    ;;
  *private*)
    line 2 USER_EXPLICIT USER_INPUT '"content":"my own work"'
    line 3 MODEL PLANNER_RESPONSE '"content":"About my own work"'
    ;;
  *)
    line 2 MODEL PLANNER_RESPONSE '"tool_calls":[{"name":"run_command","args":{"CommandLine":"make"}}]'
    printf '{"step_index":3,"source":"MODEL","type":"GENERIC","status":"RUNNING","content":"task id: x/task-3"}\\n' >>"$ANTIGRAVITY_LOG"
    line 4 MODEL PLANNER_RESPONSE '"content":"I will reply once it finishes."'
    (
      sleep 5
      line 5 SYSTEM SYSTEM_MESSAGE '"content":"Task id \\"x/task-3\\" finished with result:"'
      sleep 3
      line 6 MODEL PLANNER_RESPONSE '"thinking":"A thought","content":"Done in \\"Antigravity\\""'
    ) >/dev/null 2>&1 &
    ;;
esac
`;

it.live("answers from an open Antigravity session", () =>
  Effect.gen(function* () {
    const room = yield* setup;
    const { live, caller, add, post, messages, statuses } = room;
    const { base, folder, bin, script, saved, leftTheSession } = yield* prepare("antigravity");
    const logs = NodePath.join(folder, "data/brain/conversation-1/.system_generated/logs");
    const log = NodePath.join(logs, "transcript_full.jsonl");
    const sender = NodePath.join(folder, "sender");
    const session = NodePath.join(folder, "agy");
    const endOwnTurn = Effect.promise(() =>
      NodeFSP.appendFile(
        log,
        '{"step_index":0,"source":"MODEL","type":"PLANNER_RESPONSE","status":"DONE","content":"own"}\n',
      ),
    );
    yield* Effect.promise(async () => {
      await NodeFSP.mkdir(logs, { recursive: true });
      await NodeFSP.writeFile(sender, FAKE_SENDER, { mode: 0o755 });
      // The add-on looks for a parent process with this name and stops when it ends.
      await NodeFSP.symlink("/bin/bash", session);
    });
    yield* endOwnTurn;
    const env = {
      HOME: folder,
      PATH: `${bin}:/usr/bin:/bin`,
      ANTIGRAVITY_LOG: log,
      ANTIGRAVITY_APP_DATA_DIR: NodePath.join(folder, "data"),
      ANTIGRAVITY_AGENTAPI_EXE: sender,
      ANTIGRAVITY_CONVERSATION_ID: "conversation-1",
    };
    const outside = yield* start(
      "sh",
      [script, base, "code"],
      { ...env, ANTIGRAVITY_CONVERSATION_ID: "" },
      "",
    );
    expect((yield* outside.ended).stdout).toContain("as a message in its open Antigravity");
    const code = yield* add("ava", "Ava");
    const { code: invite } = yield* live.invite(caller, { roomId: "room" });
    const line = (use: string) => `sh "${script}" "${base}" "${use}"; read -r _`;
    const opened = yield* start(session, ["-c", `${line(code)}; ${line(invite)}`], env, null);

    yield* post("a", "First");
    expect((yield* until(room, messages, replyTo("a"))).at(-1)?.text).toBe('Done in "Antigravity"');
    // What the session's own person typed into the same turn must not reach the room.
    yield* post("b", "Second, with private work");
    yield* until(room, statuses, (all) => all["b"]?.[0] === "failed");
    expect((yield* messages).some((message) => message.parentId === "b")).toBe(false);

    yield* post("c", "Please fix it");
    expect(yield* workOn("c:ava", (turn) => turn.items[1]?.status === "failed")).toEqual([
      { kind: "text", status: "completed", text: "TASK: Fix it\n\nLooking." },
      {
        kind: "tool",
        status: "failed",
        title: "shell",
        input: '{"command":"ls"}',
        text: 'no "files"',
      },
      {
        kind: "tool",
        status: "running",
        title: "read_file",
        input: '{"Path":"/a b.txt"}',
        text: "",
      },
    ]);
    yield* (yield* LiveAgentTurns.LiveAgentTurns).stop("c:ava");
    // The next message waits while the session does its person's own work.
    yield* post("d", "Fourth");
    yield* until(room, statuses, (all) => all["d"]?.[0] === "delivered");
    yield* endOwnTurn;
    expect((yield* until(room, messages, replyTo("d"))).at(-1)?.text).toBe("Fourth done");
    const left = yield* leftTheSession;
    expect(left).toContain("Fourth done");
    expect(left).not.toContain("thought");

    // A new invite in the same session replaces a listener that runs an older add-on, or one that
    // ends with the Antigravity that it was started in.
    const own = NodePath.join(saved, "antigravity-conversation-1");
    const listener = () => NodeFS.readlinkSync(NodePath.join(own, "listener"));
    const answered = (pasted: typeof opened) =>
      Effect.callback<void>((resume) => {
        pasted.child.stdout.once("data", () => resume(Effect.void));
      });
    const first = listener();
    opened.child.stdin.write("\n");
    yield* answered(opened);
    yield* post("e", "Fourth, again");
    yield* until(room, messages, replyTo("e"));
    expect(listener()).toBe(first);
    const reopened = yield* start(session, ["-c", `${line(invite)}; ${line(invite)}`], env, null);
    yield* answered(reopened);
    yield* post("f", "Fourth, once more");
    yield* until(room, messages, replyTo("f"));
    const second = listener();
    expect(second).not.toBe(first);
    yield* Effect.promise(() => NodeFSP.appendFile(NodePath.join(own, "addon.sh"), "# older\n"));
    reopened.child.stdin.write("\n");
    yield* answered(reopened);
    yield* post("g", "Fourth, one last time");
    yield* until(room, messages, replyTo("g"));
    expect(listener()).not.toBe(second);

    yield* live.disconnect(caller, "ava");
    const [connection] = yield* Effect.promise(() => NodeFSP.readdir(saved));
    expect(connection).toBe("antigravity-conversation-1");
  }).pipe(Effect.scoped, Effect.provide(layerHttp)),
);

/**
 * Stands in for a Claude Code session that is killed once its listener runs, and once that has
 * written the file given as "request", if any.
 */
const KILLED_SESSION = `
const [script, session, request] = process.argv.slice(1);
const fs = require("node:fs");
const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "");
fs.rmSync(session, { force: true });
if (request) fs.rmSync(request, { force: true });
require("node:child_process").spawn("sh", ["-c", 'sh "$0" listen; :', script], { stdio: "inherit" });
// The listener writes down which session it follows once it runs.
setInterval(() => {
  if (read(session).split(" ")[0] === String(process.pid) && (!request || read(request) !== ""))
    process.kill(process.pid, "SIGKILL");
}, 50);
`;

it.live("answers from an open Claude Code session", () =>
  Effect.gen(function* () {
    const room = yield* setup;
    const { live, caller, add, post, messages, statuses } = room;
    const { base, folder, bin, script, saved, leftTheSession } = yield* prepare("claude");
    const transcript = NodePath.join(folder, "transcript.jsonl");
    const record = (entry: unknown) =>
      Effect.promise(() => NodeFSP.appendFile(transcript, `${JSON.stringify(entry)}\n`));
    const hook = (session: string, args: readonly string[], input: Record<string, unknown> = {}) =>
      start(
        "sh",
        [script, ...args],
        { HOME: folder, PATH: `${bin}:/usr/bin:/bin`, CLAUDE_CODE_SESSION_ID: session },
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
    const submit = (prompt: string, session = "one") =>
      Effect.all([record({ type: "user", text: prompt }), run(session, ["submit"], { prompt })]);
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
    const third = yield* listening.ended;
    expect(third.stderr).toContain("Third");
    expect((yield* messages).some((message) => message.text === "Also private")).toBe(false);

    const says = (...content: ReadonlyArray<unknown>) =>
      record({ type: "assistant", uuid: "said", message: { content } });
    yield* submit(third.stderr);
    const working = yield* hook("one", ["listen"]);
    yield* says(
      { type: "thinking", thinking: 'A "thought"\\', signature: "Sealed==" },
      { type: "redacted_thinking", data: "Sealed==" },
      { type: "text", text: "TASK: Tidy up\n\nLooking." },
      { type: "tool_use", id: "tool-1", name: "Bash", input: { command: "ls" } },
    );
    const said = { kind: "text", status: "completed", text: "TASK: Tidy up\n\nLooking." };
    const used = { kind: "tool", title: "Bash", input: '{"command":"ls"}' };
    expect(yield* workOn("c:ava", (turn) => turn.items.length === 2)).toEqual([
      said,
      { ...used, status: "running", text: "" },
    ]);
    yield* record({
      type: "user",
      uuid: "result",
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: "tool-1",
            content: [{ type: "text", text: "a.txt" }],
          },
        ],
      },
    });
    expect(
      yield* workOn("c:ava", (turn) => turn.items.every((item) => item.status === "completed")),
    ).toEqual([said, { ...used, status: "completed", text: "a.txt" }]);
    expect(yield* leftTheSession).not.toMatch(/thought|Sealed/);
    // A person in LineCamp can answer what Claude Code asks.
    const turns = yield* LiveAgentTurns.LiveAgentTurns;
    const permit = yield* hook("one", ["permit"], {
      tool_name: "Bash",
      tool_input: { command: "git push", description: "Publish" },
    });
    const { permissions } = yield* turns.watch("c:ava").pipe(
      Stream.filter((turn) => turn.permissions.length === 1),
      Stream.runHead,
      Effect.flatMap(Effect.fromOption),
      Effect.timeout("10 seconds"),
    );
    expect(permissions[0]).toMatchObject({ action: "Bash", detail: "git push", reason: "Publish" });
    yield* turns.decide("c:ava", permissions[0]!.key, "once");
    expect(JSON.parse((yield* permit.ended).stdout).hookSpecificOutput).toEqual({
      hookEventName: "PermissionRequest",
      decision: { behavior: "allow" },
    });
    // Claude Code can only be stopped around a tool.
    expect((yield* run("one", ["step"])).stdout).toBe("");
    yield* (yield* LiveAgentTurns.LiveAgentTurns).stop("c:ava");
    const halted = yield* run("one", ["step"]).pipe(
      Effect.repeat({ until: (end) => end.stdout !== "" }),
      Effect.timeout("10 seconds"),
    );
    expect(JSON.parse(halted.stdout)).toMatchObject({ continue: false });

    // Once its person has written, the rest of the turn stays in the session.
    yield* post("d", "Fourth");
    const fourth = yield* working.ended;
    yield* submit(fourth.stderr);
    yield* says({ type: "text", text: "TASK: Fourth" });
    yield* record({ attachment: { type: "queued_command", commandMode: "prompt" } });
    yield* says({ type: "text", text: "My own secret" });
    yield* run("one", ["answered"], { last_assistant_message: "My own secret" });
    expect(yield* workOn("d:ava", (turn) => turn.ended)).toEqual([
      { kind: "text", status: "completed", text: "TASK: Fourth" },
    ]);

    // Claude Code runs the hook inside a shell, and that shell stays when the session is killed.
    // A listener that stayed with it would take the next message, and nobody would answer it.
    const requestFile = NodePath.join(saved, "claude-one/request");
    const killedSession = (...files: ReadonlyArray<string>) =>
      start(
        process.execPath,
        ["-e", KILLED_SESSION, script, NodePath.join(saved, "claude-one/session"), ...files],
        { HOME: folder, PATH: "/usr/bin:/bin", CLAUDE_CODE_SESSION_ID: "one" },
        null,
      );
    yield* run("one", ["submit"], { prompt: "my own work" });
    // The listener holds the session's output open, so this ends only when the listener has.
    yield* (yield* killedSession()).ended;
    yield* run("one", ["answered"], { last_assistant_message: "Private again" });
    // An idle listener notices only when its request ends, and the session can be open again by then.
    const idle = yield* killedSession(requestFile);
    yield* Effect.promise(
      () =>
        new Promise<void>((resolve) =>
          idle.child.exitCode !== null || idle.child.signalCode !== null
            ? resolve()
            : idle.child.once("exit", () => resolve()),
        ),
    );
    const leftBehind = NodeFS.readFileSync(requestFile, "utf8");
    const asking = Promise.withResolvers<void>();
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        NodeFS.watch(NodePath.join(saved, "claude-one"), () => {
          if (!NodeFS.existsSync(requestFile)) return;
          const request = NodeFS.readFileSync(requestFile, "utf8");
          if (request !== "" && request !== leftBehind) asking.resolve();
        }),
      ),
      (watching) => Effect.sync(() => watching.close()),
    );
    // By then, another program can have the number of the session that was killed.
    yield* Effect.promise(() =>
      NodeFSP.writeFile(
        NodePath.join(saved, "claude-one/session"),
        `${process.pid} Thu Jan  1 00:00:00 2026\n`,
      ),
    );
    const reopened = yield* hook("one", ["listen"]);
    // The session that came back ends the listener that was left behind.
    yield* idle.ended;
    // Until LineCamp sees that the old request is gone, it could still hand it the message.
    yield* Effect.promise(() => asking.promise).pipe(Effect.timeout("15 seconds"));
    yield* post("e", "Fifth");
    const fifth = yield* reopened.ended;
    expect(fifth.stderr).toContain("Fifth");
    yield* submit(fifth.stderr);
    yield* run("one", ["answered"], { last_assistant_message: "Fifth done" });

    // /clear starts a new session in the same window, and the agent moves along.
    yield* run("one", ["end"], { reason: "clear" });
    yield* run("two", ["start"]);
    expect(yield* Effect.promise(() => NodeFSP.readdir(saved))).toEqual(["claude-two"]);
    // Disconnecting also ends work the agent has started.
    yield* post("f", "Sixth");
    yield* submit((yield* run("two", ["listen"])).stderr, "two");
    const ended = yield* hook("two", ["listen"]);
    yield* says({ type: "tool_use", id: "tool-2", name: "Bash", input: { command: "make" } });
    yield* workOn("f:ava", (turn) => turn.items.length === 1);
    yield* live.disconnect(caller, "ava");
    const cut = yield* run("two", ["step"]).pipe(
      Effect.repeat({ until: (end) => end.stdout !== "" }),
      Effect.timeout("10 seconds"),
    );
    expect(JSON.parse(cut.stdout)).toMatchObject({ continue: false });
    expect((yield* ended.ended).code).toBe(0);
    expect(yield* Effect.promise(() => NodeFSP.readdir(saved))).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(layerHttp)),
);

it.live("connects the session that an invite is pasted in", () =>
  Effect.gen(function* () {
    const { live, caller } = yield* setup;
    const { base, folder, bin, script, saved } = yield* prepare("invite");
    const { code } = yield* live.invite(caller, { roomId: "room" });
    const work = NodePath.join(folder, "shop");
    yield* Effect.promise(async () => {
      await NodeFSP.mkdir(work);
      // Which tool runs the script, instead of whatever runs this test.
      await NodeFSP.writeFile(NodePath.join(bin, "ps"), '#!/bin/sh\necho "$ABOVE"\n', {
        mode: 0o755,
      });
      await NodeFSP.writeFile(NodePath.join(bin, "sleep"), "#!/bin/sh\n", { mode: 0o755 });
      await NodeFSP.writeFile(NodePath.join(bin, "claude"), "#!/bin/sh\n", { mode: 0o755 });
    });
    const paste = (env: Record<string, string>, use = code, name = "") =>
      start(
        "sh",
        ["-c", `cd "${work}" && sh "${script}" "${base}" "${use}" "${name}"`],
        { HOME: folder, PATH: `${bin}:/usr/bin:/bin`, ABOVE: "", ...env },
        "",
      ).pipe(Effect.flatMap((started) => started.ended));
    const claude = { ABOVE: "claude", CLAUDE_CODE_SESSION_ID: "one" };
    const here = (name: string) => `This session is now in the LineCamp room as ${name}.`;

    expect(yield* paste({})).toMatchObject({
      code: 1,
      stdout: expect.stringContaining("Run this inside your agent"),
    });
    expect(yield* paste(claude, "wrong")).toMatchObject({
      code: 1,
      stdout: expect.stringContaining("already used or has expired"),
    });
    expect((yield* paste(claude)).stdout).toContain(here("Shop"));
    expect((yield* paste(claude)).stdout).toContain(here("Shop"));
    const pi = yield* paste({ ABOVE: "pi" });
    expect(pi.stdout).toContain(here("Shop 2"));
    expect(pi.stdout).toContain("type /reload here");
    const opencode = { ABOVE: "opencode" };
    expect((yield* paste(opencode, "wrong")).stdout).toContain("already used or has expired");
    expect((yield* paste(opencode)).stdout).toContain("then paste the invite once more");

    // Its agent has to run the invite, so the person gets a message to send.
    const antigravity = yield* paste({ ABOVE: "agy" });
    expect(antigravity.code).toBe(1);
    expect(antigravity.stdout).toContain(
      `curl -fsSL '${base}/api/live-agents/invite.sh' | sh -s -- '${base}' '${code}'\n`,
    );
    expect((yield* paste({ ABOVE: "agy" }, code, "Sam's agent")).stdout).toContain(
      ` '${code}' 'Sam'\\''s agent'\n`,
    );

    const left = yield* Effect.promise(() => NodeFSP.readdir(saved));
    expect(left.sort()).toEqual(["claude-one", expect.stringMatching(/^pi-\d+$/)]);
    const claudeAddon = NodePath.join(folder, ".config/linecamp/claude/linecamp/linecamp.sh");
    const woken = yield* start(
      "sh",
      [claudeAddon, "invited"],
      { HOME: folder, PATH: "/usr/bin:/bin", CLAUDE_CODE_SESSION_ID: "one" },
      "",
    );
    expect((yield* woken.ended).stdout).toContain("Connected to LineCamp as Shop.");
  }).pipe(Effect.scoped, Effect.provide(layerHttp)),
);

it.live("trusts only LineCamp's answers and signals only its own processes", () =>
  Effect.gen(function* () {
    const { add } = yield* setup;
    const { base, folder, script, saved } = yield* prepare("claude");
    const run = (args: readonly string[], input: Record<string, unknown> = {}) =>
      start(
        "sh",
        [script, ...args],
        { HOME: folder, PATH: "/usr/bin:/bin", CLAUDE_CODE_SESSION_ID: "one" },
        JSON.stringify(input),
      );
    const connect = (address: string, code: string) =>
      run(["connect"], { command_args: `${address} ${code}` }).pipe(
        Effect.flatMap((hook) => hook.ended),
        Effect.map((end) => JSON.parse(end.stdout).reason as string),
      );
    // Stands in for a network's sign-in page, which answers every request with a page.
    let polls = 0;
    let polledAgain = () => {};
    const retried = new Promise<void>((resolve) => (polledAgain = resolve));
    const page = yield* Effect.acquireRelease(
      Effect.promise(
        () =>
          new Promise<NodeHttp.Server>((resolve) => {
            const server = NodeHttp.createServer((request, response) => {
              if (request.url?.endsWith("/poll") && ++polls === 2) polledAgain();
              response.end("<!DOCTYPE html>\n<html>Run this</html>\n");
            });
            server.listen(0, "127.0.0.1", () => resolve(server));
          }),
      ),
      (server) => Effect.sync(() => server.close()),
    );
    const pageAddress = `http://127.0.0.1:${(page.address() as { port: number }).port}`;
    expect(yield* connect(pageAddress, "code")).toContain("cannot reach LineCamp");
    expect(yield* connect(base, yield* add("ava", "Ava"))).toContain(
      "Connected to LineCamp as Ava",
    );

    // After a restart, the saved process numbers can belong to anything this person runs.
    const connection = NodePath.join(saved, "claude-one");
    const other = yield* start("sleep", ["60"], { PATH: "/usr/bin:/bin" }, null);
    const stale = `${other.child.pid} Thu Jan  1 00:00:00 2026`;
    const leaveStale = Effect.promise(async () => {
      await NodeFSP.writeFile(NodePath.join(connection, "request"), stale);
      await NodeFSP.rm(NodePath.join(connection, "listener"), { force: true });
      await NodeFSP.symlink(stale, NodePath.join(connection, "listener"));
    });
    yield* leaveStale;
    yield* (yield* run(["submit"], { prompt: "my own work" })).ended;
    yield* (yield* run(["end"])).ended;
    yield* (yield* run(["start"])).ended;

    yield* leaveStale;
    yield* Effect.promise(() =>
      NodeFSP.writeFile(NodePath.join(connection, "address"), pageAddress),
    );
    const listener = yield* run(["listen"]);
    // It takes the place of the stale listener, and a page is not a message, so it asks again.
    yield* Effect.promise(() => retried).pipe(Effect.timeout("20 seconds"));
    expect(listener.child.exitCode).toBeNull();
    expect(other.child.signalCode).toBeNull();
    expect(other.child.exitCode).toBeNull();

    // Another service can also answer at once with nothing, which LineCamp never does.
    let asked = 0;
    const third = Promise.withResolvers<void>();
    const busy = Promise.withResolvers<void>();
    const blank = yield* Effect.acquireRelease(
      Effect.promise(
        () =>
          new Promise<NodeHttp.Server>((resolve) => {
            const server = NodeHttp.createServer((request, response) => {
              let body = "";
              request.on("data", (chunk) => (body += chunk));
              request.on("end", () => {
                if (body === "busy=1") busy.resolve();
                else if (++asked === 3) third.resolve();
                response.end();
              });
            });
            server.listen(0, "127.0.0.1", () => resolve(server));
          }),
      ),
      (server) => Effect.sync(() => server.close()),
    );
    listener.child.kill();
    yield* listener.ended;
    const signals = NodePath.join(folder, "signals");
    yield* Effect.promise(async () => {
      await NodeFSP.writeFile(
        NodePath.join(connection, "address"),
        `http://127.0.0.1:${(blank.address() as { port: number }).port}`,
      );
      // Records the add-on's waits and what it signals. "-0" only asks whether a process is there.
      const record = (command: string, unless = "false") =>
        `${command}() { ${unless} || echo "${command} $*" >>"${signals}"; command ${command} "$@"; }\n`;
      await NodeFSP.writeFile(
        script,
        `${record("sleep")}${record("kill", '[ "$1" = -0 ]')}${await NodeFSP.readFile(script, "utf8")}`,
      );
      await NodeFSP.writeFile(signals, "");
    });
    const recorded = Effect.promise(async () =>
      (await NodeFSP.readFile(signals, "utf8")).split("\n").filter(Boolean),
    );
    const patient = yield* run(["listen"]);
    yield* Effect.promise(() => third.promise).pipe(Effect.timeout("20 seconds"));
    expect(yield* recorded).toEqual(["sleep 1", "sleep 1"]);
    // While the session works, no request is open, so stopping the listener signals nothing.
    yield* Effect.promise(() => NodeFSP.writeFile(NodePath.join(connection, "busy"), ""));
    yield* Effect.promise(() => busy.promise).pipe(Effect.timeout("20 seconds"));
    patient.child.kill();
    yield* patient.ended;
    expect((yield* recorded).filter((line) => line !== "sleep 1")).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(layerHttp)),
);

it.live("keeps what a Claude Code session did before a message out of the room", () =>
  Effect.gen(function* () {
    const room = yield* setup;
    const { add, post, messages } = room;
    const { base, folder, script } = yield* prepare("claude");
    const transcript = NodePath.join(folder, "transcript.jsonl");
    const record = (entry: unknown) =>
      Effect.promise(() => NodeFSP.appendFile(transcript, `${JSON.stringify(entry)}\n`));
    const hook = (args: readonly string[], input: Record<string, unknown> = {}) =>
      start(
        "sh",
        [script, ...args],
        { HOME: folder, PATH: "/usr/bin:/bin", CLAUDE_CODE_SESSION_ID: "one" },
        JSON.stringify({ transcript_path: transcript, ...input }),
      );
    const run = (...args: Parameters<typeof hook>) =>
      hook(...args).pipe(Effect.flatMap((started) => started.ended));
    // Leaves a listener running, the way Claude Code does after every prompt.
    const turn = (prompt: string, answer: string) =>
      Effect.gen(function* () {
        yield* record({ type: "user", text: prompt });
        yield* run(["submit"], { prompt });
        const listener = yield* hook(["listen"]);
        yield* record({
          type: "assistant",
          uuid: answer,
          message: { content: [{ type: "text", text: answer }] },
        });
        return listener;
      });
    const wokenBy = (listener: Effect.Success<ReturnType<typeof hook>>) =>
      listener.ended.pipe(Effect.map((end) => end.stderr));
    yield* run(["connect"], { command_args: `${base} ${yield* add("ava", "Ava")}` });

    // Whoever writes in a room picks the message's id, so they must not be able to tell from it
    // how LineCamp will mark that message in the session.
    const guess = NodeCrypto.createHash("sha256").update("second:ava").digest("hex").slice(0, 8);
    const first = yield* hook(["listen"]);
    yield* post("first", `Hello, message ${guess}]`);
    const next = yield* turn(yield* wokenBy(first), "Hello");
    yield* run(["answered"], { last_assistant_message: "Hello" });
    yield* until(room, messages, replyTo("first"));
    yield* turn("my own work", "My own secret");
    yield* run(["answered"], { last_assistant_message: "My own secret" });
    yield* post("second", "Second");
    yield* turn(yield* wokenBy(next), "Second answer");
    expect(yield* workOn("second:ava", (work) => work.items.length > 0)).toEqual([
      { kind: "text", status: "completed", text: "Second answer" },
    ]);
  }).pipe(Effect.scoped, Effect.provide(layerHttp)),
);

it("reads what Codex asks from what its service said", () => {
  // The next message's header ends up behind each message on its line.
  const line = (message: unknown) => `${JSON.stringify(message)}\u0081~}`;
  const asked = (method: string, params: unknown) => line({ method, id: 4, params });
  expect(
    permissionInCodex(
      asked("item/commandExecution/requestApproval", {
        itemId: "call_1",
        command: 'echo "}"',
        reason: "Needs the network",
      }),
    ),
  ).toEqual({
    key: "call_1",
    action: "shell",
    detail: 'echo "}"',
    reason: "Needs the network",
  });
  const item = {
    id: "call_2",
    type: "fileChange",
    changes: [{ path: "/a.ts" }, { path: "/b.ts" }],
  };
  expect(
    permissionInCodex(
      [
        asked("item/fileChange/requestApproval", { itemId: "call_2", reason: null }),
        line({ method: "item/started", params: { item } }),
      ].join("\n"),
    ),
  ).toEqual({ key: "call_2", action: "edit", detail: "/a.ts\n/b.ts" });
  // Yes or no is not enough here, so the person has to answer in the session.
  expect(
    permissionInCodex(
      asked("item/tool/requestUserInput", {
        itemId: "call_3",
        questions: [{ question: "Which?" }],
      }),
    ),
  ).toMatchObject({ key: "call_3", detail: "Which?", elsewhere: true });
});
