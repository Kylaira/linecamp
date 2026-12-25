# What leaves your computer

LineCamp sends us nothing. There are no usage reports or crash reports, and we run no servers for it. The agent programs it runs for you are made by other companies and send their own data, as described below.

## Where your data does go

- **Your agent provider.** Prompts, and the code an agent reads, go to the provider you chose, such as Anthropic or OpenAI. Their terms and privacy settings apply.
- **Code hosts and issue trackers you connect.** GitHub, GitLab, Linear and similar services, when you or an agent use them.
- **Services you set up yourself.** This includes MCP servers, text generation, cloud speech and your own monitoring.
- **Download sites.** Agent programs and the preview browser come from their makers when you install them.
- **Checks for new versions and models.** When the server starts, and again from time to time while it runs, it asks whether there are newer versions of Claude Code, Codex and Antigravity, and downloads LineCamp's list of AI models from [this project on GitHub](https://github.com/kylaira/linecamp). It asks OpenAI, Anthropic, Google and GitHub, or the npm registry for an agent installed with npm. It does this before you have signed in to any agent, and for Antigravity even when it is not installed. The requests carry no account and nothing about your work; those sites see your IP address. Turn off **Provider update checks** in **Settings → Maintenance** to stop all of them.
- **What your agent programs send on their own.** LineCamp starts each agent program you have installed to see whether it is ready: when the server starts, and again while you use LineCamp, for example when you open the Usage page. This happens before you sign in and before you send a message. Each program then talks to its maker as it would in a terminal, and LineCamp does not control or read that traffic. For example, Claude Code sends Anthropic its own usage statistics, with an ID for your computer, and once you are signed in it also sends logs to Datadog, a monitoring company it uses. Codex asks GitHub for its list of plugins, and contacts ChatGPT once you are signed in. To stop Claude Code's statistics and logs, start the server with `DISABLE_TELEMETRY=1` in its environment. For everything else, see each program's own privacy settings.
- **Your usage limits.** If you turn on **Usage access** for an agent, LineCamp shows how much of your plan is left. The agent program asks its maker for that. For Claude on Linux, the server also asks Anthropic directly, using the sign-in Claude Code saved on the server.
- **AI prices.** To work out what your usage costs, the server downloads a public price list from [LiteLLM's GitHub project](https://github.com/BerriAI/litellm) when you open the Usage page, once **Usage access** is on for an agent. It sends nothing about your usage.
- **Voice downloads.** If you turn on dictation or read aloud on your own computer, their models come from Hugging Face, and the read-aloud engine and sample voices from [this GitHub project's releases](https://github.com/pingdotgg/audio.cpp/releases). Your audio stays on your computer.
- **Web pages.** Pages, images and links shown in a chat or a preview load from their own sites.
- **Your browser's push service.** If you turn on [alerts](./alerts.md) on a device, the server sends each one to the push service of that device's browser: Google, Mozilla, Apple or Microsoft. The alert is encrypted so that only your browser can read it. The push service learns that your server sent your browser a message, and when.

Everything else stays on the computer that runs the server, in `~/.linecamp`.

## Usage reports

Code for usage reports is still in the source. It does nothing: it is off and has no address to send to. **Settings → General → Telemetry** shows Off and cannot be changed.

If you want to collect these events yourself, run your own receiver, set `LINECAMP_TELEMETRY_HOST` to its address on the server and see [product analytics](../internals/08_product-analytics.md). The setting then offers Off, Minimal and Full, and `DO_NOT_TRACK=1` or `LINECAMP_TELEMETRY_ENABLED=false` still turns it off.

## Export diagnostics to your own OpenTelemetry receiver

This sends traces, metrics, and logs to a receiver that you run. It is separate from usage reports, and their Off setting does not stop it.

Open **Settings → Maintenance → Diagnostics** (per environment), enter OTLP HTTP endpoints (for example `http://localhost:4318/v1/traces`), save, and restart the server. Use **Test** to check the connection.

`LINECAMP_OTLP_*_URL` and the standard `OTEL_EXPORTER_OTLP_*` variables override saved settings. For auth and protobuf, use `LINECAMP_OTLP_HEADERS` / `LINECAMP_OTLP_PROTOCOL=http/protobuf` or the standard `OTEL_EXPORTER_OTLP_*` equivalents.

Saved endpoints are sent without headers. For a receiver that needs auth headers, set its endpoint with `LINECAMP_OTLP_*_URL` plus `LINECAMP_OTLP_HEADERS`, or with `OTEL_EXPORTER_OTLP_ENDPOINT` / `OTEL_EXPORTER_OTLP_<SIGNAL>_ENDPOINT` plus the matching `OTEL_EXPORTER_OTLP_[<SIGNAL>_]HEADERS`.
