# Outside agents

Connect external agents (Claude Code or Codex in your terminal, ChatGPT, or any OAuth-capable MCP client) to your LineCamp environment over MCP to read projects/threads, launch and message threads, and monitor events.

## Quick setup

Open the command palette (`Cmd/Ctrl+K`) and run **Use LineCamp in another app (MCP)** (or open **Settings → Sharing & access**), pick your app, and follow the prompts.

- If **Private coordinator** is on, the server refuses every outside agent on this page, and `linecamp thread` too. Agents you [connect to a room](./rooms.md#connect-an-agent-that-is-already-running) still work.
- To also reach other machines through the same connection, [link them](./remote-access.md#link-another-environment).
- On a headless host, run `linecamp mcp url` to print the running server's MCP endpoint.
- To copy the raw MCP endpoint (`https://<environment-address>/mcp`) of the machine you are on, use **MCP URL** in **Settings → Sharing & access**: it is a `localhost` or `https://` address. For a saved remote environment, open its menu in **Settings → Environments → Copy MCP URL**. OAuth requires `https://` or `localhost` (plain `http://` LAN/Tailscale addresses cannot complete OAuth).

### Connect a client

- **Claude Code**:
  ```sh
  claude mcp add --transport http linecamp https://<environment-address>/mcp
  claude mcp login linecamp   # add --no-browser on headless hosts
  ```
- **Codex**:
  ```sh
  codex mcp add linecamp --url https://<environment-address>/mcp
  codex mcp login linecamp    # add --no-browser on headless hosts
  ```
- **Other OAuth MCP clients**: Add a custom remote MCP server pointing to `https://<environment-address>/mcp` with **OAuth** authentication (no client ID or secret needed). Cloud assistants, such as ChatGPT on the web, can only connect if your server has a public HTTPS address. LineCamp does not provide one.

## Approve access and permissions

The first time an outside agent connects, approve its sign-in page (in a browser that is already signed in, or with a one-time pairing code from **Settings → Sharing & access** / `linecamp auth pairing create`).

A pairing code can approve any of these levels, also when the device it was meant for would only become a Viewer. Give one only to someone you trust with that, or choose **Get code** under **Use LineCamp in another app (MCP)**, which makes a code for one level.

- **Read only**: Inspect projects, threads, providers, and models.
- **Supervised → Full access**: Also launch, message, and stop threads up to the granted permission mode. Managing [workflow runs](./workflows.md) or using approval-skipping agent modes requires **Full access** (or your policy's maximum mode).
- Sign-ins last **30 days**; revoke anytime in **Settings → Sharing & access**.

## Available tools and limits

Tools that act as a running thread (`delegate_task`, `create_threads`, `request_secret`, `html_render`, `preview_*`, `device_*`, `lc_worktree_handoff`) only work for agents running **inside** LineCamp.

- Use `lc_thread_launch` + `lc_thread_wait` / `lc_thread_read` to run and follow work.
- LineCamp can't wake an outside agent when a run ends. The launch reply tells the agent how to wait for the run and any work it delegated. If you only want the thread started, or want the agent to stop waiting after a set time, say so.
- If a launch reply is lost, call `lc_thread_list` from the same session with the original `clientRequestId`, project and environment. Use `allProjects: true` for Scratch. An empty list can mean the launch is still in flight. Retrying `lc_thread_launch` can start work if the first request never arrived.
- Pass `projectId` or `threadId` explicitly (or `allProjects: true` on `lc_thread_list`).
- **MCP Events (`io.modelcontextprotocol/events`)**: Bots can poll, stream, or subscribe via HTTPS webhooks (up to 1-hour leases; latest 1,000 milestones buffered in memory) for turn, approval, guest, PR watch, and workflow events. For local webhook testing, set `LINECAMP_MCP_WEBHOOK_ALLOWED_HOSTS=localhost,127.0.0.1` on the server.

## Host scripts (`linecamp thread`)

On the server machine itself, drive threads directly without OAuth:

```sh
id=$(linecamp thread start . "Find why the tests are slow")
linecamp thread send "$id" "Now fix it" --wait
linecamp thread send "$id" "Start over: review the diff" --fresh
linecamp thread show "$id"
linecamp thread configure "$id" --provider codex --model gpt-5.5
linecamp thread settle "$id"
linecamp thread list
```

- Pass `--worktree <base-branch>`, `--title` / `--generate-title`, `--provider <id> --model <slug>`, `--option id=value` (e.g. `reasoningEffort=high` for Codex, `effort=high` for Claude), or `-` to read the prompt from stdin.
- Without `--worktree`, a thread starts where the project's new threads do by default. Pass `--local` to start it in the project folder even when that default is a new worktree.
- `--wait` prints the reply and exits `1` on failure/stop or `2` when waiting for user input. Add `--json` for structured output including the thread ID.
- `linecamp thread configure` prints a thread's provider and model. With `--provider` and `--model` (and `--option`), it saves them right away, as the `lc_thread_configure` tool does. A running turn keeps its model, and the next turn uses the new one. A running turn blocks a provider change.
- To start a fresh provider session in the same thread, pass `--fresh` to `linecamp thread send`. The composer's `/clear` does not work here: `linecamp thread send` passes it to the provider as ordinary message text.
- `linecamp thread list` shows a thread that asked a question as `needs input`. `linecamp thread send` answers that question instead of queuing a new turn. With `--fresh` it exits with an error until the question is answered.
- `linecamp thread settle` moves a finished thread out of the active list, as Settle does in the app. A new message brings it back, or run `linecamp thread unsettle`.
- `linecamp thread show --json` gives each message `createdBy` (`user`, `agent`, or `system`), `creationSource`, and `senderThreadId`. `creationSource` records how the message reached the thread (`web`, `mobile`, `mcp`, `provider`, or `server`). For messages sent from the composer, the web and desktop apps use `web` and the mobile app uses `mobile`. The Nitro mobile trial uses `mobile` for new chats and `web` for follow-ups. `mcp` covers sends from another thread, an outside agent, or a `linecamp thread` command. A person's answer to an agent's question can have `creationSource` set to `server`. A `null` `createdBy` or `creationSource` means that detail is unknown. A `null` `senderThreadId` means no thread on this machine is recorded as the sender. A sender on a linked machine is not shown.
