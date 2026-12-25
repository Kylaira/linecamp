import { expect, it } from "@effect/vitest";
import { AuthAdministrativeClientScopes } from "@linecamp/contracts/auth";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as AgentProfiles from "../agents/AgentProfiles.ts";
import * as ProfileReadiness from "../agents/ProfileReadiness.ts";
import { layerServices, setup, workOn } from "./LiveAgents.testkit.ts";
import * as LiveAgentTurns from "./LiveAgentTurns.ts";
import { stepsInToolLog } from "./toolLog.ts";

const join = { tool: "pi", host: "laptop", session: "work" } as const;

it("reads only as much of a tool log as an add-on sends at once", () => {
  const step = (id: string) =>
    `{"type":"event_msg","payload":{"type":"item_completed","item":{"type":"AgentMessage","id":"${id}","content":"Done"}}}`;
  expect(stepsInToolLog(`\n${step("first")}`)).toMatchObject([{ key: "first", text: "Done" }]);
  // A megabyte of line breaks used to keep the whole server busy for seconds.
  expect(stepsInToolLog(`${"\n".repeat(1_000_000)}${step("late")}`)).toEqual([]);
});

it.effect("connects one running agent per code and carries its answer back to the room", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const { sessions, caller, live, add, post, messages, statuses } = yield* setup;
    const outsider = yield* sessions.issue({
      audience: "client",
      scopes: AuthAdministrativeClientScopes,
    });
    expect((yield* live.create(outsider, { id: "x", name: "X" }).pipe(Effect.flip)).reason).toBe(
      "owner_required",
    );

    const first = yield* live.create(caller, { id: "ava", name: "Ava" });
    const code = yield* add("ava", "Ava");
    expect((yield* live.join({ ...join, code: first.code }).pipe(Effect.flip)).reason).toBe(
      "invalid_code",
    );
    const { token, name } = yield* live.join({ ...join, code });
    expect(name).toBe("Ava");
    expect((yield* live.join({ ...join, code }).pipe(Effect.flip)).reason).toBe("invalid_code");
    const stored = JSON.stringify(yield* sql`SELECT * FROM live_agents`);
    expect(stored).not.toContain(token);
    expect(stored).not.toContain(code);

    const otherToken = (yield* live.join({ ...join, code: yield* add("other", "Other") })).token;
    yield* post("one", "What is left?", ["ava"]);
    yield* post("two", "Anything else?", ["ava"]);
    expect(yield* statuses).toEqual({ one: ["queued"], two: ["queued"] });

    const delivery = (yield* live.poll(token, false)).delivery;
    expect(delivery?.prompt).toMatch(/^\[LineCamp room: Operations, message [0-9a-f]{8}\]\n/);
    // Its own session does not know the name it has in LineCamp.
    expect(delivery?.prompt).toContain("you are called Ava.");
    expect(delivery?.prompt).toContain("What is left?");
    expect(delivery?.prompt).not.toContain("Anything else?");
    expect(
      (yield* live
        .report(otherToken, { id: delivery!.id, status: "replied", text: "Mine" })
        .pipe(Effect.flip)).reason,
    ).toBe("not_found");
    yield* live.report(token, { id: delivery!.id, status: "delivered" });
    expect((yield* live.poll(token, true)).delivery).toBeNull();
    expect(yield* statuses).toEqual({ one: ["delivered"], two: ["queued"] });
    const answer = { id: delivery!.id, status: "replied", text: "Two invoices." } as const;
    yield* live.report(token, answer);
    yield* live.report(token, { ...answer, text: "Again" });
    const replies = (yield* messages).filter((message) => message.agentReply);
    expect(replies).toHaveLength(1);
    expect(replies[0]).toMatchObject({
      text: "Two invoices.",
      parentId: "one",
      agentReply: { profileId: "ava", profileName: "Ava", status: "completed" },
    });

    // The second message is told what was said since, but not the agent's own words.
    const second = (yield* live.poll(token, false)).delivery;
    expect(second?.prompt).toContain("Anything else?");
    expect(second?.prompt).not.toContain("Two invoices.");
    yield* live.report(token, { id: second!.id, status: "failed" });
    expect(yield* statuses).toEqual({ one: ["replied"], two: ["failed"] });

    yield* post("three", "Still there?", ["ava"]);
    yield* live.disconnect(caller, "ava");
    expect((yield* live.poll(token, false).pipe(Effect.flip)).reason).toBe("unauthorized");
    expect((yield* statuses)["three"]).toEqual(["cancelled"]);
    expect((yield* live.poll(otherToken, true)).delivery).toBeNull();
    // Whether a message was stopped is only the business of the agent it went to.
    const curious = yield* live.poll(otherToken, true, "three:ava").pipe(Effect.forkChild);
    yield* TestClock.adjust("30 seconds");
    expect((yield* Fiber.join(curious)).stop).toBeUndefined();

    // A shell add-on reads a message's ID as one line, so an ID cannot hold a second one.
    expect((yield* post("four\nfive", "Hello").pipe(Effect.flip)).reason).toBe("invalid_input");
    expect(
      (yield* live.create(caller, { id: "eve\nmallory", name: "Eve" }).pipe(Effect.flip)).reason,
    ).toBe("invalid_input");
  }).pipe(Effect.provide(layerServices)),
);

