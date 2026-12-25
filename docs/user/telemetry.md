# What leaves your computer

LineCamp sends us nothing. There are no usage reports or crash reports, and we run no servers for it.

## Where your data does go

- **Your agent provider.** Prompts, and the code an agent reads, go to the provider you chose, such as Anthropic or OpenAI. Their terms and privacy settings apply.
- **Code hosts and issue trackers you connect.** GitHub, GitLab, Linear and similar services, when you or an agent use them.
- **Services you set up yourself.** This includes MCP servers, text generation, cloud speech and your own monitoring.
- **Download sites.** Agent programs and the preview browser come from their makers when you install them. The server also asks package registries whether your agents have updates. You can turn that off in **Settings → Maintenance**.
- **AI prices.** To work out what your usage costs, the server downloads a public price list from [LiteLLM's GitHub project](https://github.com/BerriAI/litellm). It sends nothing about your usage.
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
