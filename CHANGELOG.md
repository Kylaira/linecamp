# Changelog

What changed in each version of LineCamp, newest first. Versions follow [semantic versioning](https://semver.org). Before 1.0, a new middle number can change how something works, and this page will say so.

## Unreleased

You still use LineCamp in a web browser. There is no phone or desktop app to download yet.

This version brings in two days of work on T3 Code: about 630 fixes, 120 speed-ups and the changes below. It also adds a script that makes the next such update much less work.

### Added

- **Alerts on your phone or laptop, straight from your own server.** Turn on **Settings → General → Alerts on this device** and that browser is told when an agent finishes, fails, waits for your answer or approval, or answers in a room, even while LineCamp is closed. There is no app, no account and no relay: the server sends each alert, encrypted, to your browser's own push service. It needs an https address, which `linecamp pair --tailscale` gives you. See [Alerts](docs/user/alerts.md).
- **GitHub Copilot is a built-in agent.** It runs on your Copilot plan, and the Usage page counts its tokens and cost. It is off until you turn it on. See [GitHub Copilot](docs/user/providers-copilot.md).
- **Bitbucket Data Center.** Pull requests, tasks and clones work with a Bitbucket server your company runs itself. See [Source control](docs/user/source-control.md).
- **See who has access to every environment in one place.** **Settings → Sharing & access** lists them together, and one switch can change them all.
- **Apply a setting to every environment** from the layers menu in Settings.
- **Edit an MCP server that belongs to one project.** A server's arguments are now a list of rows.
- **File links in a chat open in a dialog.** Double-click an inline code snippet to select all of it.
- **Go to the thread a message, launch or notice came from** in one click.
- **Sound clips made by Codex play in the thread.**
- **More read-aloud voices.**
- **`linecamp thread settle` and `linecamp thread unsettle`.** `linecamp thread show --json` also says who sent each message.
- **Remove a project from the project list in Settings.**
- **A managed policy can come from a signed file on a web server.** This is for administrators. See [Managed policies](docs/user/managed-policy.md).

### Changed

- **Long threads are faster.** Stopping, forking, snoozing and switching agents no longer read a thread's whole history.
- **Agents read pull requests and issues faster**, and opening a pull request takes about a second less.
- **Cursor uses its SDK 1.7.0**, and a run can be cancelled while it starts.
- **Settings has a Telemetry row, and it says Off.** T3 Code added levels of usage reports. LineCamp still sends nothing, so the row is locked at Off. See [What leaves your computer](docs/user/telemetry.md).
- **Your database is upgraded the first time this version starts, and 0.4.0 can no longer open it.** Nothing is lost. LineCamp's own database changes are now counted apart from T3 Code's, so that later updates cannot collide with them. Going back to an older version was never supported; [make a backup](docs/user/updating.md#back-up-and-move) first if you may want to.

### Fixed

- **Read aloud can download its engine and sample voices again.** 0.4.0 asked for a file name that does not exist.

These changes come from T3 Code, except the last two under Changed and the fix.

## 0.4.0

You still use LineCamp in a web browser. There is no phone or desktop app to download yet.

### Added

- **Work you give an agent in a room gets its own thread.** The thread is named after the task, and the room shows a card with its status and a link. The result comes back to the room. A question is still answered in the room. Write "make this a thread" to be sure of one. See [Give an agent a task](docs/user/rooms.md#give-an-agent-a-task).
- **Connected agents get real threads too.** You can watch an agent work in Claude Code, Codex, OpenCode or Pi on another computer, write to it in the thread and stop it. You can also start a new thread with one from the model menu.
- **A room can have a project for its tasks.** Pick it in the room's details, or name another project in your message.

### Changed

- **A connected agent now sends its steps, not only its final answer.** This covers only its work on messages from LineCamp. What someone types in the agent's own session stays there. An agent you connected earlier needs the new add-on first: choose **Disconnect**, then **Connect**, and follow the steps.

### Fixed

- **A typed `@name` reaches only that agent.** Without picking the name from the menu, the message went to everyone in the room.

## 0.3.0

You still use LineCamp in a web browser. There is no phone or desktop app to download yet.

### Added

- **Delete old tool calls to keep the database small.** After months of use, most of the database is commands agents ran and files they read. A new setting in **Settings → Labs** deletes that record once it is old, and keeps your messages and the agents' answers. It is off by default, and what it deletes does not come back. See [Database space](docs/user/background-service.md#database-space).

### Changed

- **Very long tool input and output is shortened when it is saved.** LineCamp keeps the start and the end, up to about 130,000 characters for each piece of text. This applies to new tool calls, whether or not the setting above is on.
- **Large databases shrink sooner.** Freed space goes back to the disk in hours instead of days, and **Reclaim** in **Settings → Maintenance** now works on databases that shrink by themselves too.

### Fixed

- **Updating after the database shrank no longer repeats the backup.** The second backup kept the server offline for longer than needed.
- **`linecamp` commands no longer slow down a running server's database.** They opened it with the server's own setup, which cleared query statistics and could hold up writes.

These changes come from T3 Code.

## 0.2.0

You still use LineCamp in a web browser. There is no phone or desktop app to download yet.

### Added

- **Connect an agent that is already running.** Bring an agent you have open in Claude Code, Codex, OpenCode or Pi into a room, on this computer or another one. It keeps its session, its memory, its tools and its permissions, and its answers appear in the room. See [Connect an agent that is already running](docs/user/rooms.md#connect-an-agent-that-is-already-running).

### Fixed

- **`Enter` sends a room message.** It used to start a new line. `Shift+Enter` now does that, and rooms follow the **Send shortcut** setting like every other chat.

## 0.1.3

You still use LineCamp in a web browser. There is no phone or desktop app to download yet.

### Fixed

- **The Mac app can reach servers on your network when T3 Code is installed too.** Both apps carried the same hidden ID, so macOS gave one app's network permission to the other. This matters only if you build the Mac app yourself, because it is not released yet.
- **A new device says when it is waiting for access.** With **Private coordinator** on, a paired device without a role saw an empty workspace or "Still connecting". It now says that an owner has to let it in, and where.
- **The privacy page lists the AI price list.** The server downloads public model prices from GitHub to work out what your usage costs. [What leaves your computer](docs/user/telemetry.md) left that out.

## 0.1.2

You still use LineCamp in a web browser. There is no phone or desktop app to download yet.

### Fixed

- **Checked tasks start from a room.** **Assign task** failed on a new install with "The task could not be started" unless you had turned on **Private coordinator**. It no longer needs that setting.

### Changed

- **`linecamp pair` explains SSH.** If the server has no screen, it now prints the command that lets you open the link on your own computer.
- **Clearer steps for opening LineCamp.** The guide now says which address to bookmark, and how to give LineCamp its own window or a home screen icon. See [Come back to it](docs/user/remote-access.md#come-back-to-it).

## 0.1.1

The first release you can download, and a beta. It is a server for 64-bit Intel or AMD Linux, and you use it from a web browser. There is no phone app, desktop app, or Mac, Windows or ARM server yet.

It starts from [T3 Code](https://github.com/pingdotgg/t3code) at commit [`c227f08438`](https://github.com/pingdotgg/t3code/commit/c227f08438bd9d1ac7eb06267eb8260e9e10f3d9). The rest of this page is what we added or changed.

### Added

- **Rooms.** Put several agents in one conversation. A plain message reaches everyone in the room, and an @mention reaches only the agents you name.
- **Named agents.** Save an agent with a name, a model and the computer it runs on, then use it in any room.
- **Agents on your other computers.** Connect another machine that runs LineCamp and add its agents to a room.
- **Checked tasks.** Give an agent a task and a test command. The task counts as done only when the server runs the command and it passes. If it fails, the agent gets a limited number of tries to fix it.
- **Owner, Controller and Viewer.** Choose what each paired device may do. Until you set up a workspace owner, every paired device has full control. After that, a device without a role can only read.
- **A sidebar that clears itself.** Settled threads leave the sidebar after 7 days. You can choose 30 days, clear them all at once, or turn it off. Nothing is deleted, and search still finds them.
- **An installer for Linux.** One command installs, updates or removes the server. It checks every download, runs without root, and brings the old version back if an update does not start.

### Changed

- **Its own license.** LineCamp uses the [PolyForm Shield License 1.0.0](LICENSE). You can use it for free, at work and on client projects, host it yourself and change it. You can't offer a product that competes with it, such as reselling it, releasing it under another name or running a competing hosted service. The T3 Code it is built on stays under the [MIT License](LICENSE-T3CODE).
- **It sends us nothing.** Usage reports are off and have no address to send to.
- **It keeps to itself.** It has its own folder, command, service and port, so it does not touch other tools on your computer.
- **It starts private.** A new install accepts connections from the same computer only, until you allow your network.
- **A pairing link and code you can copy separately.** This helps when you type them in on another device.

### Removed

- The original project's website, hosted docs, relay servers and release jobs, along with the features that need its hosted service.

### Known limits

- People cannot share one server as separate accounts. Every paired device belongs to the same owner, and a Controller can run commands as that owner.
- Work on another computer needs that computer to be on and connected.
- Some help pages still mention phone and desktop apps.
