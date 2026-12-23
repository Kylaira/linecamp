# Triage an issue

Let your own coding agent look into a LineCamp problem. It reads local logs, checks the source for your version, looks for known issues and helps you write a report. It asks before it changes or posts anything.

## In the app

Open the command palette (`Cmd/Ctrl+K`) and run **Triage an issue**. Pick any provider, describe the problem and send.

## In a terminal

If the app won't open, run this on the server:

```sh
linecamp triage
# Or choose the agent and model:
linecamp triage --agent codex --model <model-id>
```

It works with Claude Code, Codex and Antigravity (`agy` on your `PATH`, signed in).

Reports go to the [LineCamp issue list](https://github.com/kylaira/linecamp/issues), which is public. Read the draft before you post it.
