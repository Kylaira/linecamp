import type { AgentSessionSource } from "@linecamp/contracts/agentSessions";

/** A command an agent ran or a file it changed, as its transcript records it. */
export interface TranscriptAction {
  readonly role: "command" | "file_change";
  readonly text: string;
}

interface ToolBlock {
  readonly type?: string | undefined;
  readonly name?: string | undefined;
  readonly input?: ToolArguments | undefined;
  readonly arguments?: ToolArguments | undefined;
}
interface ToolArguments {
  readonly command?: unknown;
  readonly file_path?: unknown;
  readonly notebook_path?: unknown;
  readonly path?: unknown;
}
interface ActionRecord {
  readonly type?: string | undefined;
  readonly message?:
    | { readonly content?: string | ReadonlyArray<ToolBlock> | undefined }
    | undefined;
  readonly payload?:
    | {
        readonly type?: string | undefined;
        readonly name?: unknown;
        readonly input?: unknown;
        readonly arguments?: unknown;
        readonly action?: unknown;
      }
    | undefined;
}

const TEXT_LIMIT = 8_000;
const FILE_TOOLS = new Set(["edit", "multiedit", "write", "notebookedit"]);

const action = (role: TranscriptAction["role"], value: unknown): TranscriptAction[] => {
  // Codex records a command as its arguments, the last of which is what `bash -lc` runs.
  const text = Array.isArray(value)
    ? /^(?:.*\/)?(?:ba|z)?sh$/.test(String(value[0])) && value.length > 2
      ? value.at(-1)
      : value.join(" ")
    : value;
  return typeof text === "string" && text.trim() !== ""
    ? [{ role, text: text.trim().slice(0, TEXT_LIMIT) }]
    : [];
};

const patchedFiles = (patch: string): TranscriptAction[] =>
  // Inside a script the patch is a string literal, where a line ends in a written `\n`.
  Array.from(patch.matchAll(/\*\*\* (?:Add|Update|Delete) File: (.+?)(?=\\n|[\r\n]|$)/gm)).flatMap(
    (match) => action("file_change", match[1]),
  );

const unquote = (literal: string) =>
  literal
    .slice(1, -1)
    .replace(/\\(.)/g, (_match, char: string) =>
      char === "n" ? "\n" : char === "t" ? "\t" : char,
    );

/** Codex runs its tools from a script; a command it builds as it runs shows as the script. */
function scriptActions(script: string): TranscriptAction[] {
  const files = patchedFiles(script);
  if (!script.includes("exec_command")) return files;
  const commands = Array.from(
    script.matchAll(
      /exec_command\(\s*\{\s*["']?cmd["']?\s*:\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)/g,
    ),
  ).flatMap((match) => action("command", unquote(match[1]!)));
  return [...(commands.length > 0 ? commands : action("command", script)), ...files];
}

const parseArguments = (value: unknown): Record<string, unknown> => {
  if (typeof value !== "string") return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return typeof parsed === "object" && parsed !== null ? { ...parsed } : {};
  } catch {
    return {};
  }
};

function codexActions(record: ActionRecord): TranscriptAction[] {
  const { payload } = record;
  if (record.type !== "response_item" || payload === undefined) return [];
  if (payload.type === "custom_tool_call" && typeof payload.input === "string") {
    if (payload.name === "apply_patch") return patchedFiles(payload.input);
    return payload.name === "exec" ? scriptActions(payload.input) : [];
  }
  if (payload.type === "local_shell_call") {
    return action("command", (payload.action as { command?: unknown } | null)?.command);
  }
  if (payload.type !== "function_call") return [];
  const args = parseArguments(payload.arguments);
  if (payload.name === "apply_patch") return patchedFiles(String(args.input ?? args.patch ?? ""));
  return payload.name === "shell" ||
    payload.name === "shell_command" ||
    payload.name === "exec_command"
    ? action("command", args.cmd ?? args.command)
    : [];
}

/** What the agent did in one transcript record, in order. */
export function transcriptActions(
  source: AgentSessionSource,
  record: ActionRecord,
): ReadonlyArray<TranscriptAction> {
  if (source === "codex") return codexActions(record);
  const content = record.message?.content;
  if (!Array.isArray(content)) return [];
  return (content as ReadonlyArray<ToolBlock>).flatMap((block) => {
    if (block.type !== "tool_use" && block.type !== "toolCall") return [];
    const name = block.name?.toLowerCase();
    const args = block.input ?? block.arguments;
    if (name === "bash") return action("command", args?.command);
    return name !== undefined && FILE_TOOLS.has(name)
      ? action("file_change", args?.file_path ?? args?.notebook_path ?? args?.path)
      : [];
  });
}
