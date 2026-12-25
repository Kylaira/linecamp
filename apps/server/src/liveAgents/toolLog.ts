import {
  LIVE_AGENT_ACTIVITY_MAX_ITEMS,
  LIVE_AGENT_REPLY_MAX_LENGTH,
  type LiveAgentActivityItem,
} from "@linecamp/contracts/liveAgent";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const MAX_STEP_LENGTH = 8_000;
/** An add-on sends 25 lines at a time. Anyone can send a log before LineCamp knows who they are. */
const MAX_LOG_LINES = 100;
const optional = Schema.optionalKey;
const Values = Schema.Record(Schema.String, Schema.Unknown);
const Texts = Schema.Union([
  Schema.String,
  Schema.Array(Schema.Struct({ text: optional(Schema.String) })),
]);

const ClaudePart = Schema.Struct({
  type: Schema.String,
  text: optional(Schema.String),
  thinking: optional(Schema.String),
  id: optional(Schema.String),
  name: optional(Schema.String),
  input: optional(Values),
  tool_use_id: optional(Schema.String),
  content: optional(Texts),
  is_error: optional(Schema.NullOr(Schema.Boolean)),
});
const decodeClaude = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      type: Schema.Literals(["assistant", "user"]),
      uuid: Schema.String,
      isSidechain: optional(Schema.Boolean),
      message: Schema.Struct({ content: Schema.Array(ClaudePart) }),
    }),
  ),
);
const CodexItem = Schema.Union([
  Schema.Struct({ type: Schema.Literal("AgentMessage"), id: Schema.String, content: Texts }),
  Schema.Struct({
    type: Schema.Literal("Reasoning"),
    id: Schema.String,
    summary_text: Schema.Array(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal("CommandExecution"),
    id: Schema.String,
    command: Schema.Array(Schema.String),
    status: Schema.String,
    aggregated_output: optional(Schema.NullOr(Schema.String)),
  }),
  Schema.Struct({
    type: Schema.Literal("FileChange"),
    id: Schema.String,
    status: optional(Schema.String),
    changes: Schema.Record(
      Schema.String,
      Schema.Struct({
        content: optional(Schema.String),
        unified_diff: optional(Schema.String),
      }),
    ),
  }),
  Schema.Struct({
    type: Schema.Literal("McpToolCall"),
    id: Schema.String,
    server: Schema.String,
    tool: Schema.String,
    status: Schema.String,
    arguments: optional(Schema.NullOr(Values)),
    result: optional(Schema.NullOr(Schema.Struct({ content: optional(Texts) }))),
  }),
]);
const decodeCodex = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      type: Schema.Literal("event_msg"),
      payload: Schema.Struct({ type: Schema.Literal("item_completed"), item: CodexItem }),
    }),
  ),
);

const encodeValues = Schema.encodeSync(Schema.fromJsonString(Values));
const plain = (content: typeof Texts.Type | undefined) =>
  typeof content === "string" ? content : (content ?? []).map((part) => part.text ?? "").join("\n");
const toolInput = (values: typeof Values.Type) => {
  const input = encodeValues(
    Object.fromEntries(
      Object.entries(values).map(([name, value]) => [
        name,
        typeof value === "string" ? value.slice(0, MAX_STEP_LENGTH) : value,
      ]),
    ),
  );
  return input.length > LIVE_AGENT_REPLY_MAX_LENGTH ? {} : { input };
};
const written = (key: string, kind: "text" | "reasoning", text: string) =>
  text.trim() === ""
    ? []
    : [
        {
          key,
          kind,
          status: "completed" as const,
          text: text.slice(0, LIVE_AGENT_REPLY_MAX_LENGTH),
        },
      ];
const used = (
  key: string,
  title: string,
  status: LiveAgentActivityItem["status"],
  values: typeof Values.Type,
  output = "",
): LiveAgentActivityItem => ({
  key,
  kind: "tool",
  status,
  title: title.slice(0, 200),
  ...toolInput(values),
  text: output.slice(0, MAX_STEP_LENGTH),
});

function claudeSteps(line: string): ReadonlyArray<LiveAgentActivityItem> {
  const entry = Option.getOrUndefined(decodeClaude(line));
  if (!entry || entry.isSidechain) return [];
  return entry.message.content.flatMap((part, index): ReadonlyArray<LiveAgentActivityItem> => {
    if (part.type === "tool_result" && part.tool_use_id)
      return [
        {
          key: part.tool_use_id,
          kind: "tool",
          status: part.is_error ? "failed" : "completed",
          text: plain(part.content).slice(0, MAX_STEP_LENGTH),
        },
      ];
    if (entry.type === "user") return [];
    const key = `${entry.uuid}.${index}`;
    if (part.type === "text") return written(key, "text", part.text ?? "");
    if (part.type === "thinking") return written(key, "reasoning", part.thinking ?? "");
    return part.type === "tool_use" && part.id
      ? [used(part.id, part.name ?? "tool", "running", part.input ?? {})]
      : [];
  });
}
function codexSteps(line: string): ReadonlyArray<LiveAgentActivityItem> {
  const item = Option.getOrUndefined(decodeCodex(line))?.payload.item;
  switch (item?.type) {
    case undefined:
      return [];
    case "AgentMessage":
      return written(item.id, "text", plain(item.content));
    case "Reasoning":
      return written(item.id, "reasoning", item.summary_text.join("\n\n"));
    case "CommandExecution":
      return [
        used(
          item.id,
          "shell",
          item.status === "completed" ? "completed" : "failed",
          { command: item.command.at(-1) ?? "" },
          item.aggregated_output ?? "",
        ),
      ];
    case "FileChange":
      return Object.entries(item.changes).map(([path, change], index) =>
        used(
          `${item.id}.${index}`,
          change.content === undefined ? "edit" : "write",
          item.status === "failed" ? "failed" : "completed",
          {
            path,
            ...(change.unified_diff === undefined ? {} : { diff: change.unified_diff }),
            ...(change.content === undefined ? {} : { content: change.content }),
          },
        ),
      );
    case "McpToolCall":
      return [
        used(
          item.id,
          `${item.server}.${item.tool}`,
          item.status === "completed" ? "completed" : "failed",
          item.arguments ?? {},
          plain(item.result?.content),
        ),
      ];
  }
}

/** The steps in lines that a shell add-on copied from Claude Code's or Codex's own session file. */
export const stepsInToolLog = (log: string): ReadonlyArray<LiveAgentActivityItem> =>
  log
    .split("\n", MAX_LOG_LINES)
    .flatMap((line) => [...claudeSteps(line), ...codexSteps(line)])
    .map((item) => ({ ...item, key: item.key.slice(0, 200) }))
    .slice(0, LIVE_AGENT_ACTIVITY_MAX_ITEMS);
