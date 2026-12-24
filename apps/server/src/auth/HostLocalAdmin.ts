import type { AuthEnvironmentScope } from "@linecamp/contracts/auth";
import type { AuthSessionId } from "@linecamp/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as AuthSessions from "../persistence/AuthSessions.ts";
import * as SessionStore from "./SessionStore.ts";

export class HostLocalAdminRequiredError extends Schema.TaggedError<HostLocalAdminRequiredError>()(
  "HostLocalAdminRequiredError",
  {},
) {
  override get message(): string {
    return "Host-local administration is required.";
  }
}

export class HostLocalAdminStorageError extends Schema.TaggedError<HostLocalAdminStorageError>()(
  "HostLocalAdminStorageError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Host-local administration storage failed.";
  }
}

type Caller = {
  readonly sessionId: AuthSessionId;
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
};
const decodeExpiry = Schema.decodeEffect(Schema.DateTimeUtcFromString);
export class HostLocalAdmin extends Context.Service<
  HostLocalAdmin,
  {
    readonly issue: (
      scopes: ReadonlyArray<AuthEnvironmentScope>,
    ) => Effect.Effect<SessionStore.IssuedSession, HostLocalAdminStorageError>;
    readonly scoped: (
      scopes: ReadonlyArray<AuthEnvironmentScope>,
    ) => Effect.Effect<SessionStore.IssuedSession, HostLocalAdminStorageError, Scope.Scope>;
    readonly awaitInvalidation: (
      caller: Caller,
      requiredScopes?: ReadonlyArray<AuthEnvironmentScope>,
    ) => Effect.Effect<void, HostLocalAdminStorageError>;
    readonly requireHostLocalAdmin: (
      caller: Caller,
      requiredScopes: ReadonlyArray<AuthEnvironmentScope>,
    ) => Effect.Effect<void, HostLocalAdminRequiredError | HostLocalAdminStorageError>;
  }
>()("linecamp/auth/HostLocalAdmin") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const sessions = yield* SessionStore.SessionStore;
  const rows = yield* AuthSessions.AuthSessionRepository;
  const storageError = (cause: unknown) => new HostLocalAdminStorageError({ cause });

  // Only host code can mint this provenance. It never travels in session claims or client metadata.
  const issue = Effect.fn("HostLocalAdmin.issue")(function* (
    scopes: ReadonlyArray<AuthEnvironmentScope>,
  ) {
    return yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const session = yield* sessions.issue({
            subject: "cli",
            audience: "agent",
            scopes,
            method: "bearer-access-token",
            client: { label: "linecamp cli", deviceType: "bot" },
            ttl: Duration.minutes(2),
          });
          yield* sql`INSERT INTO host_local_admin_sessions (session_id, expires_at)
      VALUES (${session.sessionId}, ${DateTime.formatIso(session.expiresAt)})`;
          return session;
        }),
      )
      .pipe(Effect.mapError(storageError));
  });

  const scoped = Effect.fn("HostLocalAdmin.scoped")(function* (
    scopes: ReadonlyArray<AuthEnvironmentScope>,
  ) {
    return yield* Effect.acquireRelease(issue(scopes), (session) =>
      sessions.revoke(session.sessionId).pipe(Effect.ignore({ log: true })),
    );
  });

  const requireAuthority = Effect.fn("HostLocalAdmin.requireAuthority")(function* (
    caller: Caller,
    requiredScopes: ReadonlyArray<AuthEnvironmentScope>,
  ) {
    const row = yield* rows
      .getById({ sessionId: caller.sessionId })
      .pipe(Effect.mapError(storageError));
    const now = yield* DateTime.now;
    const provenance = yield* sql<{ readonly expiresAt: string }>`
      SELECT expires_at AS "expiresAt" FROM host_local_admin_sessions
      WHERE session_id = ${caller.sessionId}`.pipe(Effect.mapError(storageError));
    const marker = provenance[0];
    if (
      Option.isNone(row) ||
      row.value.revokedAt !== null ||
      row.value.expiresAt.epochMilliseconds <= now.epochMilliseconds ||
      marker === undefined ||
      !requiredScopes.every(
        (scope) => caller.scopes.includes(scope) && row.value.scopes.includes(scope),
      )
    ) {
      return yield* new HostLocalAdminRequiredError({});
    }
    const markerExpiry = yield* decodeExpiry(marker.expiresAt).pipe(Effect.mapError(storageError));
    if (markerExpiry.epochMilliseconds <= now.epochMilliseconds)
      return yield* new HostLocalAdminRequiredError({});
    return Math.min(row.value.expiresAt.epochMilliseconds, markerExpiry.epochMilliseconds);
  });

  const requireHostLocalAdmin = Effect.fn("HostLocalAdmin.requireHostLocalAdmin")(
    (caller: Caller, requiredScopes: ReadonlyArray<AuthEnvironmentScope>) =>
      requireAuthority(caller, requiredScopes).pipe(Effect.asVoid),
  );

  const awaitInvalidation = Effect.fn("HostLocalAdmin.awaitInvalidation")(function* (
    caller: Caller,
    requiredScopes: ReadonlyArray<AuthEnvironmentScope> = [],
  ) {
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const changes = yield* sessions.subscribeChanges;
        while (true) {
          const deadline = yield* requireAuthority(caller, requiredScopes).pipe(
            Effect.asSome,
            Effect.catchTags({ HostLocalAdminRequiredError: () => Effect.succeedNone }),
          );
          if (Option.isNone(deadline)) return;
          const now = yield* DateTime.now;
          const remaining = deadline.value - now.epochMilliseconds;
          if (remaining <= 0) return;
          yield* Effect.raceFirst(PubSub.take(changes), Effect.sleep(Duration.millis(remaining)));
        }
      }),
    );
  });
  return HostLocalAdmin.of({ issue, scoped, requireHostLocalAdmin, awaitInvalidation });
});

export const layer = Layer.effect(HostLocalAdmin, make);
