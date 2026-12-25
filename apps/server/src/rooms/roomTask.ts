const TASK_LINE_WITHIN = 200;
const MAX_TITLE_LENGTH = 120;

export interface RoomTaskRequest {
  readonly title: string;
  readonly project: string | null;
}

/**
 * Reads the `TASK:` line an agent answers with when a room message asks for work. LineCamp migration 13
 * makes the same decision in SQL and has shipped, so this has to keep agreeing with it.
 */
export function parseRoomTask(answer: string): RoomTaskRequest | null {
  const text = answer.replaceAll(/[*`]/g, "");
  const start = `\n${text}`.indexOf("\nTASK:");
  // The database counts characters, and JavaScript counts an emoji as two.
  if (start < 0 || start >= TASK_LINE_WITHIN * 2) return null;
  if (Array.from(`\n${text}`.slice(0, start)).length >= TASK_LINE_WITHIN) return null;
  const lines = text.slice(start + "TASK:".length).split("\n");
  const project = lines.find((line) => line.startsWith("PROJECT:"));
  // The name becomes a thread title, so it keeps no control or text-direction characters.
  const title = lines[0]!.replaceAll(/[\p{Cc}\u202A-\u202E\u2066-\u2069\s]+/gu, " ").trim();
  return {
    title: title.slice(0, MAX_TITLE_LENGTH).trim() || "Room task",
    project: project?.slice("PROJECT:".length).trim() || null,
  };
}

/** An answer without the lines that made it a task, for the thread and the room to show. */
export function withoutRoomTask(answer: string): string {
  if (parseRoomTask(answer) === null) return answer;
  const lines = answer.split("\n");
  const plain = lines.map((line) => line.replaceAll(/[*`]/g, ""));
  const start = plain.findIndex((line) => line.startsWith("TASK:"));
  const named = plain[start + 1]?.startsWith("PROJECT:") === true;
  return [...lines.slice(0, start), ...lines.slice(start + (named ? 2 : 1))].join("\n").trim();
}

/** `parseRoomTask` for a workflow step's stored answer. */
export const isRoomTaskSql = (step: string) =>
  `COALESCE(json_type(${step}.result_json)='text' AND instr(char(10) || replace(replace(json_extract(${step}.result_json,'$'),'*',''),'\`',''),char(10) || 'TASK:') BETWEEN 1 AND ${TASK_LINE_WITHIN},0)`;

/** The part every agent is told, whoever runs it. */
export const ROOM_TASK_RULE =
  'Decide first whether the message asks for an answer or for work. A question, or something you can settle in a short reply: just answer it. Work, such as changing files, building, fixing, researching or writing something, or any message that says to make it a thread: that is a task, and it gets a thread of its own. The line that says so is "TASK: " and a short name for the work, at most eight words, with nothing before it.';
