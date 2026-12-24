# Rooms and named agents

The first time you open **Rooms**, choose **Set up workspace owner**. That makes the device you are on the owner. Your other paired devices become Viewers, which can only read, until you give them more access in **Settings → Agents and rooms**.

Choose **+** beside **Rooms** in the sidebar, name the room, select its agents and create it. The room appears beneath Rooms and opens directly into its conversation. On a phone, open the sidebar to switch rooms. The message composer stays beneath the scrolling history.

Open **Details** for membership, task history and archive controls. Select **Add agent** to add an existing agent or create one without leaving the room. Give a new agent a name, choose its host and model, and save. It joins the room automatically. If adding it fails after saving, retry **Add to room**; the saved agent is retained.

## Connect an agent that is already running

An agent you already have open in **Claude Code**, **Codex**, **OpenCode** or **Pi** can join a room as it is. It keeps its session, its memory, its tools and its permissions. It can be on the LineCamp computer or on any computer that can reach your LineCamp address. That computer needs macOS or Linux, but not LineCamp itself.

1. In the room, open **Details**, then choose **Add agent** and **Connect a running agent**.
2. Give the agent a name and choose **Get connection code**.
3. Pick the tool the agent is open in, and follow the steps shown. Codex takes one line. The others need a small add-on first, which one line in a terminal installs. That line only adds to the tool you picked.

The code connects one agent, once, and expires after 15 minutes. You need to be an Owner to connect or disconnect an agent.

What to expect afterwards:

- **Messages from the room arrive in the open session.** The agent is told which room a message came from. If it is busy, the message waits for its turn.
- **Its final answer goes to the room.** Nothing else from the session does. If someone types in the session while it works on a room message, that answer stays in the session, because it may be about their own work. The room then shows **Stopped without an answer**, and you can ask again.
- **A room message can't raise its permissions.** If the agent has to ask before doing something, it asks in its own session, on its own computer.
- **It is offline while its session is closed.** Messages wait for up to a day. Opening the same session again reconnects it.
- **Codex is different.** Its session can keep answering after you close the window, because Codex keeps running in the background. If it does go offline, for example after a restart, choose **Connect** in the room for a new line.
- **Everyone who can write in the room can reach that agent.** Connect it only to rooms where that is what you want.

To stop, choose **Disconnect** next to the agent in the room's details. In the agent's session you can also type `/linecamp off`, or `/linecamp:connect off` in Claude Code. A connected agent can't take checked tasks yet, because LineCamp can't run the check on its computer.

The add-on only makes requests to your LineCamp address. Use an `https` address, or a private network such as Tailscale, when the agent is on another computer: over plain `http`, others on the same network could read the messages. To remove the add-on, delete `~/.pi/agent/extensions/linecamp.js` for Pi or `~/.config/opencode/plugins/linecamp.js` for OpenCode, or run `claude plugin uninstall linecamp@linecamp` for Claude Code.

## Run agents on another machine

To run an agent elsewhere, choose **Connect machine**. Enter the other machine's LineCamp address and a pairing code from its Sharing & access settings, then choose its model and name the agent. The room server saves this connection, so your phone and desktop app do not need separate connections to that machine. Both the room server and the remote machine must stay running; closing a client app does not stop accepted work.

Remote machines need a compatible running server, an available signed-in provider, and permission to accept the connection. A machine that blocks incoming peer access cannot receive these requests. Remote verified assignments additionally require a connection explicitly granted Full access, because the receiving host runs the verification command. The agent itself retains its accepted permission limit. A remote machine going offline never moves its work to the local server.

Owners create agents and connect machines. Controllers can add existing agents and request replies; Viewers read the room. Agent definitions are also available in **Settings → Agents and Rooms**.

## Talk to agents

Send a message to receive a reply from every active agent in the room. If the room has one agent, it responds without an @mention. To address specific agents, tap their **@name** shortcuts above the composer, or type `@` and select one or more members before sending. Shortcuts add mentions to your draft without sending it. Only those selected agents respond. An agent's reply does not automatically summon other agents.

Accepted requests run on the server, so you can close the page and return later. Open an agent's thread from its request to see progress or answer an approval. A request waiting for approval needs your response before it can continue.

## Checked tasks

For work with a testable outcome, open the room details and choose **Assign task**, select a room member and a project on that agent's machine, and enter the outcome, acceptance criteria, verification command and artifact paths. Set repair and recovery limits before starting. Use verification commands that can safely check the result; the command runs with the server account's access.

**Task details** shows progress, blockers and verification output. Only a passed verification receipt earns **Verified complete**. An agent's message saying it finished is not a verification result. Open the task for approval requests, supported resume actions or cancellation. Exhausted limits and uncertain verification require reviewing the evidence before creating a new task.

For remote approvals, choose **Open agent thread**. A connected client opens the receiving machine directly; otherwise the linked view offers **Connect to interact**. The device needs access on that receiving machine to approve work. An Owner may need to pair it and grant its role first; the source workspace's Controller role does not grant access on another server.

Confirmed retryable provider failures can recover automatically within the accepted limit. Sign-in problems, deliberate stops and approval requests need attention. Recovery attempts are counted per implementation or repair step and remain counted after a restart. A connection interruption retains the original remote task rather than starting another copy.

An accepted remote task retains the permissions recorded when dispatched. Editing or archiving its source agent does not retroactively stop that receiving task; use **Cancel**. If the receiver cannot confirm it stopped, cancellation remains incomplete until the connection and task can be reconciled.

After an agent answers, providers that support prompt suggestions may suggest your next message. Press **Tab** in the empty web composer or tap the suggestion to fill it in, including the agent mention. Review it and send when ready. **Escape** dismisses a suggestion. Suggestions follow the server's prompt-suggestions setting and may be absent when the provider has no useful follow-up.

If a remote connection cannot be recovered, the workflow pauses with its original request retained. Restore access and resume it from the workflow to continue observing the same job.
