# Workspace rooms

Rooms have a sidebar entry on web/Electron, React Native and Nitro. A server advertises the optional `rooms` capability; older servers do not mount room controls. Claim/bind owner access through the existing Agents page before using rooms.

`Rooms` owns storage and authorization. Every method checks the live exact workspace session, device role and ordinary read/operate scopes, inside a SQLite transaction, and checks again before returning/committing. Inputs never specify an author or an owner. WebSocket handlers only forward the authenticated session and typed input. Ordinary text posts have no workflow/provider dependency. Explicit member IDs on a post accept a durable room conversation workflow.

Migration180 stores rooms, member references to existing agent profiles and immutable plain-text messages. Create IDs and message IDs are client-generated retry identities. Replaying the same canonical payload returns the original record; changed content under the same ID fails. Replies must target a message in the same room. Archive prevents new posts/additions; reopen restores them. Removing members and archiving preserve history. Archived profiles cannot be added. Limits: 200-character titles, 16,000-character messages, 128-character IDs, 100 members, 100 rooms per list page and 50 messages per history page.

History uses a monotonic sequence cursor, so reconnect/retry cannot shift page boundaries or duplicate records. The UI shows bounded pages, has explicit refresh/first/next controls and jumps to the accepted message after posting. Lists include archived rooms so reopening is always reachable. There are no attachments or invitations. Mentions are explicit member IDs; text alone never starts work. Agent replies derive only from accepted room workflow steps.

## Assignment boundary

Assignments are a separate service. Acceptance must persist an immutable `roomId` on its receipt and check room owner, non-archived state and profile membership in the same transaction. Its workflow association must be durable. Completed results must derive from that assignment identity and actual workflow state; never pass arbitrary agent output through `rooms.post`. Removing a member or archiving must not erase or silently cancel accepted work.

The room conversation is the mount point for each client's assignment panel, accepting `environmentId`, `roomId` and current member IDs. The assignment panel shares the verified task form with standalone profiles and links accepted receipts to workflow history/status/cancellation. Assignment creation requires an enabled coordinator. Coordinator integration and a real-client qualification pass are required before private deployment; these unit/service checks do not qualify deployment.

## Verification

`Rooms.test.ts` uses migrated in-memory SQLite and real owner/session services. It exercises concurrent replay, changed-payload conflict, cross-room replies, archive/reopen, membership removal, cursor continuation on a second bound session, read-only RPC scope denial, forged scope denial and owner unbinding. `rooms.test.ts` in client-runtime guards ambiguous retry identity. Run the existing RPC authorization suite alongside these files. Translation catalogs cover all supported web locales.

## Client authority and reconnect lifecycle

The room controller owns bounded in-memory data and uncertain create/post IDs, keyed by atom registry and environment. A retained runtime atom survives view remounts; its finalizer releases subscriptions and clears state when the registry ends. No room text is persisted to device storage or cached in query atoms. The access stream reports only the caller’s exact session and binding revision, then null when the existing owner watcher invalidates it, including when coordinator enforcement is off. Confirmed session loss/environment removal clears state. Transport checking masks the view while retaining uncertain IDs. Changed session/binding clears it before admitting fresh data. A monotonically increasing local epoch drops responses that arrive after clearing. Explicit Refresh resubscribes after rebind; no polling is used. Refresh includes profiles, list, detail and history.

SQLite controller tests cover lost committed create/post responses and duplicate-free retry across detached listeners/checking, second-device unbinding and late detail discard. The real atom-registry bridge test covers unmount/remount identity, registry/environment isolation, null invalidation, rebind refresh, stale access after ended connection and registry disposal. These are controller/runtime proofs, not a rendered React or native bootstrap test; integrated UI qualification remains required.

Named assignments are accepted only by an exact bound owner session with orchestration and terminal operation scopes. MCP assignment acceptance explicitly requires owner approval in the UI: neither external MCP access nor provider credentials authorize a new host verifier. Future delegated acceptance needs a separately reviewed immutable parent grant; ordinary text never executes. Explicit room mentions use a separate guarded conversation receipt and cannot start a verified assignment.

Assignment completion entries are server-authored from the immutable assignment association and the workflow terminal transaction. LineCamp migration 9 backfills only terminal associated runs and preserves ordinary messages. Each assignment has one deterministic event ID, whose opaque namespace makes it longer than the 128-character caller message-ID limit; even historical caller IDs cannot preclaim an event. Ordinary IDs beginning with `assignment-result:` retain normal replay behavior. Events share the existing message sequence and pagination and link to the authoritative workflow result. Completed verification displays its recorded passed/failed verdict; cancellation and other terminal states keep their own status. No provider reply becomes a completion event.

The client tracks owner authority changes separately from room content generations. Posting or creating a room preserves uncertain assignment request identities and history; owner loss or session/binding change clears them and fences late responses.

## Live agents

A live agent is an agent profile whose answers come from a session someone already has open, instead of a thread this server starts. `liveAgents/LiveAgents.ts` owns the one-time code, the token (both stored as hashes), and one delivery row per message and agent. `Rooms.post` inserts deliveries in the message transaction; the agent's side only ever calls `join`, `poll` and `report` under `/api/live-agents`, so it needs no open port. A poll waits up to 25 seconds, and it is also the sign of life behind Online and Offline. A busy agent polls with `busy`, which claims nothing. A claimed message that is never confirmed is handed out again after two minutes; one that was confirmed and then forgotten becomes failed at the next idle poll.

`liveAgents/addons` holds what the agent's computer downloads: JavaScript for Pi and OpenCode, and POSIX shell for Codex, Antigravity and Claude Code, which can't count on Node. The shell scripts send forms and ask for `text/plain`, because a shell can't safely write or read JSON, and hand over the tool's own JSON record for the server to read the answer from. Rules that every add-on keeps:

