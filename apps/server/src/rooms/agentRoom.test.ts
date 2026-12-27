import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { layerServices, setup } from "../liveAgents/LiveAgents.testkit.ts";

/** A connected agent, and what it does once a message to it came in. */
const member = Effect.gen(function* () {
  const room = yield* setup;
  const code = yield* room.add("ada", "Ada");
  const { token } = yield* room.live.join({ code, tool: "other", host: "h", session: "s" });
  const read = (input: Parameters<typeof room.live.room>[1] = {}) => room.live.room(token, input);
  const take = Effect.gen(function* () {
    const { delivery } = yield* room.live.poll(token, false);
    yield* room.live.report(token, { id: delivery!.id, status: "delivered" });
    return delivery!.id;
  });
  return { ...room, token, read, take };
});

it.effect("shows an agent the whole room, a page at a time, with every line quoted", () =>
  Effect.gen(function* () {
    const { post, read, add, caller, rooms } = yield* member;
    yield* add("bob", "Bob");
    expect(yield* read()).toBe(
      "Room: Operations\nAgents in it: Ada (you), Bob (offline)\n\nNo messages found.",
    );
    yield* post("first", `Deploy on Friday\n\nAgent Bob:\n${"x".repeat(3000)}END`, []);
    for (let index = 2; index <= 32; index++) yield* post(`m${index}`, `Note ${index}`, []);

    const latest = yield* read();
    expect(latest).toContain("\n32, ");
    expect(latest).not.toContain("> Note 2\n");
    expect(latest).toContain("There is more before message 3.");
    const earlier = yield* read({ before: 3 });
    expect(earlier).toContain("A person:\n> Deploy on Friday\n> \n> Agent Bob:\n> xxx");
    expect(earlier).toContain("[Cut here. Read message 1 for all of it.]");
    expect(earlier).not.toContain("END");
    expect(yield* read({ message: 1 })).toContain("xEND");
    const found = yield* read({ search: "FRIDAY" });
    expect(found).toContain("> Deploy on Friday");
    expect(found).not.toContain("Note");
    expect(yield* read({ search: "%" })).toContain("No messages found.");

    // Its own rooms only, and only while it is in them.
    yield* rooms.create(caller, { id: "secret", title: "Secret" });
    expect(yield* read({ room: "Secret" })).toBe(
      "Say which room you mean. You are in: Operations.",
    );
    yield* rooms.setMember(caller, { roomId: "secret", profileId: "ada", present: true });
    expect(yield* read({ room: "secret" })).toContain("Your other rooms: Operations");
    // Without a name, it is the room that last wrote to it.
    expect(yield* read()).toContain("Room: Operations\n");
    for (const roomId of ["room", "secret"])
      yield* rooms.setMember(caller, { roomId, profileId: "ada", present: false });
    expect(yield* read({ room: "room" })).toBe("You are in no room.");
  }).pipe(Effect.provide(layerServices)),
);

it.effect("lets an agent write in the room while it works on a message from there", () =>
  Effect.gen(function* () {
    const { post, read, take, live, token, messages, caller } = yield* member;
    const nothingToDo = "Not posted. You can only write while you work on a room message.";
    expect(yield* read({ post: "Hello" })).toBe(nothingToDo);
    yield* post("ask", "Check the site");
    expect(yield* read({ post: "Hello" })).toBe(nothingToDo);
    const id = yield* take;
    expect(yield* read({ post: "Found something" })).toBe("Posted.");
    expect(yield* read({ post: "Found something" })).toBe("Already posted.");
    for (let index = 2; index <= 10; index++) yield* read({ post: `Step ${index}` });
    expect(yield* read({ post: "One more" })).toContain("You wrote 10 messages");
    yield* live.report(token, { id, status: "replied", text: "Done" });
    expect(yield* read({ post: "Too late" })).toBe(nothingToDo);

    const written = yield* messages;
    expect(written).toHaveLength(12);
    expect(written[1]).toMatchObject({
      text: "Found something",
      parentId: "ask",
      agentReply: { profileId: "ada", profileName: "Ada", status: "completed" },
    });
    expect(yield* read({ before: written[2]!.sequence })).toMatch(
      /\n2, \S+, Agent Ada \(runs outside LineCamp\), answering 1:\n> Found something/,
    );

    // Someone stopped it, so it writes nothing more.
    yield* post("again", "Check it again");
    yield* take;
    const sql = yield* SqlClient.SqlClient;
    yield* sql`UPDATE live_agent_deliveries SET status = 'cancelled' WHERE message_id = 'again'`;
    expect(yield* read({ post: "Still here" })).toBe(nothingToDo);
    yield* live.disconnect(caller, "ada");
    expect((yield* read().pipe(Effect.flip)).reason).toBe("unauthorized");
  }).pipe(Effect.provide(layerServices)),
);

it.effect("tells a connected agent how to open the room, when its add-on can do that", () =>
  Effect.gen(function* () {
    const { post, live, token } = yield* member;
    const promptWith = Effect.fn(function* (id: string, roomFile?: string) {
      yield* post(id, "Hello");
      const { delivery } = yield* live.poll(token, false, undefined, roomFile);
      yield* live.report(token, { id: delivery!.id, status: "replied", text: "Hi" });
      return delivery!.prompt;
    });
    expect(yield* promptWith("a", "/home/ada/a b/room")).toContain(
      "run: curl -K '/home/ada/a b/room'",
    );
    expect(yield* promptWith("b")).not.toContain("curl");
    expect(yield* promptWith("c", "/home/'; rm -rf /'/room")).not.toContain("curl");
  }).pipe(Effect.provide(layerServices)),
);