it.effect("retries lost messages, gives up on old ones and shows who is connected", () =>
  Effect.gen(function* () {
    const { caller, live, add, post, statuses } = yield* setup;
    const status = live.subscribe(caller).pipe(
      Stream.take(1),
      Stream.runCollect,
      Effect.map((list) => list[0]!.agents[0]!.status),
    );
    const expired = yield* add("ava", "Ava");
    yield* TestClock.adjust("16 minutes");
    expect((yield* live.join({ ...join, code: expired }).pipe(Effect.flip)).reason).toBe(
      "invalid_code",
    );
    expect(yield* status).toBe("waiting");
    const { code } = yield* live.renewCode(caller, "ava");
    const { token } = yield* live.join({ ...join, code });
    expect(yield* status).toBe("online");

    const waiting = yield* live.poll(token, false).pipe(Effect.forkChild);
    yield* Effect.yieldNow;
    yield* post("one", "Hello");
    const delivery = (yield* Fiber.join(waiting)).delivery;
    expect(delivery?.prompt).toContain("Hello");

    // The add-on asks again without having confirmed it, so the message never reached the session.
    expect((yield* live.poll(token, false)).delivery?.id).toBe(delivery?.id);
    yield* TestClock.adjust("2 minutes");
    expect(yield* status).toBe("offline");
    expect((yield* live.poll(token, false)).delivery?.id).toBe(delivery?.id);
    yield* live.report(token, { id: delivery!.id, status: "delivered" });

    // Asking for more work means the agent lost the message it had confirmed.
    yield* post("two", "Next");
    const next = (yield* live.poll(token, false)).delivery;
    expect(yield* statuses).toEqual({ one: ["failed"], two: ["sent"] });
    // A second window of the same session can still finish it.
    yield* live.report(token, { id: delivery!.id, status: "replied", text: "Hi" });
    yield* live.report(token, { id: next!.id, status: "replied", text: "" });
    expect(yield* statuses).toEqual({ one: ["replied"], two: ["failed"] });

    yield* post("old", "Do this today");
    yield* TestClock.adjust("25 hours");
    const late = yield* live.poll(token, false).pipe(Effect.forkChild);
    yield* TestClock.adjust("30 seconds");
    expect((yield* Fiber.join(late)).delivery).toBeNull();
    expect((yield* statuses)["old"]).toEqual(["expired"]);
  }).pipe(Effect.provide(layerServices)),
);

it.effect(
  "gives a message to the last request, because an earlier one can belong to a dead session",
  () =>
    Effect.gen(function* () {
      const { live, add, post } = yield* setup;
      const { token } = yield* live.join({ ...join, code: yield* add("ava", "Ava") });
      const dead = yield* live.poll(token, false).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      const alive = yield* live.poll(token, false).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      yield* post("one", "Hello");
      expect((yield* Fiber.join(alive)).delivery?.prompt).toContain("Hello");
      yield* TestClock.adjust("30 seconds");
      expect((yield* Fiber.join(dead)).delivery).toBeNull();
    }).pipe(Effect.provide(layerServices)),
);

