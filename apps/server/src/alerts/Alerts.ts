import { AuthOrchestrationReadScope } from "@linecamp/contracts/auth";
import {
  AlertError,
  type AlertMessage,
  type AlertStatus,
  type AlertSubscription,
} from "@linecamp/contracts/alerts";
import type { AuthSessionId } from "@linecamp/contracts/baseSchemas";
import { PROJECT_URL } from "@linecamp/contracts/homepage";
import { makeDrainableWorker } from "@linecamp/shared/DrainableWorker";
import * as Context from "effect/Context";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as SqlClient from "effect/sql/SqlClient";

import * as CoordinatorAuthorization from "../auth/CoordinatorAuthorization.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as WorkspaceOwner from "../auth/WorkspaceOwner.ts";
import { forkParked } from "../serverActivation.ts";
import {
  encryptPushMessage,
  generateVapidKeys,
  isVapidKeyPair,
  pushServiceOrigin,
  vapidAuthorization,
  type VapidKeys,
} from "./webPush.ts";

type Caller = { readonly sessionId: AuthSessionId };

export interface Alert {
  readonly message: AlertMessage;
  /** Only devices of this person, for what belongs to one person, as a room does. */
  readonly principalId?: string;
}

export class Alerts extends Context.Service<
  Alerts,
  {
    /** The server makes its push key only when a device says it is about to subscribe. */
    readonly status: (
      caller: Caller,
      input?: { readonly toSubscribe?: boolean },
    ) => Effect.Effect<AlertStatus, AlertError>;
    readonly subscribe: (
      caller: Caller,
      subscription: AlertSubscription,
    ) => Effect.Effect<AlertStatus, AlertError>;
    readonly unsubscribe: (caller: Caller) => Effect.Effect<AlertStatus, AlertError>;
    /** Sends one alert to the caller's own device and waits for the push service's answer. */
    readonly test: (caller: Caller) => Effect.Effect<void, AlertError>;
    /** Queues an alert for every device that may see it. */
    readonly send: (alert: Alert) => Effect.Effect<void>;
    /** Resolves once every queued alert has been handed to its push services. */
    readonly drain: Effect.Effect<void>;
  }
>()("linecamp/alerts/Alerts") {}

const VAPID_KEYS_SECRET = "web-push-vapid-keys";
const VapidKeysJson = Schema.fromJsonString(
  Schema.Struct({ publicKey: Schema.String, privateKey: Schema.String }),
);
const decodeVapidKeys = Schema.decodeUnknownOption(VapidKeysJson);
const encodeVapidKeys = Schema.encodeSync(VapidKeysJson);
const encodeMessage = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

/**
 * A push service keeps an alert this long for a device that is off. An hour covers a phone that
 * was out of reach for a while, and an older alert is about work the person has seen since.
 */
const TIME_TO_LIVE_SECONDS = 60 * 60;
const TOKEN_LIFETIME_SECONDS = 12 * 60 * 60;
/** Every alert is padded to this length, so its size says nothing about a title. */
const PADDED_LENGTH = 1024;
const RETRY_DELAYS_MS = [1_000, 5_000] as const;
const TEST_EVERY_MS = 10_000;
/** A push service that refuses a subscription this often in a row will not take it again. */
const REFUSALS_BEFORE_REMOVAL = 5;

// Control characters go, because each would take six bytes once it is written as JSON.
const clip = (text: string | undefined, length: number) => {
  const plain = text?.replaceAll(/[\u0000-\u001f\u007f]+/g, " ").trim();
  return plain === undefined || plain.length <= length ? plain : `${plain.slice(0, length - 1)}…`;
};

/** The message as it is sent: titles cut short, and nothing a push service could read. */
export function alertPayload(message: AlertMessage): Uint8Array {
  const agent = clip(message.a, 60);
  const title = clip(message.t, 120);
  const room = clip(message.r, 80);
  return new TextEncoder().encode(
    encodeMessage({
      k: message.k,
      ...(agent ? { a: agent } : {}),
      ...(title ? { t: title } : {}),
      ...(room ? { r: room } : {}),
      u: message.u,
      g: message.g,
    }),
  );
}

