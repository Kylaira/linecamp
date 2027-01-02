# Workflows

Workflows (Labs) are durable TypeScript scripts that chain agents, code steps, schedules, webhooks, issue/PR triggers, and human approvals into multi-stage runs that survive server restarts. Each completed step is checkpointed so restarts resume where they left off.

Use a **scheduled task** for a single prompt on a timer or webhook; use a **workflow** for multi-stage pipelines (e.g., triage → fix → approval → release).

## Turn workflows on or off

Workflows are on by default. Rooms and verified tasks need them. To turn them off, use **Settings → Labs → Workflows** on the server that runs them (or set `"workflowsEnabled": false` in `~/.linecamp/userdata/settings.json` on headless servers). Existing runs pause while disabled and resume when re-enabled.

## Create a workflow

Place `.ts` files in `~/.linecamp/workflows/` (or the path in `LINECAMP_WORKFLOWS`). The server watches the folder and hot-reloads valid edits.

- **With an agent (recommended)**: Copy the [`lc-workflows` skill](https://github.com/kylaira/linecamp/blob/main/skills/lc-workflows/SKILL.md) into your agent's skills folder (e.g. `~/.claude/skills/` or `~/.agents/skills/`) and describe what you want.
- **Directly**: Edit files in `~/.linecamp/workflows/` or use **Definitions** on the Workflows page (**Open workflows** in the command palette; saving/deleting in the app requires terminal access).

Example (`~/.linecamp/workflows/release.ts`):

```ts
const { workflow, step, ask, stop, title } = LineCamp;

export default workflow(
  "release",
  { version: 1, payload: Schema.Struct({ name: Schema.String }) },
  Effect.fn(function* (payload) {
    yield* title(`Release ${payload.name}`);
    const notes = yield* step("notes", { returns: Schema.String }, Effect.succeed("3 fixes"));
    const answer = yield* ask("ship", {
      title: `Ship ${payload.name}? ${notes}`,
      choices: ["Ship", "Hold"],
    });
    if (Option.isNone(answer) || answer.value.choice !== "Ship") return yield* stop("held back");
    return { shipped: payload.name };
  }),
);
```

- `LineCamp`, `Effect`, `Schema`, and `Option` are globals—no imports needed.
- Filenames may use letters, digits, `-`, `_`, and `.`. Dot-files and subfolders are ignored (put shared helpers in a subfolder; edits to them reload the workflows that import them).
- **Versioning**: Keep older workflow versions defined while they have unfinished runs; bump `version` to deploy new steps alongside active runs.

## Wait for delegated work

If a later step needs the result of delegated work, give `LineCamp.agent` a `returns` schema. In the `brief`, tell the agent to end its turn while it waits and call `lc_submit_output` when the result arrives.

Choose a `quiet` period longer than the expected wait. With `quiet: "20 minutes"`, the workflow can prompt the agent for a missing result after its thread has been idle for 20 minutes, even if a delegated task is still running. The `timeout: "45 minutes"` timer starts after the first turn launches and includes the wait for the result and any corrections.

Without `quiet`, the workflow asks for a missing result as soon as the turn ends. Without `returns`, the step ignores `quiet` and returns the agent's last message when the first turn completes. If the agent sends no text, LineCamp supplies `Child task completed without an assistant result.` on the workflow server or an empty string in a linked environment.

## CLI commands

```sh
linecamp workflow start <name> --input '<json>' --key <key>
linecamp workflow list [--status paused] [--tag <tag>] [--subject <url or id>]
linecamp workflow show <run>
linecamp workflow resume <run>
linecamp workflow cancel <run> [--reason '<why>']
linecamp workflow questions [--kind <kind>]
linecamp workflow signal '{"choice":"yes"}' --run <run> --wait <name>
linecamp workflow signal '<json>' --workflow <name> --channel <channel>
linecamp workflow withdraw --run <run> --wait <name> [--reason '<why>']
linecamp workflow hooks
linecamp workflow store list
linecamp workflow store set <key> '<json>'
```

- `--key` deduplicates starts across retries and version bumps.
- `signal` answers an open question or wakes a channel wait (signals sent before a channel wait are buffered for 7 days by default).
- `withdraw` cancels an open question so `ask` returns `None`.
- `store` reads/writes shared state persisted between runs.

## Questions, tags, and subjects

- **Question kinds & tags**: Declare `asks: { kindKey: "Label" }` in workflow options and pass `kind` to `ask(...)` to filter open questions under **Needs you** (and `linecamp workflow questions --kind <kind>`). Use `tags([...])` to label runs for filtering.
- **Rich choices & links**: Pass `links: [{ label, url }]` and choice objects `{ value, description, requireReason }` to require an explanation before answering. Answers record `answeredAt` and `answeredBy`.
- **Subjects**: Call `subject(issueOrPrOrThreadOrUrl)` (or pass `{ subject }` to `start(...)`) to display and link the target item in run lists, issue/PR views, and `linecamp workflow list --subject <url>`. An issue or pull request view, and `--subject`, also show the runs that opened or touched that item, not only the run it is the subject of.

## Concurrency limits

- **Whole-workflow cap**: Set `concurrency: 4` in workflow options.
- **Step pools**: Wrap a section in `within("builders", { limit: 4 }, ...)` (`limit: 1` acts as a lock). Waiting runs show as **Queued** in FIFO order; resumed runs re-acquire their pools first.
- Avoid nesting `within` on the same pool name (or a workflow's own concurrency pool), and avoid holding a lock across `invoke` if the child needs the same pool. Step names starting with `@pool:` are reserved.

## Triggers

- **Schedules**: `every` runs on an interval; `daily` runs at a local time of day (skipped if missed by >10 minutes while offline). While **Private coordinator** is on, neither runs until an owner turns on **Run scheduled work in private mode** in **Settings → Agents and rooms**.
- **Webhooks**: Run `linecamp workflow hooks` to get each hook's secret path (prepend your server URL). Deduplicates retries by delivery header (e.g. `X-GitHub-Delivery`), rejects bodies >1 MiB, and rate-limits to 60 runs/min (`429`). Blocked if managed policy disables webhooks.
- **Issues & PRs**: Triggers automatically on new issues or PRs via **Settings → Source control & issues** (polled ~every minute; only items opened after the workflow first loads).

## Follow runs, agent threads, and failures

Open **Open workflows** from the command palette. **Needs you** lists the questions waiting on you and moves to the next one once you answer; **All runs** lists recent runs, along with any older ones that still need you. Either way, pick a run to answer its question right there (press a number, then Enter), open its linked issue or pull request with L, read its steps and agent threads, or resume or cancel it. J and K move through the list.

- **Agent steps**: Each `agent` step runs in a regular thread (hidden from sidebar lists) that you can open live from the run. Supports custom `workspace`, `runtimeMode`, `interactionMode`, `title`, typed `returns`, and [linked environments](./remote-access.md#link-another-environment).
- **Retries & pausing**: Failed code steps auto-retry after 5, 20, and 80 minutes (or immediately on **Resume**). Failed or timed-out agent steps pause for manual resume (offline-start failures auto-retry). Cancelling stops active agent turns and child runs permanently.
- **Crashes**: If the server stops unexpectedly twice in a row, each time within two minutes of starting, every run in the middle of a step pauses until you choose **Resume**.
- **Skipped runs**: Up to 500 skipped top-level runs are kept per workflow (change it with `"workflowSkippedRunsKept"` in `settings.json`).
- **Always-on requirement**: Runs only advance while the server that started them is online.

## Built-in verified coding task

`linecamp.verified-task` version 1 uses the same workflow journal, run views, pause,
resume and cancel controls as user workflows. Enable Workflows in Settings first. Its
name is reserved; editing a workflow file cannot replace it.

Accepted input includes an outcome, nonempty acceptance criteria, registered project ID,
model and runtime choice, and an owner-authorized verifier executable and argument array.
The verifier timeout is 1–600,000 milliseconds. Each command/argument is limited to
4,096 characters, with at most 128 arguments and 64 KiB of UTF-8 argv including separators.
Each manifest read and workspace path lookup has a 10-second I/O deadline. `repairBudget` defaults to 2 and is capped
at 3. Agent turns each have a persisted timeout, configurable up to 30 minutes.
`recoveryBudget` defaults to 2 and permits up to 3 retries per implementation or repair
step for provider-classified recoverable failures, after the prior turn is confirmed stopped.
The count survives restart and resume. Sign-in failures, deliberate stops and uncertain
turn state do not trigger these retries. The verifier runs in the execution host's project
root; remote named-agent assignments dispatch the complete task to that host, subject to
its Full access peer permission. Each repair starts
a fresh thread pinned to that accepted root, carrying the original criteria and the
previous verifier evidence. Changed project registration blocks agent work, including
after restart; repairs retain their context in the existing workspace files.

`verifier.artifactPaths` names the regular files covered by acceptance (1–128 relative
paths, at most 32 MiB total). Optional `verifier.protectedPaths` freezes verifier-file
identities before agent work. Symlinks, escaped paths, missing files, modified protected
files, and artifact changes during verification cannot pass. File identity includes
content, inode and modification metadata: replacing an identical file conservatively
invalidates its previous receipt. This checks the accepted files and command, not all
workspace files, dependencies, or general correctness. It is not a filesystem sandbox.

An agent finishing a turn does not complete the task. The host records command identity,
artifact identity, timestamps, exit status and bounded output in the verification step.
A nonzero exit triggers repair within the accepted budget. Exhaustion and uncertain
execution hold the workflow with evidence. A claimed execution without a committed
receipt is never repeated automatically, including after restart or resume. Reconcile
that attempt, then authorize a new task key if another execution is needed. Reusing a
key with different accepted input is rejected. Cancellation interrupts the task's verifier
and prevents subsequent repair or acceptance.
