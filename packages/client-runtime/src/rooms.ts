import { RoomCreate, type RoomMessage, RoomPost, type RoomTask } from "@linecamp/contracts/room";
import * as Schema from "effect/Schema";
import { msg, type M } from "gt-i18n";
const decodeCreate = Schema.decodeSync(RoomCreate);
const decodePost = Schema.decodeSync(RoomPost);
/** Keep the same request ID on an uncertain retry; changed content gets a new request. */
export function roomRequest(
  previous: { readonly key: string; readonly id: string } | null,
  payload: readonly unknown[],
  newId: () => string,
) {
  const key = JSON.stringify(payload);
  return previous?.key === key ? previous : { key, id: newId() };
}
export const roomCreateInput = (id: string, title: string) =>
  decodeCreate({ id, title: title.trim() });
export const roomPostInput = (
  id: string,
  roomId: string,
  text: string,
  parentId: string | null,
  mentionProfileIds: readonly string[] = [],
) =>
  decodePost({
    id,
    roomId,
    text: text.trim(),
    parentId,
    ...(mentionProfileIds.length ? { mentionProfileIds } : {}),
  });
export function roomReplyPreview(messages: readonly RoomMessage[], parentId: string) {
  return messages.find((message) => message.id === parentId)?.text.slice(0, 160) ?? parentId;
}

export function roomTaskStatusLabel(status: RoomTask["status"], resolve: M) {
  switch (status) {
    case "queued":
      return resolve(msg("Waiting to start"));
    case "working":
      return resolve(msg({ context: "workflow run status" })`Working`);
    case "done":
      return resolve(msg({ context: "workflow run status" })`Done`);
    case "failed":
      return resolve(msg("Stopped without an answer"));
    case "cancelled":
      return resolve(msg({ context: "workflow run status" })`Cancelled`);
  }
}

export function roomTextEdit(
  current: string,
  proposed: string,
  disabled: boolean,
  maximum: number,
) {
  return disabled || proposed.length > maximum ? current : proposed;
}

export interface RoomMention {
  readonly profileId: string;
  readonly name: string;
  readonly start: number;
  readonly end: number;
}

/** Keep identities only for selected mentions whose full text survived an edit. */
export function editRoomMentions(before: string, after: string, mentions: readonly RoomMention[]) {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let oldEnd = before.length,
    newEnd = after.length;
  while (oldEnd > start && newEnd > start && before[oldEnd - 1] === after[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }
  return mentions.flatMap((mention) => {
    const next =
      mention.end <= start
        ? mention
        : mention.start >= oldEnd
          ? {
              ...mention,
              start: mention.start + newEnd - oldEnd,
              end: mention.end + newEnd - oldEnd,
            }
          : null;
    return next &&
      after.slice(next.start, next.end) === `@${next.name}` &&
      (next.start === 0 || /\s/.test(after[next.start - 1]!)) &&
      (next.end === after.length || /\s/.test(after[next.end]!))
      ? [next]
      : [];
  });
}

/** The agents a message names: those picked from the menu, and those typed or dictated in full. */
export function roomRecipients(
  text: string,
  mentions: readonly RoomMention[],
  agents: readonly { readonly id: string; readonly name: string }[],
) {
  const found = new Set(mentions.map((mention) => mention.profileId));
  for (const { index } of text.matchAll(/(?<=^|\s)@/g)) {
    if (mentions.some((mention) => mention.start === index)) continue;
    const named = agents.filter((agent) => {
      const end = index + 1 + agent.name.length;
      return (
        text.slice(index + 1, end).toLocaleLowerCase() === agent.name.toLocaleLowerCase() &&
        !/^[\p{L}\p{N}_-]/u.test(text.slice(end))
      );
    });
    // "@Nova Two" is not a message to Nova.
    const longest = Math.max(...named.map((agent) => agent.name.length));
    for (const agent of named) if (agent.name.length === longest) found.add(agent.id);
  }
  return [...found].sort();
}

export function roomMentionTrigger(text: string, caret: number, mentions: readonly RoomMention[]) {
  if (mentions.some((mention) => caret > mention.start && caret <= mention.end)) return null;
  const prefix = text.slice(0, caret);
  const match = /(?:^|\s)@([^@\n]{0,80})$/.exec(prefix);
  return match
    ? { start: caret - match[1]!.length - 1, end: caret, query: match[1]!.toLocaleLowerCase() }
    : null;
}

export interface RoomComposerKey {
  readonly key: string;
  readonly shiftKey?: boolean;
  readonly altKey?: boolean;
  readonly metaKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly isComposing?: boolean;
  readonly keyCode?: number;
}

export function roomComposerKeyAllowed(event: RoomComposerKey) {
  return (
    !event.shiftKey &&
    !event.altKey &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.isComposing &&
    event.keyCode !== 229
  );
}
