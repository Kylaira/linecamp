# What leaves your computer

LineCamp sends us nothing. There are no usage reports or crash reports, and we run no servers for it. The agent programs it runs for you are made by other companies and can send their own data, as described below.

## Where your data does go

- **Your agent provider.** Prompts, and the code an agent reads, go to the provider you chose, such as Anthropic or OpenAI. Their terms and privacy settings apply.
- **Code hosts and issue trackers you connect.** GitHub, GitLab, Linear and similar services, when you or an agent use them.
- **Services you set up yourself.** This includes MCP servers, text generation, cloud speech and your own monitoring.
- **Download sites.** Agent programs and the preview browser come from their makers when you install them.
- **Checks for new versions and models.** When the server starts, and again from time to time while it runs, it asks whether the agent programs you have installed have newer versions, and downloads LineCamp's list of AI models from [this project on GitHub](https://github.com/kylaira/linecamp). The version questions go to each program's maker, to GitHub, or to the npm registry for an agent installed with npm. This happens before you have signed in to any agent. The requests carry no account and nothing about your work; those sites see your IP address. Turn off **Provider update checks** in **Settings → Maintenance** to stop all of them.
- **Checks for a new desktop app.** The [desktop app](./desktop.md) asks this project on GitHub whether there is a newer version when it starts, and again from time to time. The request carries no account and nothing about your work; GitHub sees your IP address.
- **What your agent programs send on their own.** LineCamp starts each agent program you have installed to see whether it is ready: when the server starts, and again while you use LineCamp. This happens before you sign in and before you send a message. Each program then talks to its maker as it would in a terminal, and LineCamp does not read that traffic. Codex, for example, asks GitHub for its list of plugins every time it starts, and contacts ChatGPT once you are signed in. Claude Code, once you are signed in, asks Anthropic about your account, your plan's limits and the plugins and connectors you have set up. LineCamp stops one kind of this traffic for Claude Code, described under [Agent usage statistics](#agent-usage-statistics). For everything else, see each program's own privacy settings.
- **Your usage limits.** If you turn on **Usage access** for an agent, LineCamp shows how much of your plan is left. The agent program asks its maker for that. For Claude on Linux, the server also asks Anthropic directly, using the sign-in Claude Code saved on the server.
- **AI prices.** To work out what your usage costs, the server downloads a public price list from [LiteLLM's GitHub project](https://github.com/BerriAI/litellm). It sends nothing about your usage.
- **Voice downloads.** If you turn on dictation or read aloud on your own computer, their models come from Hugging Face, and the read-aloud engine and sample voices from [this GitHub project's releases](https://github.com/pingdotgg/audio.cpp/releases). Your audio stays on your computer.
- **Web pages.** Pages, images and links shown in a chat or a preview load from their own sites.

Everything else stays on the computer that runs the server, in `~/.linecamp`.

## Agent usage statistics

Some agent programs send their makers statistics about how they are used, and reports when they fail. This is separate from your prompts and code, which always go to the provider you chose.

**Settings → Maintenance → Agent usage statistics** is off unless you turn it on. While it is off, LineCamp starts Claude Code with `DISABLE_TELEMETRY=1` and `DISABLE_ERROR_REPORTING=1`, the two switches Claude Code documents for this. Claude Code then sends Anthropic no usage statistics and sends no logs to Datadog, a monitoring company it uses. The second switch is the one for its error reports. This covers every way LineCamp starts Claude Code: the readiness check, your threads, and a sign-in, install or update started from Settings.

What it costs: with `DISABLE_TELEMETRY` set, Claude Code also stops asking Anthropic which of its newer features to turn on, and leaves those features out. In LineCamp this removes commands such as `/advisor`, `/claude-approvals`, `/eval-builder`, `/import`, `/skill-doctor` and `/ultrareview` from Claude threads. Claude Code's documentation lists [everything that needs this](https://code.claude.com/docs/en/env-vars#features-that-need-feature-flag-fetching). Signing in, the models and their options, usage limits, tools, background tasks and subagents work the same either way. Turn the setting on to get those commands back; Claude Code then sends its statistics again.

If you set either variable yourself, LineCamp leaves it alone. That holds for a variable in the server's own environment, even an empty one, and for one in the environment variables of a Claude instance under **Settings → Providers**. To let Claude Code send statistics but not error reports, for example, turn the setting on and add `DISABLE_ERROR_REPORTING=1` to the instance.

LineCamp sets no such switch for the other agents. Codex has one of its own: put `[analytics]` with `enabled = false` in `~/.codex/config.toml`. Kiro has one in its own settings. We found none in the documentation of OpenCode, Cursor or Antigravity, and Pi's statistics are off unless you turn them on. We have not checked Grok, Muse Code or fx.

## Usage reports

Code for usage reports is still in the source. It does nothing: it is off and has no address to send to. **Settings → General → Telemetry** shows Off and cannot be changed.

If you want to collect these events yourself, run your own receiver, set `LINECAMP_TELEMETRY_HOST` to its address on the server and see [product analytics](../internals/08_product-analytics.md). The setting then offers Off, Minimal and Full, and `DO_NOT_TRACK=1` or `LINECAMP_TELEMETRY_ENABLED=false` still turns it off.

## Export diagnostics to your own OpenTelemetry receiver

This sends traces, metrics, and logs to a receiver that you run. It is separate from usage reports, and their Off setting does not stop it.

Open **Settings → Maintenance → Diagnostics** (per environment), enter OTLP HTTP endpoints (for example `http://localhost:4318/v1/traces`), save, and restart the server. Use **Test** to check the connection.

`LINECAMP_OTLP_*_URL` and the standard `OTEL_EXPORTER_OTLP_*` variables override saved settings. For auth and protobuf, use `LINECAMP_OTLP_HEADERS` / `LINECAMP_OTLP_PROTOCOL=http/protobuf` or the standard `OTEL_EXPORTER_OTLP_*` equivalents.

Saved endpoints are sent without headers. For a receiver that needs auth headers, set its endpoint with `LINECAMP_OTLP_*_URL` plus `LINECAMP_OTLP_HEADERS`, or with `OTEL_EXPORTER_OTLP_ENDPOINT` / `OTEL_EXPORTER_OTLP_<SIGNAL>_ENDPOINT` plus the matching `OTEL_EXPORTER_OTLP_[<SIGNAL>_]HEADERS`.
