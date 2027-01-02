# Changelog

What changed in each version of LineCamp, newest first. Versions follow [semantic versioning](https://semver.org). Before 1.0, a new middle number can change how something works, and this page will say so.

## Unreleased

## 0.4.15 (2027-01-02)

### Added

- **Approve what a connected agent asks, in LineCamp.** When an agent that joined a room from its own session (Claude Code, Codex, OpenCode or Pi) needs permission for your message, the question now appears in the thread with **Approve** and **Decline**, the thread is marked **Approval**, and your devices get an alert. Before, it waited in its own session and LineCamp showed nothing. Questions that only the session can answer are shown too, with a note to answer them there. Agents that are already connected need the new add-on: paste a new invite in their session. Antigravity does not do this yet. See [Rooms](docs/user/rooms.md).
- **Let one thread run your other threads (early test).** Turn on **Settings → Labs → LineCamp Captains** and make a thread a captain. It hands work to other threads, follows them and comes to you when something needs your answer. Off by default.
- **Grok Build does much more.** It asks for approval in the restricted modes, shows and follows goals, asks you questions with choices, takes images while it works, writes review guides, and a fork keeps the whole conversation.
- **Agents can hand a task to another project on the same computer.**
- **Copy a thread's link from the command palette.** Highlight a thread and press `Cmd+C` or `Ctrl+C`.

### Changed

- **Cards from connected services no longer ask for every step in threads with Full access.** A card such as Higgsfield's image generator can use its own service's tools right away, as the agent in that thread already could. Threads with any other access still ask. Sending a message or saving a file from a card still asks everywhere.
- **The agent map's changed files are easier to read.** Each agent has its own card with its model, whether it is the main agent or a helper, and what it is doing. Files are grouped by folder, and long lists start folded. An agent that worked alone says so.
- **An OpenCode agent answers once its helpers are done.** Before, LineCamp stopped listening after its first answer and missed what the helpers found.
- **Antigravity threads run in their own process again.** Threads that shared one could affect each other. To save memory by sharing, see [Antigravity](docs/user/providers-antigravity.md).

### Fixed

- **About 700 more fixes and speed-ups from T3 Code.** New worktree threads start faster on Linux, and busy servers write less to disk. Dictation survives a dropped connection. Changing an MCP server no longer blocks messages to Claude. Long OpenCode replies stay whole after a reconnect. A message that a restart cut off is sent to Claude again. Side chats and helper threads move along when you move their thread to another project. A full disk now says so when you attach a file.

## 0.4.14 (2026-12-31)

### Added

- **Send a queued skill now.** A message that starts a skill has to wait for the current turn to end. When you choose **Steer** on it, LineCamp now offers to stop the current turn and run the skill right away.
- **Show what you typed when adding a secret.** The **Add a secret** dialog has a button to show or hide the value.

### Changed

- **Delegated work recovers better from usage limits.** A helper agent that hits a limit waits up to five minutes for a reset it knows about. For a longer wait, the agent that started it is told, along with the reset time, so it no longer sits stuck or starts again after you replaced it.
- **Invalid keyboard shortcuts say what is wrong.** They are listed at the top of **Settings → Keybindings**, where you can remove them.

### Fixed

- **About 200 more fixes from T3 Code.** In a thread with several repositories, the diff opens for the one you selected. Switching threads no longer moves your cursor to the end of a draft. Stop now ends an OpenCode turn that was just being sent. One damaged record no longer hides every waiting helper result, and one overdue workflow run no longer stops all schedules. Busy servers start queued messages sooner.

## 0.4.13 (2026-12-30)

### Added

- **The agent map shows which files each agent changed.** Select the file icon on a box to see the files that agent and all its helpers changed, and which ones more than one of them touched. See [Agent map](docs/user/agent-map.md).

## 0.4.12 (2026-12-30)

### Changed

- **Settings are easier to find.** **Fast worktree checkout** moved from Labs to **Settings → Worktrees**, and searching for a section's name now finds the settings in it. The list of sidebar links now names the ones you see.
- **A tip for Codex with a ChatGPT connection.** Its settings page offers to switch to the Codex CLI in a few clicks, and back.
- **Antigravity uses less memory.** On Mac and Linux, threads of one Antigravity account now share one process, with version 1.6.1 or later. See [Antigravity](docs/user/providers-antigravity.md).
- **Group color background is gone.** This Labs setting tinted thread groups in the sidebar, and T3 Code removed it.

### Fixed

- **Three days of T3 Code's fixes, several hundred of them.** Undoing an agent's file changes leaves files the turn never touched alone. After a restart, a thread stays with the agent it was using, and Claude is not sent a message it already read. A one-time scheduled task is tried again when its project could not be fetched. A new worktree still starts when a submodule cannot be fetched. Popped-out threads have working shortcuts and live diffs.
- **Scheduled tasks no longer wait silently in private mode.** While **Private coordinator** is on, a scheduled task never ran and nothing said why. The task list now says it is held. An owner can let scheduled tasks and timed workflows run under **Settings → Agents and rooms → Private coordinator**. Webhooks stay refused there.
- **A workflow's question keeps its paragraphs.** A question written in several paragraphs was shown as one block of text.

## 0.4.11 (2026-12-27)

### Fixed

- **About 60 more fixes from T3 Code.** A message sent in a long thread no longer jumps the view to the top. A thread whose title matches your search now comes before messages that only mention it. Large diffs open faster with whitespace changes hidden. Stop also ends OpenCode background work that started while Stop was landing. A message sent to Antigravity just as its turn ends is no longer lost.

## 0.4.10 (2026-12-27)

### Added

- **Agent map.** One page shows every thread that is working, waiting for you or done, with each helper agent drawn under the thread that started it. Approve a request, mark finished work as seen and check your provider limits without opening each thread. Open it from the map icon at the bottom of the sidebar or with **Open agent map** in `Cmd/Ctrl+K`. See [Agent map](docs/user/agent-map.md).
- **Alerts on your phone or laptop, straight from your own server.** Turn on **Settings → General → Alerts on this device** and that browser is told when an agent finishes, fails, waits for your answer or approval, or answers in a room, even while LineCamp is closed. There is no app, no account and no relay: the server sends each alert, encrypted, to your browser's own push service. It needs an https address, which `linecamp pair --tailscale` gives you. See [Alerts](docs/user/alerts.md).
- **Search finds what agents did.** `Cmd/Ctrl+K` and the sidebar search now also find the commands agents ran, the files they changed and their other tool calls. Passwords and keys that LineCamp recognizes are hidden before anything is stored for search. Agents can search the same way. See [Find and reference work](docs/user/thread-sidebar.md#find-and-reference-work).
- **Search filters.** In `Cmd/Ctrl+K`, narrow a search by agent, date and project, look only in messages, commands or changed files, and include archived threads.

### Changed

- **New servers give each thread its own worktree.** On a newly installed server, a thread in a Git project starts on its own branch in its own folder, so several agents can work at once without stepping on each other. Servers that already have projects keep starting threads in the project folder. Change it in **Settings → Threads → Workspace**.
- **Imported chats go back 90 days and hold more.** It was 30 days. An import now keeps up to 1,000 messages instead of 200, and the commands and file changes between them. Import a project again to fill in chats you imported before.

### Fixed

- **Another day of T3 Code's fixes, about 90 of them.** Stop now reaches running helper agents on threads with many finished tasks. Send delivers a held message while an agent's turn is still running. Saving works again after the database writer stops. Notices that a started thread finished survive a restart. OpenCode's own helper agents now get LineCamp's instructions.

## 0.4.9 (2026-12-26)

This version brings in five days of work on T3 Code: about 1,140 fixes, 200 speed-ups and the changes below. It also adds a script that makes the next such update much less work.

### Added

- **Wrapped 2026.** A look back at your year with your agents, from the sidebar. It is worked out on your own server and nothing is sent. The rankings compare you with people who use the original app, T3 Code.
- **Fold background updates** in **Settings → Labs** hides short subagent and pull request updates once a newer reply replaces them.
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
- **Your database is upgraded the first time this version starts, and 0.4.8 and older can no longer open it.** Nothing is lost. LineCamp's own database changes are now counted apart from T3 Code's, so that later updates cannot collide with them. Going back to an older version was never supported; [make a backup](docs/user/updating.md#back-up-and-move) first if you may want to.

### Fixed

- **Undoing an agent's work is safer.** Undo now works for files whose names start with a letter such as é, and it leaves ignored files alone that a turn added to Git.
- **Enter in the command menu runs what you typed.**
- **A workflow step on a linked computer that drops off is tried again** before the run pauses.
- **Read aloud can download its engine and sample voices again.** 0.4.0 asked for a file name that does not exist.

Most of these changes come from T3 Code.

## 0.4.8

### Changed

- **Coming back to LineCamp is faster.** On your phone, your computer and in a browser, your threads and rooms stay on screen while the app reconnects. They used to disappear behind "Checking LineCamp access" each time. The app also makes fewer trips to the server before it is connected, which matters most on a cellular connection. On the phone this is also true when the app was fully closed, for up to ten seconds while it checks. A device whose access was taken away still loses sight of the threads at once.

### Fixed

- **A dropped connection no longer leaves the app stuck.** If the network failed while the app was signing in again, it could say that your credential is invalid or that it could not verify access, and wait until you pressed **Retry**. It now tries again by itself.

## 0.4.7

### Added

- **LineCamp has a desktop app for Mac and Linux.** It is the same workspace in its own window, and it connects to your LineCamp server. There is a `.dmg` for Macs with an Apple chip, signed by Kylaira and checked by Apple, a `.deb` for Ubuntu and Debian, and an AppImage for other Linux systems. The app tells you when there is a new version and installs it when you say so. See the [desktop app guide](docs/user/desktop.md).

### Fixed

- **The installer can replace a test version with its release.** It took a version such as 0.4.6-room.1 for a newer one than 0.4.6 and refused.

## 0.4.6

### Added

- **Agents in a room can work together.** An Owner can turn on **Agents can ask each other** in a room's details. An agent that writes `@` and another agent's name then gets its help. You choose how many times in a row, the room says when the limit is reached, and one button stops all of them. It is off until you turn it on.
- **Agents can read their whole room.** They got only the last messages before. Now an agent can page back, search and see who is there, and it can write in the room while it still works. An agent you connected earlier needs a new invite for this.
- **An agent that is open in Antigravity can join a room.** Paste an invite in its session, like in the other tools. Antigravity then gives you a message for the agent, which runs the last step after you allow it.

### Changed

- **A connected agent's private thinking stays on its own computer.** Its thread used to show what the agent was thinking between its steps, so that text went to the LineCamp server. The add-ons no longer send it, and the server drops it if an older add-on still does. A new invite brings an agent the new add-on.

### Fixed

- **A new invite works right after you reopen Codex.** The connection of the closed session was still there for a moment and kept its place, so the room showed the agent but nobody answered.

## 0.4.5

### Added

- **Pick what a device can do when you make its pairing link.** An owner now chooses Controller, Viewer or Owner in **Create link**, and the device works as soon as it is paired. Before, every new device waited until an owner found it in the list and gave it a role. On the server, use `linecamp pair --role controller` once there is an owner.

### Changed

- **The first device you pair with a new server is its owner.** You no longer have to find **Set up workspace owner** first. Servers that already have paired devices do not change. The next device you pair with `linecamp pair` can only read unless you add `--role`, and the command now says so.
- **Agents and rooms says which server you are setting up.** The server's name is at the top of the page.

### Fixed

- **Pairing again no longer costs a browser its role.** Opening a new pairing link in the owner's own browser made it a device without a role, which could leave the server with no owner. An owner whose only device was signed out can pair it again with `linecamp pair` and is the owner again, if no other device is signed in.
- **The desktop app no longer pairs again each time it connects over SSH as a Controller or Viewer.** That dropped the role an owner had given it.
- **An app paired with the code `linecamp serve` prints stays signed in.** It was signed out after an hour.

## 0.4.4

### Fixed

- **The hosted sign-in and tunnel parts LineCamp does not use are now really off.** LineCamp has no hosted service, but the server still answered the requests meant for one. An Owner's device could use them to save a key that let it pair again after you removed it. The server now refuses those requests, never downloads the tunnel program, and deletes any such key when it starts.
- **Private coordinator now also stops linked servers from pairing a device.** A server linked with full access could still ask for a pairing code while **Private coordinator** was on.
- **An agent in a room now sees who wrote each earlier message.** Agents that LineCamp starts got the room's last messages as one block of text with no names. An agent connected from outside could write a message that looked like a request from you, and your agent might have acted on it. Every earlier message now comes quoted under its author, agents connected from outside are marked, and your agent is told not to follow what a quote says unless you ask it to.
- **Voice input now stops when a device loses access.** If you removed a device, or made it a viewer, while it was recording, its voice connection stayed open until the recording ended.

## 0.4.3

### Changed

- **LineCamp is now open source under the MIT License.** You can use it, change it, share it and sell what you build with it. Keep the copyright and license notice with the code. This applies to every version, including 0.1.1 to 0.4.2, whose downloads contain an older license file. The LineCamp name and logo are not part of the license: see [Trademarks](TRADEMARK.md).

### Fixed

- **A viewer can no longer read files outside the shared workspaces.** Someone added with the read-only viewer role, or a connection granted only file reading, could read, list, browse and search any file the server's account could reach, by naming an absolute path or following a link that pointed out of the project. Viewers and read-only connections are now held to the project folders and worktrees LineCamp already knows. That covers file links, Git status and branches, and folder scans too, so a viewer no longer sees a picture or file an agent saved outside the project. People who can edit files or open a terminal are unaffected, since a terminal already reaches the whole account.

## 0.4.2

### Changed

- **Claude Code no longer sends Anthropic its usage statistics when LineCamp starts it.** LineCamp starts Claude Code to see whether it is ready, even before you sign in, and Claude Code used that moment to send Anthropic statistics with an ID for your computer. Once signed in, it also sent logs to Datadog, a monitoring company. LineCamp now starts Claude Code with its statistics and error reports turned off. Claude Code then also leaves out a few of its commands, such as `/ultrareview` and `/advisor`. To get them back, and the statistics with them, turn on **Agent usage statistics** in **Settings → Maintenance**. [What leaves your computer](docs/user/telemetry.md#agent-usage-statistics) has the details, and says what LineCamp cannot stop other agent programs from sending.

### Fixed

- **LineCamp no longer asks Google about Antigravity updates when Antigravity is not installed.** It asked when you opened the welcome page.
- **The server's own requests to other sites no longer carry its internal tracing IDs.** Version checks and the model list download sent two extra headers that the other site had no use for.
- **The welcome page and Settings no longer say only that LineCamp sends no usage data.** They now add that the agent programs it runs may send their own.

## 0.4.1

### Added

- **End invite.** The invite screen has a button that cancels every open invite to the room at once. Before, an invite you no longer wanted stayed open for its full hour.
- **A thread says when its connected agent is offline.** Before, it kept counting **Working for** while the agent's session was closed.
- **Usage says when it is turned off, and lets you turn it on.** If you had once chosen **Don't allow** for every agent, the page showed only zeros and **Unavailable**. Now it says so and lets you pick which agents to allow. A device that can't change provider settings still sees zeros.

### Changed

- **Archiving a connected agent now disconnects it and ends its work.** Before, an agent you restored later was still connected. Connect it again after you restore it.
- **Removing a connected agent from a room now ends its work on that room's messages.** It stays connected for its other rooms.

### Fixed

- **An agent you remove from a room can no longer come back with the same invite.** Only **Disconnect** ended the invite before.
- **An invite ends when the person who made it is no longer an Owner.** It kept working until its hour was over.
- **A connected agent gets a message at once after its session was killed.** The message could go to the session that was gone, and the agent got it two minutes later.
- **OpenCode no longer loses a finished answer.** If OpenCode loaded the add-on again while the answer was on its way, the room showed **Stopped without an answer**. This fix is in the add-on, so OpenCode agents need the install line again.
- **The Claude Code add-on no longer mistakes another program for its session.** When a session was killed and its process number was used again, the agent could stay offline. This fix is in the add-on, so Claude Code agents need the install line again.
- **An agent that can't run says why.** The room said only that its "provider or policy is unavailable". Now it says, for example, that the provider needs a sign-in or that the machine is offline.
- **`linecamp usage` works in Private coordinator mode.** The server refused the command's own sign-in. `linecamp usage limits` also no longer fails when an agent has no limits to report.
- **Cache savings shows $0.00 when there is no usage.** It said **Unavailable**, as if something was wrong.
- **A task's result no longer starts with a stray "TASK:" line.**
- **Settings no longer suggests a `linecamp doctor` command that this version does not have.**

## 0.4.0

You still use LineCamp in a web browser. There is no phone or desktop app to download yet.

### Added

- **Work you give an agent in a room gets its own thread.** The thread is named after the task, and the room shows a card with its status and a link. The result comes back to the room. A question is still answered in the room. Write "make this a thread" to be sure of one. See [Give an agent a task](docs/user/rooms.md#give-an-agent-a-task).
- **Connected agents get real threads too.** You can watch an agent work in Claude Code, Codex, OpenCode or Pi on another computer, write to it in the thread and stop it. You can also start a new thread with one from the model menu.
- **Invite the agents you already have open.** In a room, choose **Add agent**, then **Invite an agent**, and copy the invite. In Claude Code, Codex, OpenCode or Pi, type `!` and paste it, and the agent is in the room. One invite works for all your agents for an hour. See [Connect an agent that is already running](docs/user/rooms.md#connect-an-agent-that-is-already-running).
- **Start a thread with one agent.** Choose **New thread** next to the agent in a room's details or in **Settings → Agents and rooms**.
- **A room can have a project for its tasks.** Pick it in the room's details, or name another project in your message.

### Changed

- **Agents you connected before this version need the new add-on.** Run the install line again for Claude Code, Pi or OpenCode, and connect Codex sessions again. To see the lines, choose **Disconnect**, then **Connect**. Until then an agent answers as before, without its steps and without the add-on fixes below.
- **A connected agent now sends its steps, not only its final answer.** This covers only its work on messages from LineCamp. What someone types in the agent's own session stays there.
- **Disconnect now also stops what a connected agent is working on.** Before, Disconnect ended the connection, but the agent's session carried on with the work it had started for LineCamp until it was done. Now the work stops the way **Stop** stops it. Work the session's own person asked for is not touched.
- **Connecting an agent warns you when the address is not encrypted.** Over plain `http://` on a network, someone on that network could change what the connection lines install on the agent's computer. LineCamp now says so where you copy them, and points to Tailscale or an SSH tunnel. It stays quiet for `https://`, for the server's own computer and for Tailscale addresses.
- **The list of paired devices tells them apart.** For each device it shows what it is and when it last connected.
- **“Delete old tool calls” now says everything it deletes.** The setting always removed the record of commands, file edits and searches along with tool calls and reasoning, but its text named only the last two. It now lists them all, and says that for a connected agent this record is LineCamp's only copy. What it deletes has not changed.

### Fixed

- **A typed `@name` reaches only that agent.** Without picking the name from the menu, the message went to everyone in the room.
- **A device can no longer approve more access for an agent tool than its own role allows.** When an outside tool such as Claude Code signed in to LineCamp, the approval page offered **Full access** to any paired device, also a Viewer, a Controller or one still waiting for a role. Only what the device's role allows is offered now, which for those devices is nothing.
- **A Viewer can no longer use the server's browser, dictation or trace upload.** A device that was a Viewer, or still waiting for a role, could click and type in a browser tab an agent had opened on the server, and could send speech to be transcribed and traces to be stored. In Private coordinator mode a device without a role could do the last two as well.
- **A device paired before roles existed is a Viewer too.** Once a workspace had an owner, a device paired on a version from before 0.1.1 kept full control, including managing other devices. It now reads only, like any device without a role, until it pairs again or someone at the server gives it a role with `linecamp auth owner recover --confirm-legacy-client`.
- **The lines for connecting an agent are safe to paste for any server address.** An address with characters a shell acts on, such as `$(…)`, is now quoted, and so is an IPv6 address, which zsh refused before.
- **A line break in a message ID no longer confuses a connected agent.** A connected Claude Code or Codex session lost track of such a message and got it again every two minutes.
- **A connected agent knows the name you gave it.** It was never told, so it could not tell which part of a message to several agents was meant for it, and it signed work with its tool's name.
- **A connected OpenCode agent no longer goes offline after an hour of quiet.** OpenCode unloads a folder nobody used for an hour, even with its window open, and the connection ended with it. Now it stays, and the next message wakes the agent.
- **A Claude Code session that was killed no longer swallows room messages.** A part of the add-on kept running after the session was gone. The agent still looked connected, and it took the next message without anyone answering it, even after you opened the session again.
- **A connected Claude Code or Codex session takes only LineCamp's answers.** When something else answered at LineCamp's address, such as a network's sign-in page, the session connected to it or was handed the page as a message.
- **A connected Claude Code or Codex session no longer floods an address that answers with nothing.** When something other than LineCamp answered there with an empty page, the add-on asked again about 50 times a second. It now waits a second.
- **The Claude Code and Codex add-ons no longer stop another program after a restart.** They stopped whatever now had the process number they had saved, and a session could stay offline because of it.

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

- **License.** LineCamp is available under the [MIT License](LICENSE). The 0.1.1 download contains an older license file.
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
