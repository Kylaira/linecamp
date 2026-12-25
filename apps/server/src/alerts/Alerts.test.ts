import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { AuthAdministrativeClientScopes } from "@linecamp/contracts/auth";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as CoordinatorAuthorization from "../auth/CoordinatorAuthorization.ts";
import * as CoordinatorPolicy from "../auth/CoordinatorPolicy.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as WorkspaceOwner from "../auth/WorkspaceOwner.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as Alerts from "./Alerts.ts";
import { makeTestBrowser } from "./webPush.testkit.ts";

interface Push {
  readonly endpoint: string;
  readonly headers: Headers;
  readonly body: Uint8Array;
}

/** The push services, answering each endpoint with the status the test gives it. */
function makePushServices() {
  const pushes: Array<Push> = [];
  const answers = new Map<string, number>();
  const fetch: typeof globalThis.fetch = Object.assign(
    (
      input: Parameters<typeof globalThis.fetch>[0],
      init?: Parameters<typeof globalThis.fetch>[1],
    ) => {
      const endpoint = String(input);
      if (!(init?.body instanceof Uint8Array) || init.redirect !== "error") {
        return Promise.reject(new Error("Expected an encrypted body and no redirects"));
      }
      pushes.push({ endpoint, headers: new Headers(init.headers), body: init.body });
      return Promise.resolve(new Response(null, { status: answers.get(endpoint) ?? 201 }));
    },
    { preconnect: () => {} },
  );
  return { pushes, answers, fetch };
}

const testLayer = Alerts.layer.pipe(
  Layer.provideMerge(CoordinatorAuthorization.layer),
  Layer.provideMerge(CoordinatorPolicy.layer),
  Layer.provideMerge(WorkspaceOwner.layer),
  Layer.provideMerge(SessionStore.layer),
  Layer.provideMerge(Sqlite.layerMemory),
  Layer.provideMerge(ServerSecretStore.layer),
  Layer.provide(FetchHttpClient.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "lc-alerts-test-" })),
  Layer.provide(NodeServices.layer),
  Layer.provide(NodeCrypto.layer),
);
const client = { audience: "client", scopes: AuthAdministrativeClientScopes } as const;
const FCM = "https://fcm.googleapis.com/fcm/send/";
const thread = {
  k: "finished",
  a: "Claude",
  t: "Fix login test",
  u: "/threads/e/t",
  g: "thread:t",
};

const subscribedEndpoints = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly endpoint: string }>`
    SELECT endpoint FROM web_push_subscriptions ORDER BY endpoint
  `;
  return rows.map((row) => row.endpoint.slice(FCM.length));
});