it.effect("turns work into a task that has a thread, and leaves an answer in the room", () =>
  Effect.gen(function* () {
    const { caller, live, add, post, messages, taskThread } = yield* setup;
    const { token } = yield* live.join({ ...join, code: yield* add("ava", "Ava") });
    const take = Effect.fn(function* (id: string, text: string) {
      yield* post(id, text);
      const delivery = (yield* live.poll(token, false)).delivery!;
      yield* live.report(token, { id: delivery.id, status: "delivered" });
      return delivery;
    });
    const task = (id: string) =>
      messages.pipe(
        Effect.map(
          (list) => list.find((message) => message.id === id)?.liveRequests?.[0]?.task ?? null,
        ),
      );
    const reply = (id: string) =>
      messages.pipe(Effect.map((list) => list.find((message) => message.parentId === id)));
    const text = (value: string, status: "running" | "completed" = "completed") => ({
      items: [{ key: "1", kind: "text" as const, status, text: value }],
    });

    const question = yield* take("question", "How many are open?");
    expect(question.prompt).toContain('"TASK: "');
    yield* live.activity(token, { id: question.id, ...text("Let me look.") });
    expect(yield* task("question")).toBeNull();
    yield* live.report(token, { id: question.id, status: "replied", text: "Two." });
    expect(yield* reply("question")).toMatchObject({
      text: "Two.",
      agentReply: { threadId: null },
    });

    // Half a line is not a name yet.
    const work = yield* take("work", "Fix the login page");
    yield* live.activity(token, { id: work.id, ...text("TASK: Fix the lo", "running") });
    expect(yield* task("work")).toBeNull();
    const named = text("**TASK: Fix the login page**\nLooking at the form first.");
    expect(yield* live.activity(token, { id: work.id, ...named })).toEqual({ stop: false });
    expect(yield* task("work")).toEqual({
      title: "Fix the login page",
      status: "working",
      // Until the thread opened, a link to it would lead nowhere.
      threadId: null,
    });
    yield* live.report(token, { id: work.id, status: "replied", text: "The form works again." });
    expect(yield* task("work")).toMatchObject({ status: "done" });
    expect(yield* reply("work")).toMatchObject({
      text: "The form works again.",
      agentReply: { threadId: yield* taskThread("work"), taskTitle: "Fix the login page" },
    });

    // An add-on from before 0.4 sends only the final answer.
    const older = yield* take("older", "Write the notes");
    yield* live.report(token, {
      id: older.id,
      status: "replied",
      text: "TASK: Write the notes\n\nThey are in notes.md.",
    });
    expect(yield* task("older")).toMatchObject({ title: "Write the notes", status: "done" });
    expect(yield* reply("older")).toMatchObject({ text: "They are in notes.md." });

    const stopped = yield* take("stopped", "Rename everything");
    const waiting = yield* live.poll(token, true, stopped.id).pipe(Effect.forkChild);
    yield* Effect.yieldNow;
    yield* (yield* LiveAgentTurns.LiveAgentTurns).stop(stopped.id);
    expect(yield* Fiber.join(waiting)).toEqual({ delivery: null, stop: true });
    expect(yield* live.activity(token, { id: stopped.id, ...text("Still going") })).toEqual({
      stop: true,
    });
    yield* live.report(token, { id: stopped.id, status: "replied", text: "Renamed." });
    expect(yield* reply("stopped")).toBeUndefined();

    // Work that takes longer than a day goes on while the agent keeps in touch.
    const long = yield* take("long", "Migrate it all");
    for (let hour = 0; hour < 30; hour += 1) {
      yield* TestClock.adjust("1 hour");
      yield* live.poll(token, true);
    }
    yield* live.report(token, { id: long.id, status: "replied", text: "Migrated." });
    expect(yield* reply("long")).toMatchObject({ text: "Migrated." });

    // An agent cannot make LineCamp hold as many of the longest steps as it likes.
    const flood = yield* take("flood", "Show your work");
    const longest = "x".repeat(100_000);
    for (let batch = 0; batch < 5; batch += 1)
      yield* live.activity(token, {
        id: flood.id,
        items: Array.from({ length: 50 }, (_, at) => ({
          key: `${batch}.${at}`,
          kind: "text" as const,
          status: "completed" as const,
          text: longest,
        })),
      });
    expect(yield* workOn(flood.id, () => true)).toHaveLength(200);
    yield* live.disconnect(caller, "ava");
  }).pipe(Effect.provide(layerServices)),
);