interface SubscriptionRow {
  readonly sessionId: AuthSessionId;
  readonly endpoint: string;
  readonly p256dh: string;
  readonly auth: string;
  readonly refused: number;
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const authorization = yield* CoordinatorAuthorization.CoordinatorAuthorization;
  const owner = yield* WorkspaceOwner.WorkspaceOwner;
  const sessions = yield* SessionStore.SessionStore;
  const http = yield* HttpClient.HttpClient;
  const storage = (cause: unknown) => new AlertError({ reason: "storage_failed", cause });
  const testedAt = new Map<AuthSessionId, number>();

  const readKeys = secrets
    .get(VAPID_KEYS_SECRET)
    .pipe(
      Effect.map(Option.flatMap((bytes) => decodeVapidKeys(new TextDecoder().decode(bytes)))),
      Effect.map(Option.filter(isVapidKeyPair)),
    );
  let cachedKeys: VapidKeys | undefined;
  // Made the first time a device turns alerts on, so a server nobody wants them from has none.
  const keys = Effect.fn("Alerts.keys")(function* () {
    if (cachedKeys !== undefined) return cachedKeys;
    const stored = yield* readKeys;
    if (Option.isSome(stored)) return (cachedKeys = stored.value);
    const fresh = generateVapidKeys();
    const bytes = new TextEncoder().encode(encodeVapidKeys(fresh));
    // A browser's subscription is tied to the key it was made with, so none outlives the key.
    yield* sql`DELETE FROM web_push_subscriptions`;
    if (Option.isSome(yield* secrets.get(VAPID_KEYS_SECRET))) {
      // Unreadable or damaged: nothing else can use it.
      yield* secrets.set(VAPID_KEYS_SECRET, bytes);
      return (cachedKeys = fresh);
    }
    return (cachedKeys = yield* secrets.create(VAPID_KEYS_SECRET, bytes).pipe(
      Effect.as(fresh),
      Effect.catchIf(ServerSecretStore.isSecretAlreadyExistsError, () =>
        readKeys.pipe(
          Effect.flatMap(
            Option.match({
              onSome: Effect.succeed,
              onNone: () => Effect.fail(new AlertError({ reason: "storage_failed" })),
            }),
          ),
        ),
      ),
    ));
  }, Effect.mapError(storage));

  const remove = (sessionId: AuthSessionId, endpoint?: string) =>
    sql`DELETE FROM web_push_subscriptions WHERE session_id = ${sessionId}
      AND (${endpoint ?? null} IS NULL OR endpoint = ${endpoint ?? null})`;

  const mayRead = (sessionId: AuthSessionId) =>
    authorization
      .effectiveScopes({ sessionId, scopes: [AuthOrchestrationReadScope] })
      .pipe(Effect.map((scopes) => scopes.includes(AuthOrchestrationReadScope)));

  const readRow = Effect.fn("Alerts.readRow")(function* (sessionId: AuthSessionId) {
    const rows = yield* sql<SubscriptionRow>`
      SELECT session_id AS "sessionId", endpoint, p256dh, auth, refused
      FROM web_push_subscriptions WHERE session_id = ${sessionId}
    `;
    return rows[0];
  });

  const statusOf = Effect.fn("Alerts.status")(function* (
    caller: Caller,
    input?: { readonly toSubscribe?: boolean },
  ) {
    const key = input?.toSubscribe
      ? yield* keys()
      : (cachedKeys ?? Option.getOrUndefined(yield* readKeys.pipe(Effect.mapError(storage))));
    const row = yield* readRow(caller.sessionId).pipe(Effect.mapError(storage));
    return { publicKey: key?.publicKey ?? null, endpoint: row?.endpoint ?? null };
  });

