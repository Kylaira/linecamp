# Install LineCamp

Install LineCamp on the Linux computer where your agents will work. You then use it from a web browser, on that computer or on another device.

## What you need

- A 64-bit Intel or AMD computer running Linux with systemd. We tested Ubuntu 22.04, 24.04 and 26.04, and Debian 12 and 13
- About 1 GB of disk space, and 2 GB of memory at the very least
- Git
- `curl` or `wget`
- At least one coding agent account, such as Claude or ChatGPT

LineCamp is in beta. There is no Mac, Windows or ARM server in this release, and no Windows or phone app. Mac and Linux have a [desktop app](./desktop.md) that connects to this server.

## Install

Run this as your normal user, not as root:

```sh
curl -fsSL https://raw.githubusercontent.com/kylaira/linecamp/main/scripts/install.sh | sh
```

The script downloads the newest release, checks it against its published checksum, and sets it up as a service that starts with the computer. It changes three places:

| Place                                     | What it is                |
| ----------------------------------------- | ------------------------- |
| `~/.linecamp`                             | The program and your data |
| `~/.local/bin/linecamp`                   | The command               |
| `~/.config/systemd/user/linecamp.service` | What starts it            |

If your shell can't find `linecamp` afterwards, sign out and in again, or type `~/.local/bin/linecamp`.

If the installer says the computer stops your programs when you sign out, run the command it shows and install again. Some small Ubuntu 24.04 images need this.

### If your server only has root

Many rented servers start with only a root login. Agents run commands as the user who installed LineCamp, so make a normal user first. As root:

```sh
adduser linecamp
usermod -aG sudo linecamp
cp -r ~/.ssh /home/linecamp/ && chown -R linecamp:linecamp /home/linecamp/.ssh
```

Sign out, then sign in with `ssh linecamp@your-server` and install. Don't switch with `su`: the service needs a real sign-in.

## Open it

```sh
linecamp pair
```

This prints a link that works once and expires after five minutes. Open it in a browser on the same computer. If the server has no screen, use an [SSH tunnel](./remote-access.md#with-ssh). The [Welcome page](./welcome-page.md) then helps you set up your first agent.

To open it from a phone or another computer, see [Remote access](./remote-access.md). To find it again later, see [Come back to it](./remote-access.md#come-back-to-it).

## Update

Run the install command again. Your chats and settings stay. See [Updating](./updating.md).

## Remove

```sh
curl -fsSL https://raw.githubusercontent.com/kylaira/linecamp/main/scripts/install.sh | sh -s -- --uninstall
```

This removes the service and the command. Your chats and settings stay in `~/.linecamp`. Delete that folder if you don't want them.

## Install options

Put options after `sh -s --`:

| Option        | What it does                                                               |
| ------------- | -------------------------------------------------------------------------- |
| `0.2.0`       | Installs that version instead of the newest one                            |
| `--lan`       | Also lets other devices on your network connect, once you have paired them |
| `--uninstall` | Removes the service and the command, and keeps your data                   |

To keep your data somewhere else, set `LINECAMP_HOME` to a full path before you run the script.

## Providers

Open **Settings → Providers**, select the environment, and enable the providers you use. Installation and sign-in always happen on the **environment's machine**.

| Provider           | Install and authenticate                                                                                                                | Guide                                     |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| **Codex**          | **Set up** on the Welcome page installs [Codex CLI](https://developers.openai.com/codex/cli) and signs in, or run `codex login`.        | [Codex](./providers-codex.md)             |
| **Claude**         | **Set up** on the Welcome page installs [Claude Code](https://claude.com/product/claude-code) and signs in, or run `claude auth login`. | [Claude](./providers-claude.md)           |
| **Grok Build**     | Enable Grok Build and sign in in Settings, or set `CURSOR_API_KEY`.                                                                     | [Grok Build](./providers-grok.md)         |
| **Antigravity**    | **Set up** on the Welcome page installs Google's CLI (or the managed runtime) and signs in with Google.                                 | [Antigravity](./providers-antigravity.md) |
| **OpenCode**       | Install [OpenCode](https://opencode.ai) and run `opencode auth login`.                                                                  | [OpenCode](./providers-opencode.md)       |
| **Kiro**           | Install [Kiro CLI](https://kiro.dev/docs/cli/) and run `kiro-cli login`.                                                                | [Kiro](./providers-kiro.md)               |
| **Pi**             | Install [Pi](./providers-pi.md) (Node.js 22.19+) and run `pi` → `/login`.                                                               | [Pi](./providers-pi.md)                   |
| **Muse Code**      | Install [Muse Code](https://dev.meta.ai/docs/muse-code) and run `muse login`.                                                           | [Muse Code](./providers-muse.md)          |
| **fx**             | Install [fx](https://fx.sh) and run `fx login`.                                                                                         | [fx](./providers-fx.md)                   |
| **GitHub Copilot** | Install the [Copilot CLI](./providers-copilot.md) (`npm install -g @github/copilot`), then sign in from the Welcome page or Settings.   | [GitHub Copilot](./providers-copilot.md)  |
| **ACP Registry**   | Add other agents in **Settings → Providers → Add provider → More agents**.                                                              | [ACP](./providers-acp.md)                 |

- **Command**: If a CLI isn't on the server's `PATH` (common with version managers), set **Command** in the provider's settings.
- **Updates**: Select an outdated provider and click **Update** (supports Homebrew, mise `latest`, npm/pnpm/Yarn/Bun/Volta/Vite+, or the CLI's own updater; update Nix, Chocolatey, or pinned mise installs manually).
- **Multiple instances**: Add extra provider instances for separate accounts, API keys, or custom endpoints (mark secret env vars as sensitive).

### Provider check timeouts

If a working CLI times out during LineCamp's readiness check, increase its probe deadline (in milliseconds) in the server's environment (for the service, [`service.env`](./background-service.md#change-the-service-settings)) and restart:

```bash
LINECAMP_CODEX_PROBE_TIMEOUT_MS=60000 LINECAMP_CLAUDE_PROBE_TIMEOUT_MS=60000 linecamp serve
```

| Provider       | Environment variable                     |
| -------------- | ---------------------------------------- |
| Codex          | `LINECAMP_CODEX_PROBE_TIMEOUT_MS`        |
| Claude         | `LINECAMP_CLAUDE_PROBE_TIMEOUT_MS`       |
| Grok Build     | `LINECAMP_CURSOR_PROBE_TIMEOUT_MS`       |
| Antigravity    | `LINECAMP_ANTIGRAVITY_PROBE_TIMEOUT_MS`  |
| Kiro           | `LINECAMP_KIRO_PROBE_TIMEOUT_MS`         |
| fx             | `LINECAMP_FX_PROBE_TIMEOUT_MS`           |
| Pi             | `LINECAMP_PI_PROBE_TIMEOUT_MS`           |
| Muse Code      | `LINECAMP_MUSE_PROBE_TIMEOUT_MS`         |
| OpenCode       | `LINECAMP_OPENCODE_PROBE_TIMEOUT_MS`     |
| GitHub Copilot | `LINECAMP_COPILOT_PROBE_TIMEOUT_MS`      |
| ACP Registry   | `LINECAMP_ACP_REGISTRY_PROBE_TIMEOUT_MS` |

## Next steps

- [Working with threads](./thread-sidebar.md): start tasks and run several at once.
- [Rooms and named agents](./rooms.md): put agents in a room together.
- [Permission modes](./permission-modes.md): decide when agents ask before acting.
- [Remote access](./remote-access.md): connect from another device.
