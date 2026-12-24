# Room tasks

Measures whether an agent that gets a room message opens a thread for work and simply answers a question. It uses the prompt for agents LineCamp runs and the one for connected agents.

Run from `evals/` with a signed-in Claude Code CLI.

```sh
pnpm room-tasks --out runs/room-tasks --model haiku --samples 2
```

Use `--case fix --case greeting` to select cases. The agent has no tools, so nothing is changed on your computer. A full run with two samples makes 56 requests and takes under a minute. It cost $0.03 on Haiku and $0.38 on Sonnet.

The run prints each failure and writes every answer to `<model>.json`. A case fails if the agent opens no thread for work, opens one for a question, writes something before the `TASK:` line, uses a name longer than eight words, or picks the wrong project.

## Add a case

Add it to `cases.ts` with a unique `id`, the message, and whether it is a task. Name the project if the message names one. The cases so far were written for the feature's first version, not taken from reports.
