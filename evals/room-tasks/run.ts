#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- A small script around the Claude Code command.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { liveAgentPrompt } from "../../apps/server/src/liveAgents/liveAgentPrompt.ts";
import { replyBrief } from "../../apps/server/src/rooms/RoomConversationWorkflow.ts";
import { roomBackground } from "../../apps/server/src/rooms/roomBackground.ts";
import { parseRoomTask } from "../../apps/server/src/rooms/roomTask.ts";
import { roomTaskCases } from "./cases.ts";

const { values } = NodeUtil.parseArgs({
  options: {
    out: { type: "string" },
    model: { type: "string", default: "haiku" },
    samples: { type: "string", default: "1" },
    case: { type: "string", multiple: true },
  },
});
if (!values.out) throw new Error("Use --out <directory>.");
const { model, out } = values;
const projects = [{ title: "Acme Website" }, { title: "Acme API" }];
const prompts = {
  connected: (text: string) =>
    liveAgentPrompt({
      reference: "a1b2c3d4",
      roomTitle: "Operations",
      name: "Nova",
      text,
      replyingTo: null,
      roomFile: "/home/nova/.config/linecamp/live/claude-1/room",
      recent: [{ author: null, text: "Fix the footer" }],
    }),
  hosted: (text: string) =>
    replyBrief(
      { name: "Nova", purpose: "Help with questions and tasks in this room." } as Parameters<
        typeof replyBrief
      >[0],
      { text, context: roomBackground([{ author: null, text: "Fix the footer" }]) } as Parameters<
        typeof replyBrief
      >[1],
      projects,
      true,
    ),
};
const run = NodeUtil.promisify(NodeChildProcess.execFile);
const ask = async (prompt: string) => {
  const args = ["-p", "--model", model, "--tools", "", "--setting-sources", ""];
  args.push("--strict-mcp-config", "--no-chrome", "--no-session-persistence");
  args.push("--output-format", "stream-json", "--verbose");
  args.push("--system-prompt", "You are a coding agent working in the user's project.", prompt);
  const child = run("claude", args, { cwd: NodeOS.tmpdir(), timeout: 120_000 });
  child.child.stdin?.end();
  const events = (await child).stdout
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  const answer = events
    .flatMap((event) => (event.type === "assistant" ? event.message.content : []))
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("\n\n");
  return { answer, cost: Number(events.at(-1).total_cost_usd) };
};

const jobs = roomTaskCases
  .filter((item) => !values.case?.length || values.case.includes(item.id))
  .flatMap((item) =>
    (["connected", "hosted"] as const).flatMap((kind) =>
      Array.from({ length: Number(values.samples) }, () => ({ item, kind })),
    ),
  );
const rows: Array<Record<string, unknown>> = [];
const work = async () => {
  for (let job = jobs.shift(); job; job = jobs.shift()) {
    const { item, kind } = job;
    const { answer, cost } = await ask(prompts[kind](item.text));
    const task = parseRoomTask(answer);
    const problems = [
      ...((task !== null) === item.task ? [] : [item.task ? "no thread" : "needless thread"]),
      ...(task && !/^[*`]*TASK:/.test(answer) ? ["wrote before the line"] : []),
      ...(task && task.title.split(/\s+/).length > 8 ? ["long name"] : []),
      ...(kind === "hosted" && task && (task.project ?? undefined) !== item.project
        ? ["wrong project"]
        : []),
    ];
    rows.push({ id: item.id, kind, passed: problems.length === 0, problems, task, answer, cost });
  }
};
await Promise.all(Array.from({ length: 6 }, work));
await NodeFSP.mkdir(out, { recursive: true });
await NodeFSP.writeFile(NodePath.join(out, `${model}.json`), JSON.stringify(rows, null, 2));
for (const row of rows.filter((entry) => !entry.passed))
  console.log(row.kind, row.id, row.problems, String(row.answer).slice(0, 200));
const cost = rows.reduce((sum, row) => sum + Number(row.cost), 0);
console.log(
  `${model}: ${rows.filter((row) => row.passed).length} of ${rows.length} passed, $${cost.toFixed(2)}`,
);
