import { expect, it } from "@effect/vitest";
import { roomRequest, roomPostInput, editRoomMentions } from "./rooms.ts";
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
