# Rooms and named agents

The first time you open **Rooms**, choose **Set up workspace owner**. That makes the device you are on the owner. Your other paired devices become Viewers, which can only read, until you give them more access in **Settings → Agents and rooms**.

Choose **+** beside **Rooms** in the sidebar, name the room, select its agents and create it. The room appears beneath Rooms and opens directly into its conversation. On a phone, open the sidebar to switch rooms. The message composer stays beneath the scrolling history.

Open **Details** for membership, task history and archive controls. Select **Add agent** to add an existing agent or create one without leaving the room. Give a new agent a name, choose its host and model, and save. It joins the room automatically. If adding it fails after saving, retry **Add to room**; the saved agent is retained.

To run an agent elsewhere, choose **Connect machine**. Enter the other machine's LineCamp address and a pairing code from its Sharing & access settings, then choose its model and name the agent. The room server saves this connection, so your phone and desktop app do not need separate connections to that machine. Both the room server and the remote machine must stay running; closing a client app does not stop accepted work.

Remote machines need a compatible running server, an available signed-in provider, and permission to accept the connection. A machine that blocks incoming peer access cannot receive these requests. Remote verified assignments additionally require a connection explicitly granted Full access, because the receiving host runs the verification command. The agent itself retains its accepted permission limit. A remote machine going offline never moves its work to the local server.

Owners create agents and connect machines. Controllers can add existing agents and request replies; Viewers read the room. Agent definitions are also available in **Settings → Agents and Rooms**.

Send a message to receive a reply from every active agent in the room. If the room has one agent, it responds without an @mention. To address specific agents, tap their **@name** shortcuts above the composer, or type `@` and select one or more members before sending. Shortcuts add mentions to your draft without sending it. Only those selected agents respond. An agent's reply does not automatically summon other agents.

Accepted requests run on the server, so you can close the page and return later. Open an agent's thread from its request to see progress or answer an approval. A request waiting for approval needs your response before it can continue.

For work with a testable outcome, open the room details and choose **Assign task**, select a room member and a project on that agent's machine, and enter the outcome, acceptance criteria, verification command and artifact paths. Set repair and recovery limits before starting. Use verification commands that can safely check the result; the command runs with the server account's access.

**Task details** shows progress, blockers and verification output. Only a passed verification receipt earns **Verified complete**. An agent's message saying it finished is not a verification result. Open the task for approval requests, supported resume actions or cancellation. Exhausted limits and uncertain verification require reviewing the evidence before creating a new task.

For remote approvals, choose **Open agent thread**. A connected client opens the receiving machine directly; otherwise the linked view offers **Connect to interact**. The device needs access on that receiving machine to approve work. An Owner may need to pair it and grant its role first; the source workspace's Controller role does not grant access on another server.

Confirmed retryable provider failures can recover automatically within the accepted limit. Sign-in problems, deliberate stops and approval requests need attention. Recovery attempts are counted per implementation or repair step and remain counted after a restart. A connection interruption retains the original remote task rather than starting another copy.

An accepted remote task retains the permissions recorded when dispatched. Editing or archiving its source agent does not retroactively stop that receiving task; use **Cancel**. If the receiver cannot confirm it stopped, cancellation remains incomplete until the connection and task can be reconciled.

After an agent answers, providers that support prompt suggestions may suggest your next message. Press **Tab** in the empty web composer or tap the suggestion to fill it in, including the agent mention. Review it and send when ready. **Escape** dismisses a suggestion. Suggestions follow the server's prompt-suggestions setting and may be absent when the provider has no useful follow-up.

If a remote connection cannot be recovered, the workflow pauses with its original request retained. Restore access and resume it from the workflow to continue observing the same job.
