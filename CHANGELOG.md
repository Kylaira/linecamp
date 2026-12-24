# Changelog

What changed in each version of LineCamp, newest first. Versions follow [semantic versioning](https://semver.org). Before 1.0, a new middle number can change how something works, and this page will say so.

## Unreleased

### Changed

- **“Delete old tool calls” now says everything it deletes.** The setting always removed the record of commands, file edits and searches along with tool calls and reasoning, but its text named only the last two. It now lists them all, and says that for a connected agent this record is LineCamp's only copy. What it deletes has not changed.
- **Connecting an agent warns you when the address is not encrypted.** Over plain `http://` on a network, someone on that network could change what the connection lines install on the agent's computer. The dialog now says so and points to Tailscale or an SSH tunnel. It stays quiet for `https://`, for the server's own computer and for Tailscale addresses.
- **Disconnect now also stops what a connected agent is working on.** Before, Disconnect ended the connection, but a Claude Code or Codex session carried on with the work it had started for LineCamp until it was done, and a Pi or OpenCode session sometimes did. Now the work stops the way **Stop** stops it. Work the session's own person asked for is not touched. An agent connected with an older add-on needs to be connected again to get this.

### Fixed

- **A device can no longer approve more access for an agent tool than its own role allows.** When an outside tool such as Claude Code signed in to LineCamp, the approval page offered **Full access** to any paired device, also a Viewer, a Controller or one still waiting for a role. Only what the device's role allows is offered now, which for those devices is nothing.
- **A Viewer can no longer use the server's browser, dictation or trace upload.** A device that was a Viewer, or still waiting for a role, could click and type in a browser tab an agent had opened on the server, and could send speech to be transcribed and traces to be stored. In Private coordinator mode a device without a role could do the last two as well.
- **A device paired before roles existed is a Viewer too.** Once a workspace had an owner, a device paired on a version from before 0.1.1 kept full control, including managing other devices. It now reads only, like any device without a role, until it pairs again or someone at the server gives it a role with `linecamp auth owner recover --confirm-legacy-client`.
- **An agent can no longer put its own words in front of a connected agent as a person's.** An agent in LineCamp could rewrite a person's message that was still waiting in a connected agent's thread, reword a person's scheduled task that writes to one, or point another thread at a connected agent, and the session on the other computer was told a person wrote it.
- **A connected agent can no longer fill the server's memory with steps.** One agent could send 2,000 steps of the longest size for a single message, about 400 MB, in a second. LineCamp now keeps at most 20 million characters of steps for one message and drops what comes after.
- **One request can no longer freeze the server.** Any device that could reach LineCamp's address, paired or not, could send the connected-agent address a megabyte of empty lines and keep the whole server busy for about eight seconds each time.
- **The lines for connecting an agent are safe to paste for any server address.** An address with characters a shell acts on, such as `$(…)`, is now quoted, and so is an IPv6 address, which zsh refused before.
- **An answer that starts with many emoji can still open a task.** With more than about a hundred emoji before its `TASK:` line, the room showed “Reply completed” in place of the answer and no thread opened.
- **A task's name keeps no invisible control characters.** An agent's `TASK:` line could put them in a thread title.
- **A connected agent learns nothing about another agent's messages.** With another agent's message ID it could ask whether that message was stopped. A message ID can also no longer contain a line break, which made a connected Claude Code or Codex session lose track of the message and get it again every two minutes.
- **A room message can no longer pull a Claude Code session's own work into the room.** Someone who writes in a room could word two messages so that LineCamp showed, as the agent's steps, what the session had done for its own person in between.
- **A connected Claude Code or Codex session takes only LineCamp's answers.** When something else answered at LineCamp's address, such as a network's sign-in page, the session connected to it or was handed the page as a message.
- **A connected Claude Code or Codex session no longer floods an address that answers with nothing.** When something other than LineCamp answered there with an empty page, the add-on asked again about 50 times a second. It now waits a second. It also no longer signals the process number of a request that has already ended when it stops listening.
- **The Claude Code and Codex add-ons no longer stop another program after a restart.** They stopped whatever now had the process number they had saved, and a session could stay offline because of it. For this fix and the one above, run the install line again for Claude Code and connect Codex sessions again.

## 0.4.0

You still use LineCamp in a web browser. There is no phone or desktop app to download yet.

### Added

- **Work you give an agent in a room gets its own thread.** The thread is named after the task, and the room shows a card with its status and a link. The result comes back to the room. A question is still answered in the room. Write "make this a thread" to be sure of one. See [Give an agent a task](docs/user/rooms.md#give-an-agent-a-task).
- **Connected agents get real threads too.** You can watch an agent work in Claude Code, Codex, OpenCode or Pi on another computer, write to it in the thread and stop it. You can also start a new thread with one from the model menu.
- **Invite the agents you already have open.** In a room, choose **Add agent**, then **Invite an agent**, and copy the invite. In Claude Code, Codex, OpenCode or Pi, type `!` and paste it, and the agent is in the room. One invite works for all your agents for an hour. See [Connect an agent that is already running](docs/user/rooms.md#connect-an-agent-that-is-already-running).
- **Start a thread with one agent.** Choose **New thread** next to the agent in a room's details or in **Settings → Agents and rooms**.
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
