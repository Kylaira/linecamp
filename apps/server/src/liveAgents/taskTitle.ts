const MAX_TITLE_LENGTH = 60;

/** Names a task after the message that asked for it. */
export function taskTitleFromMessage(text: string, agentName: string): string {
  const words = text
    .replaceAll(`@${agentName}`, " ")
    .split("\n")
    .map((line) =>
      line
        .replaceAll(/\s+/g, " ")
        .replace(/^[\s,:;.!?-]+/, "")
        .trim(),
    )
    .find((line) => line !== "");
  if (words === undefined) return "Room task";
  if (words.length <= MAX_TITLE_LENGTH) return words;
  const cut = words.slice(0, MAX_TITLE_LENGTH + 1);
  const end = cut.lastIndexOf(" ");
  return `${cut.slice(0, end > MAX_TITLE_LENGTH / 2 ? end : MAX_TITLE_LENGTH)}…`;
}