- One message at a time per session, and one listener per connection. Claude Code can start the same background hook twice.
- The answer is matched by the message number in the first line of the prompt, never by "the last thing the agent said".
- If the session's own person wrote in the same turn, report `failed` without text and send no more steps. Their work must not reach the room or a thread.
- Steps go to `activity`, whose answer says whether someone pressed Stop. The shell add-ons send new lines of the tool's own session file, and `toolLog.ts` reads the steps from them.
- A permission question goes to `permission`, which holds the request until someone answers. The add-on repeats it with the same key for as long as the tool still asks, so it lives in memory only: a restart brings it back, and silence means it was answered in the session. A question that yes or no can't answer is sent as `elsewhere`, because a card without buttons still beats an agent that waits unseen. Questions about the work of the session's own person are never sent.
- What an agent only thought never leaves its computer, not even for the server to drop. `activity` still drops it, for add-ons from 0.4.5 and before.

OpenCode runs subagents in the background: the agent answers, its run ends, and the subagent can still ask for permission or bring a result. The OpenCode add-on therefore keeps a message open until the subagents it started have reported, and lets go early when another message waits (`next` in a poll), whose turn then watches the same subagents.

Codex has no add-on. Its service repeats open approvals to every client that joins the session, so the listener joins when the session's file stops growing, and joins again to answer. The service numbers a question differently for each client, hence the item id as its key.

Antigravity has no hook in an open session, but it gives each command of its agent a sender (`agentapi send-message`) with a key for that conversation. The listener inherits both and never writes the key to disk. A message sent during a turn joins that turn, so it waits for the log to show that the last turn is over. A turn that is interrupted before its first word leaves nothing in the log, hence the ten minutes of silence in `turn_over`.

`LiveAgent.tool` is a closed list in apps up to 0.4.5, which refuse the whole snapshot over a name they don't know. A new tool is therefore listed as `other`, with its name in `toolName`.

The provider driver `live` makes these agents ordinary threads. `LiveAgentThreads` opens a thread once a delivery is a task, and `LiveAgentAdapter` replays the steps `LiveAgentTurns` holds for it. A thread's run and the room's delivery are the same row, so an answer is never asked for twice. Only people can start a turn on this driver.

`shellAddons.test.ts` and `addons.test.ts` run the downloaded files. They stand in for the tools, so a change here also needs a pass with the real ones. The phone apps show live agents as members and get their answers; connecting one is on web and desktop only until the phone apps are released.

## Room tasks

`rooms/roomTask.ts` has the one rule every agent gets: start with `TASK: name` when a message asks for work. The agent's first words decide, so a room message costs no extra model call. For an agent this server runs, the reply step ends with that line and a second step starts the named thread with no time limit. Migration 186 and `isRoomTaskSql` repeat the parser in SQL, so the three change together. Migration 187 has another copy in its triggers. A connected agent keeps working on the same message, and one that is still busy after a minute becomes a task named after the message. Run the [room-tasks eval](../../evals/room-tasks/) after changing the rule or either prompt.

## Agents asking each other

`rooms/RoomHandoffs.ts` passes an agent's message on to the agents it names. LineCamp-run agents answer through SQL triggers and connected ones through `LiveAgents.report`, so it works from what is stored: it reads agent messages whose `handoff` is null, in rooms where `agent_handoffs` is above 0, and stores the outcome in the same transaction as the deliveries or the run. A restart neither loses nor repeats one. `LiveAgentChanges` wakes it, and it looks every 15 seconds in any case.

- A person's message is the root of a chain (`chain_id`). `chain_hop` counts how often it was passed on, against the room's limit. The 12 answers per root bound a chain that fans out. **Continue** adds a round to the root, and **Stop** marks the root, so an answer that comes in late starts nothing.
- `roomMentions.ts` in `packages/shared` finds the names, for people and agents alike. Names in code and in quotes do not count, because agents quote each other.
- What an agent asks never counts as a person's turn: the prompt says who wrote it and quotes it (`agentRequest`), and the thread it starts is created by `system`.
- Turning it on skips what agents said before (`agent_handoffs_after`).

`rooms/agentRoom.ts` is what an agent can do in a room by itself: read it, and write in it while it works on one of its messages. LineCamp-run agents use the MCP tools `lc_room_read` and `lc_room_post`, and the thread says which agent is calling. A connected agent runs `curl -K FILE`. Its add-on writes that file with the address and the token, and names it in each poll, so an older add-on is never told of a command it can't run.

## Room conversations

A mention post commits its owner-authored message, immutable recipient snapshots, and workflow association together before dispatch. A lost response replays that acceptance. Each recipient uses a fresh normal provider thread in the accepted host’s managed scratch project; removing a member or archiving the room preserves accepted work. Current profile policy is enforced at dispatch, not before replaying journaled steps.

Room history projects workflow status and started thread IDs on the original message so approval-required work remains reachable. Each completed agent step inserts its answer transactionally; cancellation of another recipient preserves completed answers. Terminal workflows fill remaining outcomes once. Remote steps use the existing peer link with narrowed modes, retain their environment in room thread references, and never receive local human provenance. Remote conversation readiness does not enable remote verified assignments. Ambiguous launches and unreadable remote results remain recoverable rather than being treated as terminal provider failures. Provider text never re-enters `Rooms.post`. Only [agents asking each other](#agents-asking-each-other) can make a reply start another agent. Prompts quote earlier room messages line by line under their author (`roomBackground.ts`), because a connected agent chooses its own words and name. The `roomMentions` capability distinguishes these semantics from older plain-text servers.