  type Delivery = "sent" | "gone" | "refused" | "failed";
  const deliver = Effect.fn("Alerts.deliver")(function* (
    row: SubscriptionRow,
    message: AlertMessage,
  ) {
    const origin = pushServiceOrigin(row.endpoint);
    if (origin === null) return "gone" as Delivery;
    const payload = alertPayload(message);
    // A longer one would show its length, and the fault is the alert's, not the device's.
    if (payload.length > PADDED_LENGTH) {
      yield* Effect.logWarning("an alert was too long to send", { kind: message.k });
      return "failed" as Delivery;
    }
    const vapid = yield* keys();
    const body = yield* Effect.try({
      try: () =>
        encryptPushMessage({
          p256dh: Buffer.from(row.p256dh, "base64url"),
          auth: Buffer.from(row.auth, "base64url"),
          payload,
          padTo: PADDED_LENGTH,
        }),
      catch: () => undefined,
    }).pipe(Effect.option);
    if (Option.isNone(body)) return "failed" as Delivery;
    const now = yield* DateTime.now;
    const request = HttpClientRequest.post(row.endpoint).pipe(
      HttpClientRequest.setHeaders({
        Authorization: vapidAuthorization({
          keys: vapid,
          audience: origin,
          subject: PROJECT_URL,
          expiresAtSeconds: Math.floor(now.epochMilliseconds / 1000) + TOKEN_LIFETIME_SECONDS,
        }),
        "Content-Encoding": "aes128gcm",
        TTL: String(TIME_TO_LIVE_SECONDS),
        Urgency: "high",
      }),
      HttpClientRequest.bodyUint8Array(body.value, "application/octet-stream"),
    );
    for (let attempt = 0; ; attempt += 1) {
      const status = yield* http.execute(request).pipe(
        Effect.map((response) => response.status),
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
        // A trace would keep the device's push address, and hand the push service a trace header.
        Effect.provideService(HttpClient.TracerPropagationEnabled, false),
        Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
        Effect.timeout("10 seconds"),
        Effect.orElseSucceed(() => 0),
      );
      if (status >= 200 && status < 300) return "sent" as Delivery;
      if (status === 404 || status === 410) return "gone" as Delivery;
      if (status === 401 || status === 403) {
        yield* Effect.logWarning("a push service refused an alert", { origin, status });
        return "refused" as Delivery;
      }
      // No answer at all is tried once more, so an address that leads nowhere holds up little.
      const delay = status === 0 && attempt > 0 ? undefined : RETRY_DELAYS_MS[attempt];
      // Anything else in the 400s will fail the same way again.
      if (delay === undefined || (status >= 400 && status < 500 && status !== 429)) {
        yield* Effect.logWarning("a push service did not take an alert", { origin, status });
        return "failed" as Delivery;
      }
      yield* Effect.sleep(delay);
    }
  });

  // Only ever the endpoint that was tried: the device may have subscribed again meanwhile.
  const tidy = Effect.fn("Alerts.tidy")(function* (row: SubscriptionRow, delivery: Delivery) {
    if (delivery === "gone") return yield* remove(row.sessionId, row.endpoint);
    if (delivery === "refused") {
      // A refusal is about this subscription or the key it was made for, and does not pass.
      yield* sql`UPDATE web_push_subscriptions SET refused = refused + 1
        WHERE session_id = ${row.sessionId} AND endpoint = ${row.endpoint}`;
      return yield* sql`DELETE FROM web_push_subscriptions
        WHERE session_id = ${row.sessionId} AND endpoint = ${row.endpoint}
          AND refused >= ${REFUSALS_BEFORE_REMOVAL}`;
    }
    if (delivery === "sent" && row.refused > 0)
      yield* sql`UPDATE web_push_subscriptions SET refused = 0
        WHERE session_id = ${row.sessionId} AND endpoint = ${row.endpoint}`;
  });
  const deliverAndTidy = (row: SubscriptionRow, message: AlertMessage) =>
    deliver(row, message).pipe(Effect.tap((delivery) => tidy(row, delivery)));

  const removeDeadSessions = Effect.gen(function* () {
    const now = DateTime.formatIso(yield* DateTime.now);
    yield* sql`DELETE FROM web_push_subscriptions WHERE session_id NOT IN (
      SELECT session_id FROM auth_sessions WHERE revoked_at IS NULL AND expires_at > ${now}
    )`;
  });

  /** The devices an alert may go to, asked again for every alert: a role can change at any time. */
  const recipients = Effect.fn("Alerts.recipients")(function* (principalId: string | undefined) {
    yield* removeDeadSessions;
    const rows = yield* sql<SubscriptionRow>`
      SELECT session_id AS "sessionId", endpoint, p256dh, auth, refused
      FROM web_push_subscriptions ORDER BY created_at, session_id
    `;
    const allowed: Array<SubscriptionRow> = [];
    const endpoints = new Set<string>();
    for (const row of rows) {
      // A check that cannot be made sends nothing and keeps the row.
      const reads = yield* mayRead(row.sessionId).pipe(Effect.option);
      if (Option.isNone(reads)) continue;
      if (!reads.value) {
        yield* remove(row.sessionId);
        continue;
      }
      if (principalId !== undefined) {
        const person = yield* owner
          .requireWorkspaceAccess(
            { sessionId: row.sessionId, scopes: [AuthOrchestrationReadScope] },
            [AuthOrchestrationReadScope],
          )
          .pipe(Effect.option);
        if (Option.isNone(person) || person.value.principalId !== principalId) continue;
      }
      // A browser paired twice has two devices and one subscription.
      const subscription = `${row.endpoint} ${row.p256dh}`;
      if (endpoints.has(subscription)) continue;
      endpoints.add(subscription);
      allowed.push(row);
    }
    return allowed;
  });