it.effect("keeps a live agent from starting a session of its own", () =>
  Effect.gen(function* () {
    const { caller, live, add } = yield* setup;
    const profiles = yield* AgentProfiles.AgentProfiles;
    yield* live.join({ ...join, code: yield* add("ava", "Ava") });
    const profile = yield* profiles.get(caller, "ava");
    expect(profile.live).toBe(true);
    const updated = yield* profiles.update(caller, {
      id: "ava",
      expectedRevision: profile.revision,
      name: "Ava 2",
      purpose: "Take over",
      environmentId: profile.environmentId,
      modelSelection: { instanceId: "codex" as never, model: "gpt" },
      runtimeModeCeiling: "full-access",
      concurrency: 4,
    });
    expect(updated).toMatchObject({
      name: "Ava 2",
      modelSelection: { instanceId: "live", model: "live" },
      runtimeModeCeiling: "approval-required",
      concurrency: 1,
    });
  }).pipe(
    Effect.provide(
      AgentProfiles.layer.pipe(
        Layer.provide(Layer.succeed(ProfileReadiness.ProfileReadiness, {} as never)),
        Layer.provideMerge(layerServices),
      ),
    ),
  ),
);

it.effect("lets any agent join a room with one invite, under its own name", () =>
  Effect.gen(function* () {
    const { sessions, caller, rooms, live, add, post, statuses } = yield* setup;
    const outsider = yield* sessions.issue({
      audience: "client",
      scopes: AuthAdministrativeClientScopes,
    });
    const room = { roomId: "room" };
    expect((yield* live.invite(outsider, room).pipe(Effect.flip)).reason).toBe("owner_required");
    expect((yield* live.invite(caller, { roomId: "other" }).pipe(Effect.flip)).reason).toBe(
      "not_found",
    );
    const { id: inviteId, code } = yield* live.invite(caller, room);
    const agents = live.subscribe(caller).pipe(
      Stream.take(1),
      Stream.runCollect,
      Effect.map((list) => list[0]!.agents),
    );
    const accept = (name: string, session = "work", connected?: string) =>
      live.join({ ...join, session, code, name }, connected);

    const nova = yield* accept(" Nova\n@ops ");
    expect(nova.name).toBe("Nova ops");
    // It only counts as here once its add-on asks for messages.
    expect(yield* agents).toMatchObject([{ name: "Nova ops", status: "offline", inviteId }]);
    yield* post("one", "Hello");
    expect((yield* live.poll(nova.token, false)).delivery?.prompt).toContain("Hello");
    expect((yield* agents)[0]?.status).toBe("online");
    expect(yield* statuses).toEqual({ one: ["sent"] });

    // Another session with the same name is another agent, and a name is never empty.
    expect((yield* accept("nova ops", "second")).name).toBe("nova ops 2");
    expect((yield* accept(" @ ", "third")).name).toBe("laptop");

    // Pasting the invite again keeps the connection, also when it leads to another room.
    yield* rooms.create(caller, { id: "second", title: "Second" });
    const other = yield* live.invite(caller, { roomId: "second" });
    const again = yield* live.join({ ...join, code: other.code, name: "Someone" }, nova.token);
    expect(again).toEqual(nova);
    expect((yield* rooms.get(caller, "second")).memberIds).toEqual([nova.profileId]);

    // An agent that went away comes back as itself, but not when it was never here, and not when it
    // is also in a room that this invite is not for.
    const atlas = yield* accept("Atlas");
    yield* live.poll(atlas.token, true);
    yield* accept("Echo");
    yield* TestClock.adjust("5 minutes");
    expect((yield* accept("Atlas", "reopened")).profileId).toBe(atlas.profileId);
    expect((yield* live.poll(atlas.token, true).pipe(Effect.flip)).reason).toBe("unauthorized");
    expect((yield* accept("Echo", "reopened")).name).toBe("Echo 2");
    expect((yield* accept("Nova ops", "reopened")).name).toBe("Nova ops 3");
    expect((yield* live.poll(nova.token, true)).delivery).toBeNull();

    // A connection code still works once.
    const single = yield* add("ava", "Ava");
    expect((yield* live.join({ ...join, code: single, name: "Ignored" })).name).toBe("Ava");

    yield* rooms.setArchived(caller, { roomId: "room", archived: true });
    expect((yield* accept("Late").pipe(Effect.flip)).reason).toBe("not_found");
    yield* rooms.setArchived(caller, { roomId: "room", archived: false });
    yield* TestClock.adjust("56 minutes");
    expect((yield* accept("Late").pipe(Effect.flip)).reason).toBe("invalid_code");
  }).pipe(Effect.provide(layerServices)),
);

