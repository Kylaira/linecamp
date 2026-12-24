import type { LiveAgentActivityItem } from "@linecamp/contracts/liveAgent";
import type { OrchestrationV2TurnItem } from "@linecamp/contracts/orchestrationV2";
import { commandDescription } from "@linecamp/shared/toolActivity";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const decodeArguments = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);

type Fields<
  T extends OrchestrationV2TurnItem["type"],
  K extends keyof Extract<OrchestrationV2TurnItem, { type: T }>,
> = Pick<Extract<OrchestrationV2TurnItem, { type: T }>, K>;

/** Shows another tool's steps as the rows LineCamp has for them, going by the tool's name. */
export function liveAgentToolItem(
  item: LiveAgentActivityItem,
):
  | Fields<"command_execution", "type" | "input" | "output" | "description">
  | Fields<"file_change", "type" | "fileName" | "diffStr" | "oldStr" | "newStr">
  | Fields<"dynamic_tool", "type" | "toolName" | "input" | "output"> {
  const toolName = item.title?.trim() || "tool";
  const values = Option.getOrUndefined(decodeArguments(item.input ?? ""));
  const pick = (...names: ReadonlyArray<string>) =>
    names.map((name) => values?.[name]).find((value) => typeof value === "string");
  const output = item.text ?? "";
  if (/shell|bash|exec/i.test(toolName))
    return {
      type: "command_execution",
      ...commandDescription(values),
      input: pick("command", "cmd") ?? item.input ?? "",
      output,
    };
  const fileName = pick("file_path", "filePath", "path")?.trim();
  if (fileName && item.status !== "failed" && /write|edit|patch/i.test(toolName)) {
    const diffStr = pick("diff");
    const oldStr = pick("old_string", "oldString", "oldText");
    const newStr = pick("new_string", "newString", "newText", "content");
    return {
      type: "file_change",
      fileName,
      ...(diffStr === undefined ? {} : { diffStr }),
      ...(oldStr === undefined ? {} : { oldStr }),
      ...(newStr === undefined ? {} : { newStr }),
    };
  }
  return { type: "dynamic_tool", toolName, input: values ?? item.input ?? "", output };
}
