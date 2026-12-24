import { expect, it } from "@effect/vitest";
import { AuthAdministrativeClientScopes } from "@linecamp/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as AgentProfiles from "../agents/AgentProfiles.ts";
import * as ProfileReadiness from "../agents/ProfileReadiness.ts";
import { layerServices, setup } from "./LiveAgents.testkit.ts";

const join = { tool: "pi", host: "laptop", session: "work" } as const;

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

    // The add-on never confirmed it, so it goes out again after the lease.
    const early = yield* live.poll(token, false).pipe(Effect.forkChild);
    yield* TestClock.adjust("30 seconds");
    expect((yield* Fiber.join(early)).delivery).toBeNull();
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