it.effect("keeps one subscription per device and sends what only its browser can read", () => {
  const services = makePushServices();
  return Effect.gen(function* () {
    const sessions = yield* SessionStore.SessionStore;
    const alerts = yield* Alerts.Alerts;
    const laptop = yield* sessions.issue(client);
    const phone = yield* sessions.issue(client);
    const chrome = makeTestBrowser(`${FCM}laptop`);

    // A server nobody has asked for alerts has no push key.
    expect(yield* alerts.status(laptop)).toEqual({ publicKey: null, endpoint: null });
    const publicKey = (yield* alerts.status(laptop, { toSubscribe: true })).publicKey!;
    expect(Buffer.from(publicKey, "base64url")).toHaveLength(65);
    expect((yield* alerts.test(laptop).pipe(Effect.flip)).reason).toBe("not_subscribed");

    // A device cannot make the server call an address of its choosing, or store a key that is none.
    for (const endpoint of ["https://attacker.example/push", "http://127.0.0.1:8080/"]) {
      expect(
        (yield* alerts.subscribe(laptop, { ...chrome.subscription, endpoint }).pipe(Effect.flip))
          .reason,
      ).toBe("unsupported_push_service");
    }
    expect(
      (yield* alerts
        .subscribe(laptop, { ...chrome.subscription, p256dh: "AAAA" })
        .pipe(Effect.flip)).reason,
    ).toBe("invalid_subscription");
    expect(yield* subscribedEndpoints).toEqual([]);

    expect(yield* alerts.subscribe(laptop, chrome.subscription)).toEqual({
      publicKey,
      endpoint: `${FCM}laptop`,
    });
    // A subscription belongs to the device that made it: another device neither sees nor moves it.
    expect((yield* alerts.status(phone)).endpoint).toBeNull();
    yield* alerts.unsubscribe(phone);
    expect(yield* subscribedEndpoints).toEqual(["laptop"]);

    yield* alerts.send({
      message: { ...thread, a: "A".repeat(500), t: "T".repeat(500) } as never,
    });
    yield* alerts.drain;
    const [push] = services.pushes;
    expect(push?.endpoint).toBe(`${FCM}laptop`);
    expect(push?.headers.get("content-encoding")).toBe("aes128gcm");
    expect(push?.headers.get("ttl")).toBe("3600");
    expect(push?.headers.get("authorization")).toMatch(
      new RegExp(`^vapid t=[\\w-]+\\.[\\w-]+\\.[\\w-]+, k=${publicKey}$`),
    );
    const sent = JSON.parse(chrome.read(push!.body));
    expect(Object.keys(sent)).toEqual(["k", "a", "t", "u", "g"]);
    expect([sent.a.length, sent.t.length]).toEqual([60, 120]);

    // Every alert has one length on the wire, whatever it says.
    yield* alerts.test(laptop);
    expect(JSON.parse(chrome.read(services.pushes[1]!.body))).toEqual({
      k: "test",
      u: "/",
      g: "test",
    });
    expect(services.pushes[1]!.body).toHaveLength(push!.body.length);
    // One too long to hide its length is not sent, and costs the device nothing.
    yield* alerts.send({ message: { ...thread, u: `/${"x".repeat(2000)}` } as never });
    yield* alerts.send({ message: { ...thread, t: "\u0001".repeat(120) } as never });
    yield* alerts.drain;
    expect(services.pushes).toHaveLength(3);
    expect(services.pushes[2]!.body).toHaveLength(push!.body.length);
    expect(yield* subscribedEndpoints).toEqual(["laptop"]);

    // Subscribing again replaces the device's browser, and turning alerts off removes it.
    const firefox = makeTestBrowser("https://updates.push.services.mozilla.com/wpush/v2/laptop");
    yield* alerts.subscribe(laptop, firefox.subscription);
    expect((yield* alerts.status(laptop)).endpoint).toBe(firefox.subscription.endpoint);
    expect((yield* alerts.unsubscribe(laptop)).endpoint).toBeNull();
    expect(yield* subscribedEndpoints).toEqual([]);
    services.pushes.length = 0;
    yield* alerts.send({ message: thread as never });
    yield* alerts.drain;
    expect(services.pushes).toEqual([]);
  }).pipe(Effect.provide(testLayer), Effect.provideService(FetchHttpClient.Fetch, services.fetch));
});

