# Maintenance, power, and diagnostics

## Background activity and power

Configure under **Settings → Maintenance** (per environment):

- **Background activity**: Choose **Balanced**, **Performance**, or **Battery saver**—or expand **Advanced** to customize pausing on host lock / low-power / battery, **Git fetch interval**, and provider health check intervals.
- **Keep awake while agents work**: Prevents the host OS from sleeping while an agent turn or background agent is running, or while a pull request watch waits on running checks to resume its thread.
- **Continue threads after restarts**: Automatically resumes supported active threads after an update, crash, or reboot ([details](./updating.md#continue-threads-after-restarts)).
- **Provider update checks**: Enables checking for newer provider CLIs and updated model catalogs.
- **Artifacts and logs / Delete now**: Manage disk cleanup ([Storage cleanup](./project-settings.md#storage-cleanup)) and database compaction ([Reclaim database space](./background-service.md#database-space)).

## Diagnostics view

Open **Settings → Maintenance → Diagnostics** (select an environment) to inspect:

- Live server logs and recent failures
- Trace spans and CPU/memory resource history
- Running child processes (with controls to signal or stop them)
- **OpenTelemetry export** (OTLP HTTP endpoints; see [Export diagnostics](./telemetry.md#export-diagnostics-to-your-own-opentelemetry-receiver))

## Inspect local trace files (`linecamp trace`)

Summarize latency, rates, interrupts, and failures from the server's rotated trace files directly from the host terminal:

```sh
linecamp trace summary                    # Top 25 busiest spans
linecamp trace summary --since 30m        # Spans ended in the last 30 minutes
linecamp trace summary --since 2h --limit 50
```

Pass `--base-dir <path>` (or set `LINECAMP_HOME`) for a non-default data directory.

## Triage an issue

Open the command palette (`Cmd/Ctrl+K`) → **Triage an issue**. Describe the problem in the new thread. The agent can inspect local logs and draft a bug report. Check for private details before sharing.

If the app won't start or in-app triage fails, run:

```sh
npx linecamp triage
# Or choose a specific CLI agent and model:
npx linecamp triage --agent codex --model <model-id>
npx linecamp triage --agent antigravity
```

Supports Claude Code, Codex, and standalone Antigravity (`agy` on `PATH` with its own sign-in; LineCamp's managed ACP runtime does not include the standalone terminal CLI).
