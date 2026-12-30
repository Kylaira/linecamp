# LineCamp user guide

LineCamp runs on your own Linux computer and drives the coding agents you have there, such as Claude Code and Codex. You use it from a web browser, on that computer or on any other device.

On Linux you can also use the [desktop app](./desktop.md). Some pages mention a Mac, Windows or phone app. This release has none of those: use the web page there.

![Browsers connect to the LineCamp server on your computer, which drives the coding agents installed there; agents talk directly to your provider](./images/how-it-works.svg)

## The main ideas

- **Server**: Runs on the computer that has your code and your agents. The settings pages call it an _environment_.
- **Provider**: A coding agent program you have installed and signed in to. LineCamp does not come with one.
- **Project**: A folder on the server, usually a Git repository. You can also start a thread [without a project](./thread-sidebar.md#start-without-a-project).
- **Thread**: One task and its conversation. Choose **New worktree** to give it its own copy of the code, so several agents can work at once.
- **Room**: A shared chat where you mention [named agents](./rooms.md) and give them work. They can also [ask each other](./rooms.md#let-agents-work-together), if you allow it.
- **Permission mode**: Decides whether an agent asks before it acts. See [Permission modes](./permission-modes.md).

## Start here

1. [Install LineCamp](./install.md) on the computer where your agents will work.
2. Run `linecamp pair` there and open the link.
3. Set up an agent on the [Welcome page](./welcome-page.md).
4. Add a project and start a thread.
5. To use it from your phone, see [Remote access](./remote-access.md).

The server has to stay on and awake while agents work.

### Getting started

- [Install LineCamp](./install.md): Install, set up agents, and remove it.
- [Welcome page](./welcome-page.md): First-run setup and importing existing Claude, Codex, and Pi sessions.
- [FAQ](./faq.md): Common questions on pricing, subscriptions, privacy, limits, and troubleshooting.

### Everyday workflow

- [Rooms and named agents](./rooms.md): Agents in one chat, on several machines, working together, with checked tasks.
- [Agent map](./agent-map.md): See which agents are working, waiting for you or done, and approve requests from one page.
- [Working with threads](./thread-sidebar.md): Starting threads, scratch threads, pinning, settling, snoozing, archiving, and side chats.
- [Messages and context](./composer.md): Composer formatting, attachments, queueing/steering, `@` threads/models, `#` PRs, `/goal`, stash, and rewind.
- [Permission modes](./permission-modes.md): Supervised, Auto-accept edits, Auto, Full access, push-hook prompts, and provider differences.
- [Diffs and workspace files](./diffs.md): Turn diffs, branch comparisons, commits view, file editor, and inline review comments.
- [Source control](./source-control.md): GitHub, GitLab, Forgejo/Gitea, Bitbucket (Cloud and Data Center), Azure DevOps, GitCafe, Cursor Origin, Linear and Jira issues, PR review guides, stacks, and PR watching.
- [Activity log](./activity-log.md): Inspecting tool calls, hiding work logs / Zen mode, and screen reader announcements.
- [Subagents and delegation](./subagents.md): Parallel delegated and provider-native subagents.
- [Context in portable handoffs](./portable-handoffs.md): How conversation context transfers across provider switches and forks.
- [Files in question answers](./question-attachments.md): Attaching files and images when answering agent questions.
- [Terminal](./terminal.md): Integrated host terminals, scrollback limits, custom shells, and fish config.

### Workspace tools & media

- [Built-in browser](./browser.md): Preview tabs, profiles, viewports, element picker, annotations, recordings, and agent browser access.
- [Devices](./devices.md): Live iOS Simulators, Android Emulators, physical Android devices, SSH device hosts, and Simlock pools.
- [Visual replies and MCP apps](./html-renders.md): Inline HTML charts/diagrams/mockups and interactive MCP Apps.
- [Voice input](./voice-input.md): On-device, environment, and cloud speech-to-text dictation and transcript cleanup.
- [Prompt links](./prompt-links.md): Shareable prefilled draft links and thread links.

### Projects, automation & customization

- [Settings and project overrides](./project-settings.md): Scope inheritance, pinning/archiving projects, worktree cleanup, scheduled tasks, and webhooks.
- [Project configuration (`linecamp.json`) and actions](./lc-json.md): Checked-in repo config, setup/dev/settle scripts, and schema reference.
- [Projects with several repositories](./multi-repo-projects.md): Multi-repo folders, external folders, submodules, and custom worktree layouts.
- [Workflows](./workflows.md): Durable multi-stage TypeScript workflows (Labs) with schedules, webhooks, and approvals.
- [Stop rules for agents that work at night](./agent-stop-rules.md): Rules to copy, so an unattended agent knows when not to publish.
- [Text generation models](./text-generation.md): Fast/cheap API models for titles, commits, PR descriptions, and voice cleanup.
- [MCP servers and skills](./tools.md): Adding MCP servers to agent sessions and hiding skills, in `settings.json`.
- [Appearance and themes](./appearance.md): Built-in themes, custom palettes/CSS, background images, LaTeX math, and environment themes.
- [Keybindings](./keybindings.md): Shortcuts, `keybindings.json` syntax, `when` conditions, and hardware keyboards.
- [Keyboard focus](./keyboard-focus.md): Full keyboard workspace navigation (`F6`, sidebar, and settings).

### Providers

- [Codex](./providers-codex.md): ChatGPT sign-in, multiple CLI accounts, image generation, async questions, Daybreak.
- [Claude](./providers-claude.md): Multi-account `CLAUDE_CONFIG_DIR`, idle compaction, skills, MCP OAuth, Claude in Chrome, OpenRouter.
- [Grok Build](./providers-grok.md): SDK sign-in, existing threads, MCP/plugins, and permissions.
- [Antigravity](./providers-antigravity.md): Managed runtime, Google/Vertex sign-in methods, skills, and quotas.
- [OpenCode](./providers-opencode.md): OpenCode 1.x/2.x, local vs. external servers, compaction, and approvals.
- [Kiro](./providers-kiro.md): Kiro CLI V3, custom agents, and permissions.
- [Pi](./providers-pi.md): Pi setup, extensions, thinking/speed tiers, and folder trust.
- [Muse Code](./providers-muse.md): Muse CLI, `META_API_KEY`, and limitations.
- [fx](./providers-fx.md): fx backends, effort, skills, and permissions.
- [GitHub Copilot](./providers-copilot.md): Copilot CLI sign-in, context window, permissions, and moving from ACP.
- [ACP providers](./providers-acp.md): ACP Registry agents and local ACP commands.

### Other devices and integrations

- [Remote access](./remote-access.md): Phones and other computers, Tailscale, your network, and linked servers.
- [Alerts](./alerts.md): Be told on your phone or laptop when an agent finishes or needs you, while LineCamp is closed.
- [Outside agents](./outside-agents.md): Connecting Claude Code, Codex, ChatGPT, or bots to LineCamp over MCP, plus `linecamp thread` host scripting.
- [Secrets](./secrets.md): 1Password CLI references and private in-thread agent secret cards.
- [1Password service account](./secrets-1password-service-account.md): Headless 1Password setup with a service account token.
- [1Password Connect](./secrets-1password-connect.md): Headless 1Password setup with a Connect server.

### Running the server

- [The background service](./background-service.md): Status, settings and memory protection.
- [Updating](./updating.md): Update the server and your agents.
- [Command reference](./cli.md): The `linecamp` command.
- [What leaves your computer](./telemetry.md): Privacy, and exporting your own diagnostics.
- [Usage and limits](./usage.md): Token/cost tracking, custom model pricing, pooled subscription quotas, CLIProxyAPI hubs, and HTTP quota sources.
- [Maintenance, power, and diagnostics](./diagnostics.md): Background activity profiles, keep awake, Diagnostics UI, and `linecamp trace`.
- [Triage an issue](./triage.md): Letting an agent investigate a LineCamp bug and draft an issue.
- [Managed policy](./managed-policy.md): Machine-wide enterprise configuration via JSON.
- [Open source licenses](./open-source-licenses.md): Viewing third-party license notices in the app.

### Desktop app (Linux)

- [Desktop app](./desktop.md)
- [Import browser sessions](./browser-import.md)
- [Use LineCamp as your default browser](./default-browser.md)
- [SnapShots](./snap-shot.md)
- [Custom frontends](./custom-frontends.md)
