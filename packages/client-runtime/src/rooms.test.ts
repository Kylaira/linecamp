import { expect, it } from "@effect/vitest";
import { roomRequest, roomPostInput, editRoomMentions, roomRecipients } from "./rooms.ts";
it("preserves ambiguous retries and separates changed posts and reply targets", () => {
  const first = roomRequest(null, ["room", "hello", null], () => "one");
  expect(roomRequest(first, ["room", "hello", null], () => "two")).toBe(first);
  expect(roomRequest(first, ["room", "changed", null], () => "two").id).toBe("two");
  expect(roomRequest(first, ["room", "hello", "parent"], () => "three").id).toBe("three");
  expect(roomPostInput(first.id, "room", " hello ", null)).toEqual({
    id: "one",
    roomId: "room",
    text: "hello",
    parentId: null,
  });
});

it("drops edited mention identities and separates same-name recipient retries", () => {
  const mention = { profileId: "a", name: "Alex", start: 0, end: 5 };
  expect(editRoomMentions("@Alex hello", "@Alex goodbye", [mention])).toEqual([mention]);
  expect(editRoomMentions("@Alex hello", "@Alexa hello", [mention])).toEqual([]);
  expect(editRoomMentions("@Alex hello", "quoted @Alex hello", [mention])).toEqual([
    { ...mention, start: 7, end: 12 },
  ]);
  const first = roomRequest(null, ["room", "@Alex hello", null, ["a"]], () => "one");
  expect(roomRequest(first, ["room", "@Alex hello", null, ["b"]], () => "two").id).toBe("two");
});

it("sends a message only to the agents it names, also when a name was typed in full", () => {
  const agents = [
    { id: "nova", name: "Nova" },
    { id: "nova-two", name: "Nova Two" },
    { id: "atlas", name: "Atlas" },
  ];
  const typed = (text: string) => roomRecipients(text, [], agents);
  expect(typed("@atlas, fix the footer")).toEqual(["atlas"]);
  expect(typed("Fix it\n@Nova and @Atlas.")).toEqual(["atlas", "nova"]);
  expect(typed("@Nova Two fix it")).toEqual(["nova-two"]);
  expect(typed("Fix the footer")).toEqual([]);
  expect(typed("@Novalis, @Nova-box and mail@Nova")).toEqual([]);
  const picked = [{ profileId: "one", name: "Alex", start: 0, end: 5 }];
  const twins = [
    { id: "one", name: "Alex" },
    { id: "two", name: "Alex" },
  ];
  expect(roomRecipients("@Alex hello", picked, twins)).toEqual(["one"]);
});
