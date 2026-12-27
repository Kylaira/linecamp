# Command reference

The `linecamp` command runs on the computer that hosts your server. Run `linecamp --help` or `linecamp <command> --help` for every option. The [install script](./install.md) sets the command up.

## Running and connecting

| Command            | Description                                                                                                                |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| `linecamp pair`    | Print a one-time link and QR code for a new device (`--role controller`, `--tailscale`, `--scope <scope>`, `--ttl 1h`).    |
| `linecamp status`  | Show how other devices can reach this server (`--json`).                                                                   |
| `linecamp service` | Look after the background service (`status`, `restart`, `protect`). See [The background service](./background-service.md). |
| `linecamp serve`   | Run a server in this terminal instead (`--lan`, `--tailscale-serve`, `--host`, `--port`, `--base-dir`).                    |
| `linecamp [path]`  | The same, and open it in your browser.                                                                                     |

If the service already runs, give a second server its own folder with `--base-dir`.

To update or remove LineCamp, use the [install script](./updating.md).

## Threads, projects, and workflows

| Command             | Description                                                                                                                                                                                                                                                       |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `linecamp thread`   | Script threads on the host (`start`, `send`, `show`, `configure`, `settle`, `unsettle`, `list`; supports `--wait`, `--json`, `--worktree`, `--local`, `--provider`, `--model`, `--option`). See [Host scripts](./outside-agents.md#host-scripts-linecamp-thread). |
| `linecamp project`  | Manage projects on the host (e.g. `linecamp project add <path> --track <folder>`).                                                                                                                                                                                |
| `linecamp workflow` | Start and steer durable workflows (`start`, `list`, `show`, `resume`, `cancel`, `questions`, `signal`, `withdraw`, `hooks`, `store`). See [Workflows](./workflows.md).                                                                                            |

## Environments, access, themes and policy

| Command                | Description                                                                                                                                                        |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `linecamp environment` | Name this server (`environment name "Big Box"`, `--reset`), or link another one (`link <address> --pairing-code <code> --access <mode>`, `--from <file>`, `list`). |
| `linecamp auth`        | Manage pairing codes and signed-in devices (`pairing create`, `session list`, `session revoke`).                                                                   |
| `linecamp mcp`         | Connect outside agents to this server. See [Outside agents](./outside-agents.md).                                                                                  |
| `linecamp theme`       | Manage themes for everyone who uses this server (`set <id>`, `clear`, `show`). See [Appearance](./appearance.md#environment-themes).                               |
| `linecamp policy`      | Check, inspect and sign a [managed policy](./managed-policy.md) (`check`, `show`, `settings`, `templates`, `sign`).                                                |

## Diagnostics

| Command                  | Description                                                                                              |
| ------------------------ | -------------------------------------------------------------------------------------------------------- |
| `linecamp browser setup` | Prepare this computer for the built-in preview browser (sandbox profile, libraries, fonts). Uses `sudo`. |
| `linecamp browser open`  | Open a URL in the thread's built-in browser or the default browser.                                      |
| `linecamp usage`         | Print usage and subscription limits as JSON.                                                             |
| `linecamp trace summary` | Summarize slow requests and errors from the local trace (`--since 30m`, `--limit 50`).                   |
| `linecamp triage`        | Let a coding agent look into a problem. See [Triage an issue](./triage.md).                              |