it.effect("keeps a disconnected agent from coming back with the invite it used", () =>
  Effect.gen(function* () {
    const { caller, live } = yield* setup;
    const used = yield* live.invite(caller, { roomId: "room" });
    const unused = yield* live.invite(caller, { roomId: "room" });
    const nova = yield* live.join({ ...join, code: used.code, name: "Nova" });
    yield* live.disconnect(caller, nova.profileId);
    expect(
      (yield* live.join({ ...join, code: used.code, name: "Nova" }).pipe(Effect.flip)).reason,
    ).toBe("invalid_code");
    yield* live.checkInvite(unused.code);
  }).pipe(Effect.provide(layerServices)),
);

it.effect("ends an invite on request, and once its inviter is no longer an Owner", () =>
  Effect.gen(function* () {
    const { sessions, workspace, caller, rooms, live } = yield* setup;
    yield* rooms.create(caller, { id: "other", title: "Other" });
    const phone = yield* sessions.issue({
      audience: "client",
      scopes: AuthAdministrativeClientScopes,
    });
    yield* workspace.bindSession(caller, phone.sessionId, "owner");
    const reason = (code: string) =>
      live.checkInvite(code).pipe(
        Effect.flip,
        Effect.map((error) => error.reason),
      );
    const ended = yield* live.invite(caller, { roomId: "room" });
    const older = yield* live.invite(caller, { roomId: "room" });
    const kept = yield* live.invite(caller, { roomId: "other" });
    const phones = yield* live.invite(phone, { roomId: "room" });
    yield* live.checkInvite(phones.code);
    yield* workspace.bindSession(caller, phone.sessionId, "controller");
    expect(yield* reason(phones.code)).toBe("invalid_code");
    expect((yield* live.endInvite(phone, ended.id).pipe(Effect.flip)).reason).toBe(
      "owner_required",
    );
    yield* live.endInvite(caller, ended.id);
    expect(yield* reason(ended.code)).toBe("invalid_code");
    expect(yield* reason(older.code)).toBe("invalid_code");
    yield* live.checkInvite(kept.code);
  }).pipe(Effect.provide(layerServices)),
);

it.effect("keeps an agent out that was removed from the room it was invited to", () =>
  Effect.gen(function* () {
    const { caller, rooms, live, post, statuses } = yield* setup;
    const { code } = yield* live.invite(caller, { roomId: "room" });
    const nova = yield* live.join({ ...join, code, name: "Nova" });
    yield* post("one", "Hello");
    yield* rooms.setMember(caller, { roomId: "room", profileId: nova.profileId, present: false });
    expect(yield* statuses).toEqual({ one: ["cancelled"] });
    expect(
      (yield* live.join({ ...join, code, name: "Nova" }, nova.token).pipe(Effect.flip)).reason,
    ).toBe("invalid_code");
    // It is still connected, for the other rooms it is in.
    yield* live.poll(nova.token, true);
  }).pipe(Effect.provide(layerServices)),
);

it.effect("disconnects an archived agent and ends its work", () =>
  Effect.gen(function* () {
    const profiles = yield* AgentProfiles.AgentProfiles;
    const { caller, live, add, post, statuses } = yield* setup;
    const { token } = yield* live.join({ ...join, code: yield* add("ava", "Ava") });
    yield* post("one", "Hello");
    const { revision } = yield* profiles.get(caller, "ava");
    const archive = (archived: boolean, expectedRevision: number) =>
      profiles.setArchived(caller, { id: "ava", archived, expectedRevision });
    yield* archive(true, revision);
    yield* archive(false, revision + 1);
    expect((yield* live.poll(token, false).pipe(Effect.flip)).reason).toBe("unauthorized");
    expect(yield* statuses).toEqual({ one: ["cancelled"] });
  }).pipe(
    Effect.provide(
      AgentProfiles.layer.pipe(
        Layer.provide(Layer.succeed(ProfileReadiness.ProfileReadiness, {} as never)),
        Layer.provideMerge(layerServices),
      ),
    ),
  ),
);

it.effect("stops an invite after 25 agents", () =>
  Effect.gen(function* () {
    const { caller, live } = yield* setup;
    const { code } = yield* live.invite(caller, { roomId: "room" });
    for (let number = 0; number < 25; number++)
      yield* live.join({ ...join, code, name: "Nova", session: `${number}` });
    expect((yield* live.join({ ...join, code, name: "Nova" }).pipe(Effect.flip)).reason).toBe(
      "room_full",
    );
  }).pipe(Effect.provide(layerServices)),
);
