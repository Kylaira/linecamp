# LineCamp (beta)

Run your coding agents from any browser, and put them in a room together.

LineCamp is a server you install on your own Linux computer. It drives the coding agents you already pay for (Claude Code, Codex, Grok Build, OpenCode and others) and gives them one web page. Start work at your desk, check on it from your phone's browser, and ask several named agents in one conversation.

> [!NOTE]
> LineCamp is an unofficial fork of [T3 Code](https://github.com/pingdotgg/t3code) by T3 Tools, Inc. It is not made, endorsed or supported by them. Please send problems with LineCamp [to us](https://github.com/kylaira/linecamp/issues), not to them.

![A thread where an agent added late fees to an invoice project, with its changes to two files open on the right](./docs/images/thread.webp)

![A room named Invoices, where an agent called Builder answers a question and one called Reviewer points out what to settle first](./docs/images/room.webp)

The agent in these pictures is a scripted demo.

**This is a beta.** The main parts work and are tested, but expect rough edges and changes between versions. [Keep a backup](docs/user/updating.md#back-up-and-move), and [tell us what breaks](https://github.com/kylaira/linecamp/issues).

## How it works

![Browsers on your laptop, phone or tablet connect to the LineCamp server on your own computer. The server runs your coding agents in your projects, and the agents talk directly to your provider.](docs/user/images/how-it-works.svg)

You host the server. There is no LineCamp cloud, and no LineCamp account to make.

## Host it yourself

### 1. Pick a computer

It has to stay on while agents work. A spare PC, a home server or a rented Linux server all do.

- **System:** 64-bit Intel or AMD Linux with systemd. We tested Ubuntu 22.04, 24.04 and 26.04, and Debian 12 and 13.
- **Space:** about 1 GB of disk, plus your projects. The server uses about 450 MB of memory when idle. Agents need more, so 4 GB is a better start than 2.
- **Git**, and an account with at least one agent provider, such as Claude or ChatGPT.

There is no server for Mac, Windows or ARM yet. You use LineCamp in a web browser, on any computer or phone. There is also a [desktop app](docs/user/desktop.md) for Mac and Linux. Phone apps are not ready yet.

### 2. Install

Sign in as a normal user, not root, and run:

```sh
curl -fsSL https://raw.githubusercontent.com/kylaira/linecamp/main/scripts/install.sh | sh
```

It checks the download, starts LineCamp, and starts it again whenever the computer does. You can [read the script](scripts/install.sh) first. If your shell can't find `linecamp` afterwards, sign out and in again.

### 3. Open it in your browser

LineCamp is a web page that your own server hands out, so there is nothing you have to install on your laptop or phone. A new install answers only on its own computer. Choose the row that fits:

| Where you want to open it                                 | What to do                                                                                                                                |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| The same computer                                         | Run `linecamp pair` and open the link                                                                                                     |
| Your laptop, with LineCamp on a rented or headless server | On the laptop, run `ssh -L 13773:127.0.0.1:13773 you@your-server`. In that session, run `linecamp pair`, then open the link on the laptop |
| Your phone or laptop, from anywhere                       | [Set up Tailscale](docs/user/remote-access.md#with-tailscale-recommended), then run `linecamp pair --tailscale`                           |
| Any device on your home network                           | [Turn on network access](docs/user/remote-access.md#on-your-home-or-office-network), then run `linecamp pair`                             |

Each link works once, for five minutes. For your next device, run `linecamp pair --role controller`, or choose **Settings → Sharing & access → Create link**. Without a role, a second device can only read.

After that, the device stays signed in. Bookmark the page and open it like any other site. You can also [give it its own window or a home screen icon](docs/user/remote-access.md#come-back-to-it).

> [!WARNING]
> The first device you pair is the server's **Owner**. It can do everything you can, including run commands on the server. Pair only your own devices, and never open the port to the internet.

### 4. Start your first agent

1. On the Welcome page, choose **Set up** beside Claude, Codex or another agent, and sign in.
2. Add a project, which is a folder on the server, and start a thread.
3. For a room, choose **+** beside **Rooms**, name it and add your agents. To bring in an agent that is already open somewhere, open the room's **Details** and choose **Add agent**, then **Invite an agent**.

### Look after it

| To                        | Do this                                                                    |
| ------------------------- | -------------------------------------------------------------------------- |
| Update                    | Run the install command again. Your chats and settings stay                |
| See whether it is running | `linecamp service status`                                                  |
| Back up or move it        | [Copy your data](docs/user/updating.md#back-up-and-move)                   |
| Remove it                 | Add `-s -- --uninstall` after `sh` in the install command. Your data stays |

Stuck? See [troubleshooting](docs/user/remote-access.md#troubleshooting) and the full [install guide](docs/user/install.md).

## What you get

- **Rooms.** A shared chat with your named agents. Ask everyone, or mention just the ones you want.
- **Agents that ask each other.** Agents can read their whole room, and you can let them ask each other for help. You set how many times in a row, and one button stops them all.
- **Your open agents, invited.** Paste one line into a Claude Code, Codex, Antigravity, OpenCode or Pi session that is already running, on this or another computer, and it joins the room.
- **Named agents.** Give an agent a name, a model and a computer to run on, then reuse it.
- **Search everything.** Press `Cmd+K` on a Mac or `Ctrl+K` elsewhere to search your threads: titles, messages, the commands agents ran and the files they changed. Narrow it by agent, date or project. See [how search works](docs/user/thread-sidebar.md#find-and-reference-work).
- **Your old chats, brought in.** LineCamp can import the last 90 days of Claude Code, Codex and Pi chats, so you can search and continue them.
- **Checked tasks.** Give an agent a task with a test command. It only counts as done when the test passes.
- **Agents on other computers.** One room can use agents that run on several of your machines.
- **Owner, Controller and Viewer.** Decide what each paired device may do.
- **Nothing sent home.** Usage reports are off, and there is no hosted service behind it.

The editor, threads, diffs, terminals and source control come from the project LineCamp is forked from. We are grateful for it.

## Where your data goes

Your chats and settings stay on your computer in `~/.linecamp`. Your prompts go to the agent provider you choose, such as Anthropic or OpenAI. [What leaves your computer](docs/user/telemetry.md) has the full list.

Agents run commands as your user. Give access only to people and devices you trust, and read [permission modes](docs/user/permission-modes.md) before you let an agent work alone.

## Learn more

- [User guide](docs/user/README.md)
- [What changed in each version](CHANGELOG.md)
- [Build it from source](docs/operations/00_development.md)
- [Contributing](CONTRIBUTING.md)
- [Report a security problem](SECURITY.md)

## License

LineCamp is open source under the [MIT License](LICENSE). You can use it, change it, share it and sell what you build with it, as long as the copyright and license notice stay with the code.

This applies to every LineCamp version and every commit in this repository. Some earlier downloads and commits contain a different license file. Kylaira LLC offers all of them to you under the MIT License.

The license covers the code. It does not cover the LineCamp name or logo. See [trademarks](TRADEMARK.md).

LineCamp is built on T3 Code, which T3 Tools, Inc. released under the MIT License. Their original notice is kept in [LICENSE-T3CODE](LICENSE-T3CODE). The T3 Code name and logos belong to them.
