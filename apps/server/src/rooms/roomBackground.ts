const MAX_CONTEXT_CHARACTERS = 2000;

/** One earlier room message, as another agent is told about it. */
export interface RoomBackgroundMessage {
  /** The agent that wrote it, or null for a person. */
  readonly author: string | null;
  readonly text: string;
  /** Written by an agent that runs outside LineCamp and connected to the room. */
  readonly connected?: boolean;
}

// Every character a model may read as a new line, so no part of a message can leave its quote.
const LINE_BREAK = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/;

export const quoteRoomText = (text: string) =>
  text
    .slice(0, MAX_CONTEXT_CHARACTERS)
    .split(LINE_BREAK)
    .map((line) => `> ${line}`)
    .join("\n");

const authorLine = ({ author, connected }: RoomBackgroundMessage) =>
  author === null
    ? "A person"
    : // An invited agent picks its own name, so the name must stay on this line too.
      `Agent ${author.replaceAll(/[\s\u0085]+/g, " ")}${connected ? " (runs outside LineCamp)" : ""}`;

/** Earlier messages for an agent's prompt: who wrote each one, with every line of it quoted. */
export const roomBackground = (messages: ReadonlyArray<RoomBackgroundMessage>) =>
  messages.map((message) => `${authorLine(message)}:\n${quoteRoomText(message.text)}`).join("\n");
