import type { LiveAgentPermission } from "@linecamp/contracts/liveAgent";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const MAX_DETAIL_LENGTH = 8_000;
const decodeHook = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      tool_name: Schema.String,
      tool_input: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
    }),
  ),
);
const decodeQuestions = Schema.decodeUnknownOption(
  Schema.Struct({ questions: Schema.Array(Schema.Struct({ question: Schema.String })) }),
);

const cut = (text: string) =>
  text.length > MAX_DETAIL_LENGTH
    ? `${text.slice(0, MAX_DETAIL_LENGTH)}\n\n[The rest did not fit.]`
    : text;

/**
 * What a tool asks in its permission hook, which a shell add-on passes on unread. Undefined when it
 * is not such a hook.
 */
export function permissionInHook(key: string, hook: string): LiveAgentPermission | undefined {
  const value = Option.getOrUndefined(decodeHook(hook));
  if (!value) return undefined;
  const input = value.tool_input ?? {};
  // "Allow" would answer a question with nothing.
  if (value.tool_name === "AskUserQuestion") {
    const asked = Option.getOrUndefined(decodeQuestions(input))?.questions ?? [];
    const detail = asked.map(({ question }) => question).join("\n");
    return { key, action: "question", elsewhere: true, detail: cut(detail) };
  }
  const text = (name: string) => {
    const field = input[name];
    return typeof field === "string" && field.trim() !== "" ? field : undefined;
  };
  // Without one of these, the whole input is shown, so that nothing is approved unseen.
  const detail =
    text("command") ??
    text("file_path") ??
    text("notebook_path") ??
    text("url") ??
    text("plan") ??
    (Object.keys(input).length > 0 ? JSON.stringify(input, null, 2) : undefined);
  const reason = text("description");
  return {
    key,
    action: value.tool_name.slice(0, 200),
    ...(detail === undefined ? {} : { detail: cut(detail) }),
    ...(reason === undefined ? {} : { reason: cut(reason) }),
  };
}

const CodexMessage = Schema.Struct({
  method: Schema.String,
  id: Schema.optionalKey(Schema.Union([Schema.String, Schema.Finite])),
  params: Schema.Struct({
    itemId: Schema.optionalKey(Schema.String),
    approvalId: Schema.optionalKey(Schema.NullOr(Schema.String)),
    reason: Schema.optionalKey(Schema.NullOr(Schema.String)),
    command: Schema.optionalKey(Schema.NullOr(Schema.String)),
    message: Schema.optionalKey(Schema.String),
    questions: Schema.optionalKey(Schema.Array(Schema.Struct({ question: Schema.String }))),
    item: Schema.optionalKey(
      Schema.Struct({
        changes: Schema.optionalKey(Schema.Array(Schema.Struct({ path: Schema.String }))),
      }),
    ),
  }),
});
const decodeCodex = Schema.decodeUnknownOption(Schema.fromJsonString(CodexMessage));
/** Cuts off what follows the message on its line: the header of the next one. */
function firstObject(line: string): string {
  let depth = 0;
  let quoted = false;
  for (let at = 0; at < line.length; at++) {
    const character = line[at];
    if (quoted) {
      if (character === "\\") at++;
      else if (character === '"') quoted = false;
    } else if (character === '"') quoted = true;
    else if (character === "{") depth++;
    else if (character === "}" && --depth === 0) return line.slice(0, at + 1);
  }
  return line;
}

/** What Codex's service asks, and under it the start of the step that it asks about. */
export function permissionInCodex(heard: string): LiveAgentPermission | undefined {
  const [asked, started] = heard
    .split("\n")
    .map((line) => Option.getOrUndefined(decodeCodex(firstObject(line))));
  if (!asked) return undefined;
  const { method, params } = asked;
  // The number of a question differs for each client that hears it.
  const key = [params.itemId ?? asked.id, params.approvalId]
    .filter(Boolean)
    .join(":")
    .slice(0, 200);
  const reason = params.reason?.trim() ? { reason: cut(params.reason) } : {};
  const files = started?.params.item?.changes?.map(({ path }) => path).join("\n");
  if (method === "item/commandExecution/requestApproval" && params.command)
    return { key, action: "shell", detail: cut(params.command), ...reason };
  if (method === "item/fileChange/requestApproval" && files)
    return { key, action: "edit", detail: cut(files), ...reason };
  const questions = params.questions?.map(({ question }) => question).join("\n");
  return {
    key,
    action: "question",
    detail: cut(questions || params.message || "Codex is waiting for an answer."),
    ...reason,
    elsewhere: true,
  };
}