it.effect("stops alerts for a device that is gone, loses its role or whose browser left", () => {
  const services = makePushServices();
  return Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const sessions = yield* SessionStore.SessionStore;
    const owner = yield* WorkspaceOwner.WorkspaceOwner;
    const alerts = yield* Alerts.Alerts;
    const names = [
      "owner",
      "viewer",
      "lowered",
      "legacy",
      "revoked",
      "removed",
      "unpaired",
      "stranger",
      "expired",
      "gone",
    ];
    const devices = new Map<string, Effect.Success<ReturnType<typeof sessions.issue>>>();
    for (const name of names) {
      // One paired before roles existed has no audience on record.
      const session = yield* sessions.issue(name === "legacy" ? { scopes: client.scopes } : client);
      devices.set(name, session);
      yield* alerts.subscribe(session, makeTestBrowser(`${FCM}${name}`).subscription);
    }
    const device = (name: string) => devices.get(name)!;
    const sentTo = (alert: Alerts.Alert) =>
      Effect.gen(function* () {
        services.pushes.length = 0;
        yield* alerts.send(alert);
        yield* alerts.drain;
        return services.pushes.map((push) => push.endpoint.slice(FCM.length)).toSorted();
      });

    yield* owner.claim(device("owner"));
    for (const name of ["viewer", "revoked"]) {
      yield* owner.bindSession(device("owner"), device(name).sessionId, "viewer");
    }
    yield* owner.bindSession(device("owner"), device("lowered").sessionId, "controller");
    const { principalId } = yield* owner.requireOwner(device("owner"));
    expect(yield* sentTo({ message: thread as never })).toEqual(names.toSorted());

    // Every role may read, the lowest too, so a device made a Viewer keeps its alerts.
    // Only taking the role away, or Private mode for a device without one, stops them.
    yield* owner.bindSession(device("owner"), device("lowered").sessionId, "viewer");
    expect(yield* sentTo({ message: thread as never })).toEqual(names.toSorted());

    // The push service says the browser is gone: with 404 or 410, and only then.
    services.answers.set(`${FCM}gone`, 410);
    services.answers.set(`${FCM}expired`, 404);
    services.answers.set(`${FCM}stranger`, 403);
    yield* sentTo({ message: thread as never });
    expect(yield* subscribedEndpoints).toEqual(
      names.filter((name) => name !== "gone" && name !== "expired").toSorted(),
    );
    services.answers.clear();

    // Taking a device's role away removes its subscription at once, before any alert.
    // So does removing one that never had a role.
    for (const name of ["revoked", "removed"]) {
      yield* owner.unbindSession(device("owner"), device(name).sessionId);
      expect(yield* subscribedEndpoints).not.toContain(name);
    }
    yield* sessions.revoke(device("unpaired").sessionId);
    const left = ["legacy", "lowered", "owner", "stranger", "viewer"];
    expect(yield* sentTo({ message: thread as never })).toEqual(left);
    expect(yield* subscribedEndpoints).toEqual(left);

    // What belongs to one person goes to that person's devices only.
    expect(yield* sentTo({ message: thread as never, principalId })).toEqual(left);
    expect(yield* sentTo({ message: thread as never, principalId: "someone-else" })).toEqual([]);

    // Private mode admits only devices with a role, so the others stop and are forgotten.
    yield* sql`UPDATE coordinator_policy SET enabled = 1, revision = revision + 1`;
    yield* (yield* CoordinatorPolicy.CoordinatorPolicy).reload;
    expect((yield* alerts.test(device("stranger")).pipe(Effect.flip)).reason).toBe("not_allowed");
    expect(
      (yield* alerts
        .subscribe(device("stranger"), makeTestBrowser(`${FCM}again`).subscription)
        .pipe(Effect.flip)).reason,
    ).toBe("not_allowed");
    expect(yield* sentTo({ message: thread as never })).toEqual(["lowered", "owner", "viewer"]);
    expect(yield* subscribedEndpoints).toEqual(["lowered", "owner", "viewer"]);

    // A subscription the push service refuses five times in a row is removed, so the server
    // stops knocking. One alert that gets through in between starts the count again.
    const refuse = (times: number) =>
      Effect.gen(function* () {
        services.answers.set(`${FCM}viewer`, 403);
        for (let sent = 0; sent < times; sent += 1) yield* sentTo({ message: thread as never });
        services.answers.delete(`${FCM}viewer`);
      });
    yield* refuse(4);
    yield* sentTo({ message: thread as never });
    yield* refuse(4);
    expect(yield* subscribedEndpoints).toEqual(["lowered", "owner", "viewer"]);
    yield* refuse(5);
    expect(yield* subscribedEndpoints).toEqual(["lowered", "owner"]);

    // A push service in trouble is tried again, then given up on without losing the device.
    services.answers.set(`${FCM}owner`, 503);
    const failing = yield* alerts.test(device("owner")).pipe(Effect.flip, Effect.forkChild);
    yield* TestClock.adjust("1 second");
    yield* TestClock.adjust("5 seconds");
    expect((yield* Fiber.join(failing)).reason).toBe("delivery_failed");
    expect(services.pushes.filter((push) => push.endpoint === `${FCM}owner`)).toHaveLength(4);
    expect(yield* subscribedEndpoints).toEqual(["lowered", "owner"]);

    // A device gets one test every ten seconds, so it cannot make the server knock at will.
    expect((yield* alerts.test(device("owner")).pipe(Effect.flip)).reason).toBe("delivery_failed");
    expect(services.pushes.filter((push) => push.endpoint === `${FCM}owner`)).toHaveLength(4);
  }).pipe(Effect.provide(testLayer), Effect.provideService(FetchHttpClient.Fetch, services.fetch));
});
