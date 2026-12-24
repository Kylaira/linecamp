// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch-in-effect -- Runs the downloaded shell add-ons the way Codex and Claude Code do.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { address, layerHttp, replyTo, setup, until, workOn } from "./LiveAgents.testkit.ts";
import * as LiveAgentTurns from "./LiveAgentTurns.ts";

const prepare = (tool: "codex" | "claude" | "invite") =>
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
    (sleep 3; printf 'leted","item":{"type":"Reasoning","id":"r1","summary_text":["Thinking"]}}}\\n' >>"$file") >/dev/null 2>&1 &
    exit ;;
  *private*) printf '{"payload":{"item":{"type":"UserMessage","text":"my own work"}}}\\n' >>"$file" ;;
esac
printf '{"type":"event_msg","payload":{"type":"task_complete","last_agent_message":"Done in \\\\"Codex\\\\""}}\\n' >>"$file"
`;

it.live("answers from an open Codex session", () =>
  Effect.gen(function* () {
    const room = yield* setup;
    const { live, caller, add, post, messages, statuses, taskThread } = room;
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
      { kind: "reasoning", status: "completed", text: "Thinking" },
    ];
    expect(yield* workOn("c:ava", (turn) => turn.items.length === 4)).toEqual(steps);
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
    const third = yield* listening.ended;
    expect(third.stderr).toContain("Third");
    expect((yield* messages).some((message) => message.text === "Also private")).toBe(false);

    const says = (...content: ReadonlyArray<unknown>) =>
      record({ type: "assistant", uuid: "said", message: { content } });
    yield* submit(third.stderr);
    const working = yield* hook("one", ["listen"]);
    yield* says(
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

it.live("connects the session that an invite is pasted in", () =>
  Effect.gen(function* () {
    const { live, caller } = yield* setup;
    const { base, folder, script, saved } = yield* prepare("invite");
    const { code } = yield* live.invite(caller, { roomId: "room" });
    const bin = NodePath.join(folder, "bin");
    const work = NodePath.join(folder, "shop");
    yield* Effect.promise(async () => {
      await NodeFSP.mkdir(bin);
      await NodeFSP.mkdir(work);
      // Which tool runs the script, instead of whatever runs this test.
      await NodeFSP.writeFile(NodePath.join(bin, "ps"), '#!/bin/sh\necho "$ABOVE"\n', {
        mode: 0o755,
      });
      await NodeFSP.writeFile(NodePath.join(bin, "sleep"), "#!/bin/sh\n", { mode: 0o755 });
      await NodeFSP.writeFile(NodePath.join(bin, "claude"), "#!/bin/sh\n", { mode: 0o755 });
    });
    const paste = (env: Record<string, string>, use = code) =>
      start(
        "sh",
        ["-c", `cd "${work}" && sh "${script}" "${base}" "${use}"`],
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