  const worker = yield* makeDrainableWorker((alert: Alert) =>
    recipients(alert.principalId).pipe(
      Effect.flatMap((rows) =>
        Effect.forEach(rows, (row) => deliverAndTidy(row, alert.message), {
          concurrency: 4,
          discard: true,
        }),
      ),
      Effect.catchCause((cause) => Effect.logWarning("an alert could not be sent", { cause })),
    ),
  );

  // A device that is unpaired loses its alerts at once, not at the next one.
  yield* forkParked(
    removeDeadSessions.pipe(
      Effect.ignore,
      Effect.andThen(
        Stream.runForEach(sessions.streamChanges, (change) =>
          change.type === "clientRemoved"
            ? remove(change.sessionId).pipe(Effect.ignore)
            : Effect.void,
        ),
      ),
    ),
  );

  return Alerts.of({
    status: statusOf,
    subscribe: Effect.fn("Alerts.subscribe")(function* (caller, subscription) {
      if (pushServiceOrigin(subscription.endpoint) === null)
        return yield* new AlertError({ reason: "unsupported_push_service" });
      const row = { sessionId: caller.sessionId, ...subscription, refused: 0 };
      // Encrypting once proves the key is a point on the curve and the secret has its length.
      yield* Effect.try({
        try: () =>
          encryptPushMessage({
            p256dh: Buffer.from(row.p256dh, "base64url"),
            auth: Buffer.from(row.auth, "base64url"),
            payload: new Uint8Array(),
          }),
        catch: (cause) => new AlertError({ reason: "invalid_subscription", cause }),
      });
      if (!(yield* mayRead(caller.sessionId).pipe(Effect.orElseSucceed(() => false))))
        return yield* new AlertError({ reason: "not_allowed" });
      yield* keys();
      const now = DateTime.formatIso(yield* DateTime.now);
      yield* sql`
        INSERT INTO web_push_subscriptions (session_id, endpoint, p256dh, auth, created_at)
        VALUES (${row.sessionId}, ${row.endpoint}, ${row.p256dh}, ${row.auth}, ${now})
        ON CONFLICT (session_id) DO UPDATE SET
          endpoint = excluded.endpoint, p256dh = excluded.p256dh, auth = excluded.auth,
          created_at = excluded.created_at, refused = 0
      `.pipe(Effect.mapError(storage));
      return yield* statusOf(caller);
    }),
    unsubscribe: Effect.fn("Alerts.unsubscribe")(function* (caller) {
      yield* remove(caller.sessionId).pipe(Effect.mapError(storage));
      return yield* statusOf(caller);
    }),
    test: Effect.fn("Alerts.test")(function* (caller) {
      const row = yield* readRow(caller.sessionId).pipe(Effect.mapError(storage));
      if (row === undefined) return yield* new AlertError({ reason: "not_subscribed" });
      if (!(yield* mayRead(caller.sessionId).pipe(Effect.orElseSucceed(() => false))))
        return yield* new AlertError({ reason: "not_allowed" });
      // Each test is a request to a push service signed with this server's key.
      const now = yield* Clock.currentTimeMillis;
      for (const [sessionId, at] of testedAt)
        if (now - at >= TEST_EVERY_MS) testedAt.delete(sessionId);
      if (testedAt.has(caller.sessionId))
        return yield* new AlertError({ reason: "delivery_failed" });
      testedAt.set(caller.sessionId, now);
      const delivery = yield* deliverAndTidy(row, { k: "test", u: "/", g: "test" }).pipe(
        Effect.mapError((cause) => new AlertError({ reason: "delivery_failed", cause })),
      );
      if (delivery === "gone") return yield* new AlertError({ reason: "not_subscribed" });
      if (delivery !== "sent") return yield* new AlertError({ reason: "delivery_failed" });
    }),
    send: worker.enqueue,
    drain: worker.drain,
  });
});

export const layer = Layer.effect(Alerts, make);
