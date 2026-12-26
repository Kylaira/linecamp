import type { AuthEnvironmentScope } from "@linecamp/contracts/auth";
import type { AuthSessionId } from "@linecamp/contracts/baseSchemas";
import {
  type WorkspaceOwnerAccess,
  type WorkspaceOwnerBinding,
  type WorkspaceOwnerClient,
  WorkspaceOwnerError,
  type WorkspaceOwnerStatus,
  type WorkspaceRole,
  workspaceRoleAllowsScope,
} from "@linecamp/contracts/workspaceOwner";
import * as Stream from "effect/Stream";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import type { PairingRoleGrant } from "../persistence/AuthPairingLinks.ts";
import * as AuthSessions from "../persistence/AuthSessions.ts";
import type { AuthenticatedSession } from "./EnvironmentAuth.ts";
import * as HostLocalAdmin from "./HostLocalAdmin.ts";
import * as SessionStore from "./SessionStore.ts";

type Caller = Pick<AuthenticatedSession, "sessionId" | "scopes">;
type Owner = {
  readonly role: WorkspaceRole;
  readonly principalId: string;
  readonly sessionId: AuthSessionId;
  readonly bindingRevision: string;
  /** False while the client only has the default access of a device without a role. */
  readonly assigned: boolean;
};
/** A paired client that no owner has given a role to can read and nothing else. */
const UNASSIGNED_ROLE: WorkspaceRole = "viewer";
const UNASSIGNED_REVISION = "unassigned";
const ROLE_RANK: Record<WorkspaceRole, number> = { viewer: 0, controller: 1, owner: 2 };
export class WorkspaceOwner extends Context.Service<
  WorkspaceOwner,
  {
    readonly subscribeAccess: (
      caller: Caller,
    ) => Stream.Stream<WorkspaceOwnerAccess, WorkspaceOwnerError>;
    readonly status: (caller: Caller) => Effect.Effect<WorkspaceOwnerStatus, WorkspaceOwnerError>;
    readonly requireWorkspaceAccess: (
      caller: Caller,
      requiredScopes?: ReadonlyArray<AuthEnvironmentScope>,
    ) => Effect.Effect<Owner, WorkspaceOwnerError>;
    /** Resolves once ownership decides what this client may do, through its role or the default. */
    readonly awaitWorkspaceBinding: (caller: Caller) => Effect.Effect<void, WorkspaceOwnerError>;
    readonly awaitWorkspaceInvalidation: (
      caller: Caller,
      expectedBindingRevision?: string,
      requiredScopes?: ReadonlyArray<AuthEnvironmentScope>,
    ) => Effect.Effect<void, WorkspaceOwnerError>;
    readonly requireOwner: (
      caller: Caller,
      requiredScopes?: ReadonlyArray<AuthEnvironmentScope>,
    ) => Effect.Effect<Owner, WorkspaceOwnerError>;
    readonly claim: (caller: Caller) => Effect.Effect<WorkspaceOwnerStatus, WorkspaceOwnerError>;
    readonly listBindings: (
      caller: Caller,
    ) => Effect.Effect<ReadonlyArray<WorkspaceOwnerBinding>, WorkspaceOwnerError>;
    readonly listClients: (
      caller: Caller,
    ) => Effect.Effect<ReadonlyArray<WorkspaceOwnerClient>, WorkspaceOwnerError>;
    readonly bindSession: (
      caller: Caller,
      sessionId: AuthSessionId,
      role?: WorkspaceRole,
    ) => Effect.Effect<void, WorkspaceOwnerError>;
    readonly recoverSession: (
      caller: Caller,
      sessionId: AuthSessionId,
      role?: WorkspaceRole,
      confirmLegacyClient?: boolean,
    ) => Effect.Effect<void, WorkspaceOwnerError | HostLocalAdmin.HostLocalAdminRequiredError>;
    /** What pairing a device would do now, so whoever makes a code can be told. */
    readonly pairingOutlook: Effect.Effect<
      {
        readonly claimed: boolean;
        /** Nobody is signed in, so a device paired without a role becomes the owner. */
        readonly nextDeviceOwns: boolean;
      },
      WorkspaceOwnerError
    >;
    /**
     * Gives a device that just paired its role: the one its code carries, the one the session it
     * replaces held if that is higher, or owner when the code was made on the server and no other
     * device is signed in. Any other device stays without one.
     */
    readonly admitPairedSession: (input: {
      readonly session: Caller;
      readonly roleGrant?: PairingRoleGrant | undefined;
      /** The live session this browser held until now. */
      readonly replacedSessionId?: AuthSessionId | undefined;
      /** Paired by a pairing or startup code, not by a linked server, Connect or the desktop app. */
      readonly isPlainDevice: boolean;
      /** Someone on the server itself made the code, not a signed-in device. */
      readonly madeOnServer: boolean;
    }) => Effect.Effect<void, WorkspaceOwnerError>;
    readonly unbindSession: (
      caller: Caller,
      sessionId: AuthSessionId,
    ) => Effect.Effect<void, WorkspaceOwnerError>;
    readonly awaitInvalidation: (
      caller: Caller,
      expectedBindingRevision?: string,
      requiredScopes?: ReadonlyArray<AuthEnvironmentScope>,
    ) => Effect.Effect<void, WorkspaceOwnerError>;
  }
>()("linecamp/auth/WorkspaceOwner") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* AuthSessions.AuthSessionRepository;
  const sessions = yield* SessionStore.SessionStore;
  const hostAdmin = yield* HostLocalAdmin.HostLocalAdmin;
  const random = yield* SecureRandom.SecureRandom;
  const changes = yield* PubSub.unbounded<AuthSessionId | undefined>();
  const writes: ReadonlyArray<AuthEnvironmentScope> = ["access:write", "orchestration:operate"];
  const storageError = (cause: unknown) =>
    new WorkspaceOwnerError({ reason: "storage_failed", cause });
  const readSession = Effect.fn("WorkspaceOwner.readSession")(function* (sessionId: AuthSessionId) {
    return yield* rows.getById({ sessionId }).pipe(Effect.mapError(storageError));
  });
  const activeClient = Effect.fn("WorkspaceOwner.activeClient")(function* (
    sessionId: AuthSessionId,
    allowUnclassified = false,
  ) {
    const row = yield* readSession(sessionId);
    const now = yield* DateTime.now;
    if (
      Option.isNone(row) ||
      row.value.revokedAt !== null ||
      row.value.expiresAt.epochMilliseconds <= now.epochMilliseconds
    )
      return yield* new WorkspaceOwnerError({ reason: "session_unavailable" });
    if (row.value.audience === "unknown" && !allowUnclassified)
      return yield* new WorkspaceOwnerError({ reason: "fresh_pairing_required" });
    if (row.value.audience !== "client" && row.value.audience !== "unknown")
      return yield* new WorkspaceOwnerError({ reason: "session_unavailable" });
    return row.value;
  });
  const checkScopes = Effect.fn("WorkspaceOwner.checkScopes")(function* (
    caller: Caller,
    required: ReadonlyArray<AuthEnvironmentScope>,
    allowUnclassified = false,
  ) {
    const row = yield* activeClient(caller.sessionId, allowUnclassified);
    if (!required.every((scope) => caller.scopes.includes(scope) && row.scopes.includes(scope)))
      return yield* new WorkspaceOwnerError({ reason: "owner_required" });
    return row;
  });
  const readOwner = sql<{
    readonly principalId: string;
  }>`SELECT principal_id AS "principalId" FROM workspace_owner WHERE singleton = 1`.pipe(
    Effect.mapError(storageError),
  );
  const requireWorkspaceAccess = Effect.fn("WorkspaceOwner.requireWorkspaceAccess")(function* (
    caller: Caller,
    requiredScopes: ReadonlyArray<AuthEnvironmentScope> = [],
  ) {
    // A device paired before roles existed can hold no role, so it is governed as one without.
    yield* checkScopes(caller, requiredScopes, true);
    const bindings = yield* sql<{
      readonly role: WorkspaceRole;
      readonly revokedAt: string | null;
      readonly principalId: string;
      readonly bindingRevision: string;
    }>`
      SELECT b.role, b.revoked_at AS "revokedAt", CAST(b.revision AS TEXT) AS "bindingRevision", o.principal_id AS "principalId" FROM workspace_owner o
      JOIN workspace_owner_sessions b ON b.principal_id = o.principal_id
      WHERE o.singleton = 1 AND b.session_id = ${caller.sessionId}
    `.pipe(Effect.mapError(storageError));
    const binding = bindings[0];
    if (binding?.revokedAt != null)
      return yield* new WorkspaceOwnerError({ reason: "binding_revoked" });
    const principalId = binding?.principalId ?? (yield* readOwner)[0]?.principalId;
    const role = binding?.role ?? UNASSIGNED_ROLE;
    if (
      principalId === undefined ||
      !requiredScopes.every((scope) => workspaceRoleAllowsScope(role, scope))
    )
      return yield* new WorkspaceOwnerError({ reason: "owner_required" });
    return {
      role,
      principalId,
      sessionId: caller.sessionId,
      bindingRevision: binding?.bindingRevision ?? UNASSIGNED_REVISION,
      assigned: binding !== undefined,
    };
  });
  const requireOwner = Effect.fn("WorkspaceOwner.requireOwner")(function* (
    caller: Caller,
    requiredScopes: ReadonlyArray<AuthEnvironmentScope> = [],
  ) {
    const binding = yield* requireWorkspaceAccess(caller, requiredScopes);
    if (binding.role !== "owner")
      return yield* new WorkspaceOwnerError({ reason: "owner_required" });
    return binding;
  });
  const status = Effect.fn("WorkspaceOwner.status")(function* (caller: Caller) {
    const owner = yield* readOwner;
    const currentRole = yield* requireWorkspaceAccess(caller).pipe(
      Effect.map((binding) => binding.role),
      Effect.catchTags({
        WorkspaceOwnerError: (error) =>
          error.reason === "storage_failed" ? Effect.fail(error) : Effect.succeed(null),
      }),
    );
    return {
      claimed: owner.length > 0,
      currentSessionIsOwner: currentRole === "owner",
      currentRole,
    };
  });
  /** Whether a device besides `exceptSessionId` is signed in. Agents and command lines do not count. */
  const otherDeviceSignedIn = Effect.fn("WorkspaceOwner.otherDeviceSignedIn")(function* (
    exceptSessionId: AuthSessionId | null,
    claimed: boolean,
  ) {
    // Connect devices sign in for an hour at a time, so one that sleeps shows only here.
    if (!claimed) {
      const connect = yield* sql`SELECT 1 FROM auth_connect_devices LIMIT 1`.pipe(
        Effect.mapError(storageError),
      );
      if (connect.length > 0) return true;
    }
    const now = DateTime.formatIso(yield* DateTime.now);
    const others = yield* sql`SELECT session_id FROM auth_sessions
      WHERE session_id IS NOT ${exceptSessionId} AND audience IN ('client', 'unknown')
      AND revoked_at IS NULL AND expires_at > ${now} LIMIT 1`.pipe(Effect.mapError(storageError));
    return others.length > 0;
  });
  const pairingOutlook = Effect.gen(function* () {
    const claimed = (yield* readOwner).length > 0;
    return { claimed, nextDeviceOwns: !(yield* otherDeviceSignedIn(null, claimed)) };
  });
  /** Call inside a transaction that found no owner. */
  const createOwner = Effect.fn("WorkspaceOwner.createOwner")(function* (sessionId: AuthSessionId) {
    const principalId = yield* random.uuidV4().pipe(Effect.mapError(storageError));
    const now = DateTime.formatIso(yield* DateTime.now);
    yield* sql`INSERT INTO workspace_owner (singleton, principal_id, created_at) VALUES (1, ${principalId}, ${now})`;
    yield* sql`INSERT INTO workspace_owner_sessions (session_id, principal_id, bound_at, bound_by_session_id)
        VALUES (${sessionId}, ${principalId}, ${now}, ${sessionId})`;
  });
  const claim = Effect.fn("WorkspaceOwner.claim")(function* (caller: Caller) {
    const result = yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* checkScopes(caller, writes);
          const existing = yield* readOwner;
          if (existing.length > 0) {
            const state = yield* status(caller);
            if (!state.currentSessionIsOwner)
              return yield* new WorkspaceOwnerError({ reason: "already_claimed" });
            return state;
          }
          yield* createOwner(caller.sessionId);
          return { claimed: true, currentSessionIsOwner: true, currentRole: "owner" as const };
        }),
      )
      .pipe(Effect.catchTags({ SqlError: storageError }));
    yield* PubSub.publish(changes, undefined);
    return result;
  }, Effect.uninterruptible);
  const listBindings = Effect.fn("WorkspaceOwner.listBindings")(function* (caller: Caller) {
    yield* checkScopes(caller, ["access:read"]);
    const owner = yield* requireOwner(caller);
    const now = DateTime.formatIso(yield* DateTime.now);
    const bindings = yield* sql<{
      readonly sessionId: AuthSessionId;
      readonly boundAt: string;
      readonly boundBySessionId: AuthSessionId;
      readonly active: string;
      readonly role: WorkspaceRole;
    }>`
      SELECT b.role, b.session_id AS "sessionId", b.bound_at AS "boundAt", b.bound_by_session_id AS "boundBySessionId",
        CASE WHEN s.revoked_at IS NULL AND s.expires_at > ${now} AND s.audience = 'client' THEN 'active' ELSE 'inactive' END AS active
      FROM workspace_owner_sessions b JOIN auth_sessions s ON s.session_id = b.session_id
      WHERE b.principal_id = ${owner.principalId} AND b.revoked_at IS NULL ORDER BY b.bound_at, b.session_id
    `.pipe(Effect.mapError(storageError));
    yield* requireOwner(caller);
    return bindings.map((binding) => ({ ...binding, active: binding.active === "active" }));
  });
  const listClients = Effect.fn("WorkspaceOwner.listClients")(function* (caller: Caller) {
    const owner = yield* requireOwner(caller, ["access:read"]);
    const now = DateTime.formatIso(yield* DateTime.now);
    const clients = yield* sql<{
      readonly sessionId: AuthSessionId;
      readonly label: string | null;
      readonly expiresAt: string;
      readonly role: WorkspaceRole | null;
      readonly revokedAt: string | null;
    }>`SELECT b.role, b.revoked_at AS "revokedAt", s.session_id AS "sessionId", s.client_label AS label, s.expires_at AS "expiresAt"
      FROM auth_sessions s LEFT JOIN workspace_owner_sessions b
      ON b.session_id = s.session_id AND b.principal_id = ${owner.principalId}
      WHERE s.audience = 'client' AND s.revoked_at IS NULL AND s.expires_at > ${now}
      ORDER BY s.issued_at, s.session_id`.pipe(Effect.mapError(storageError));
    const active = new Map(
      (yield* sessions.listActive().pipe(Effect.mapError(storageError))).map((session) => [
        session.sessionId,
        session,
      ]),
    );
    yield* requireOwner(caller, ["access:read"]);
    return clients.map(({ revokedAt, ...client }) => {
      const session = active.get(client.sessionId);
      return {
        ...client,
        role: revokedAt === null ? (client.role ?? UNASSIGNED_ROLE) : undefined,
        current: client.sessionId === caller.sessionId,
        bound: revokedAt === null,
        device: session && {
          deviceType: session.client.deviceType,
          os: session.client.os,
          browser: session.client.browser,
          connected: session.connected,
          lastConnectedAt: session.lastConnectedAt && DateTime.formatIso(session.lastConnectedAt),
        },
      };
    });
  });
  const guardLastOwner = Effect.fn("WorkspaceOwner.guardLastOwner")(function* (
    principalId: string,
    sessionId: AuthSessionId,
  ) {
    const target =
      yield* sql`SELECT session_id FROM workspace_owner_sessions WHERE session_id = ${sessionId} AND principal_id = ${principalId} AND revoked_at IS NULL AND role = 'owner'`;
    if (target.length === 0) return;
    const now = DateTime.formatIso(yield* DateTime.now);
    const remaining =
      yield* sql`SELECT b.session_id FROM workspace_owner_sessions b JOIN auth_sessions s ON s.session_id = b.session_id WHERE b.principal_id = ${principalId} AND b.revoked_at IS NULL AND b.role = 'owner' AND b.session_id != ${sessionId} AND s.revoked_at IS NULL AND s.expires_at > ${now} AND s.audience = 'client'`;
    if (remaining.length === 0)
      return yield* new WorkspaceOwnerError({ reason: "last_owner_binding" });
  });
  const bindSession = Effect.fn("WorkspaceOwner.bindSession")(
    function* (caller: Caller, sessionId: AuthSessionId, role: WorkspaceRole = "owner") {
      yield* sql
        .withTransaction(
          Effect.gen(function* () {
            yield* checkScopes(caller, writes);
            const owner = yield* requireOwner(caller);
            yield* activeClient(sessionId);
            if (role !== "owner") yield* guardLastOwner(owner.principalId, sessionId);
            const now = DateTime.formatIso(yield* DateTime.now);
            yield* sql`INSERT INTO workspace_owner_sessions (session_id, principal_id, bound_at, bound_by_session_id, role)
        VALUES (${sessionId}, ${owner.principalId}, ${now}, ${caller.sessionId}, ${role})
        ON CONFLICT(session_id) DO UPDATE SET role = excluded.role, revoked_at = NULL, bound_at = excluded.bound_at, bound_by_session_id = excluded.bound_by_session_id, revision = workspace_owner_sessions.revision + 1 WHERE workspace_owner_sessions.revoked_at IS NOT NULL OR workspace_owner_sessions.role != excluded.role`;
          }),
        )
        .pipe(Effect.catchTags({ SqlError: storageError }));
      yield* PubSub.publish(changes, undefined);
    },
    Effect.asVoid,
    Effect.uninterruptible,
  );
  const admitPairedSession = Effect.fn("WorkspaceOwner.admitPairedSession")(
    function* ({
      session,
      roleGrant,
      replacedSessionId,
      isPlainDevice,
      madeOnServer,
    }: Parameters<WorkspaceOwner["Service"]["admitPairedSession"]>[0]) {
      const canOwn = writes.every((scope) => session.scopes.includes(scope));
      const admitted = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const owner = (yield* readOwner)[0];
            const now = DateTime.formatIso(yield* DateTime.now);
            // While other devices are signed in, a new owner would take their full control, or
            // stand beside an owner who never chose it. Alone, it is the only way back in.
            // Only a code made on the server counts: a removed owner may still hold one of theirs.
            const alone =
              roleGrant === undefined &&
              isPlainDevice &&
              madeOnServer &&
              canOwn &&
              !(yield* otherDeviceSignedIn(session.sessionId, owner !== undefined));
            if (owner === undefined) {
              const namedByHost =
                canOwn && roleGrant?.role === "owner" && roleGrant.grantedBy === null;
              if (!alone && !namedByHost) return false;
              yield* createOwner(session.sessionId);
              return true;
            }
            // Being alone does not raise a browser that was signed in as less than an owner.
            const roles: Array<WorkspaceRole> =
              alone && replacedSessionId === undefined ? ["owner"] : [];
            if (roleGrant?.grantedBy === null) {
              roles.push(roleGrant.role);
            } else if (roleGrant !== undefined) {
              // The code is worth what the device that made it may still do.
              const granters = yield* sql`SELECT b.session_id FROM workspace_owner_sessions b
                JOIN auth_sessions s ON s.session_id = b.session_id
                WHERE b.session_id = ${roleGrant.grantedBy} AND b.principal_id = ${owner.principalId}
                AND b.role = 'owner' AND b.revoked_at IS NULL AND s.audience = 'client'
                AND s.expires_at > ${now}
                AND (s.revoked_at IS NULL OR s.session_id = ${replacedSessionId ?? null})`;
              if (granters.length > 0) roles.push(roleGrant.role);
            }
            if (replacedSessionId !== undefined && isPlainDevice) {
              // Pairing again must not cost a browser its role, least of all the only owner.
              const held = yield* sql<{ readonly role: WorkspaceRole }>`
                SELECT role FROM workspace_owner_sessions WHERE session_id = ${replacedSessionId}
                AND principal_id = ${owner.principalId} AND revoked_at IS NULL`;
              roles.push(...held.map((row) => row.role));
            }
            const role = roles
              .filter((candidate) => candidate !== "owner" || canOwn)
              .sort((left, right) => ROLE_RANK[right] - ROLE_RANK[left])[0];
            if (role === undefined) return false;
            yield* sql`INSERT INTO workspace_owner_sessions (session_id, principal_id, bound_at, bound_by_session_id, role)
              VALUES (${session.sessionId}, ${owner.principalId}, ${now}, ${roleGrant?.grantedBy ?? session.sessionId}, ${role})`;
            return true;
          }),
        )
        .pipe(Effect.catchTags({ SqlError: storageError }));
      if (admitted) yield* PubSub.publish(changes, undefined);
    },
    Effect.asVoid,
    Effect.uninterruptible,
  );
  const recoverSession = Effect.fn("WorkspaceOwner.recoverSession")(
    function* (
      caller: Caller,
      sessionId: AuthSessionId,
      role: WorkspaceRole = "owner",
      confirmLegacyClient = false,
    ) {
      yield* sql
        .withTransaction(
          Effect.gen(function* () {
            yield* hostAdmin.requireHostLocalAdmin(caller, writes).pipe(
              Effect.catchTags({
                HostLocalAdminStorageError: storageError,
              }),
            );
            const owner = (yield* readOwner)[0];
            if (!owner) return yield* new WorkspaceOwnerError({ reason: "owner_required" });
            if (confirmLegacyClient) {
              // Only a host administrator can attest that this exact historical session belongs to a human client.
              const now = DateTime.formatIso(yield* DateTime.now);
              yield* sql`UPDATE auth_sessions SET audience = 'client' WHERE session_id = ${sessionId}
                AND audience = 'unknown' AND revoked_at IS NULL AND expires_at > ${now}`;
            }
            const target = yield* activeClient(sessionId);
            if (role !== "owner") yield* guardLastOwner(owner.principalId, sessionId);
            if (!writes.every((scope) => target.scopes.includes(scope)))
              return yield* new WorkspaceOwnerError({ reason: "owner_required" });
            const now = DateTime.formatIso(yield* DateTime.now);
            yield* sql`INSERT INTO workspace_owner_sessions (session_id, principal_id, bound_at, bound_by_session_id, role)
          VALUES (${sessionId}, ${owner.principalId}, ${now}, ${caller.sessionId}, ${role})
          ON CONFLICT(session_id) DO UPDATE SET role = excluded.role, revoked_at = NULL, bound_at = excluded.bound_at,
          bound_by_session_id = excluded.bound_by_session_id, revision = workspace_owner_sessions.revision + 1
          WHERE workspace_owner_sessions.revoked_at IS NOT NULL OR workspace_owner_sessions.role != excluded.role`;
          }),
        )
        .pipe(Effect.catchTags({ SqlError: storageError }));
      yield* PubSub.publish(changes, undefined);
    },
    Effect.asVoid,
    Effect.uninterruptible,
  );
  const unbindSession = Effect.fn("WorkspaceOwner.unbindSession")(
    function* (caller: Caller, sessionId: AuthSessionId) {
      yield* sql
        .withTransaction(
          Effect.gen(function* () {
            yield* checkScopes(caller, writes);
            const owner = yield* requireOwner(caller);
            const now = DateTime.formatIso(yield* DateTime.now);
            yield* guardLastOwner(owner.principalId, sessionId);
            // A client without a role has no row yet, and removing its default access has to record one.
            yield* sql`INSERT INTO workspace_owner_sessions (session_id, principal_id, bound_at, bound_by_session_id, role, revoked_at)
        SELECT session_id, ${owner.principalId}, ${now}, ${caller.sessionId}, ${UNASSIGNED_ROLE}, ${now}
        FROM auth_sessions WHERE session_id = ${sessionId} AND audience = 'client'
        ON CONFLICT(session_id) DO UPDATE SET revoked_at = excluded.revoked_at, revision = workspace_owner_sessions.revision + 1
        WHERE workspace_owner_sessions.revoked_at IS NULL`;
          }),
        )
        .pipe(Effect.catchTags({ SqlError: storageError }));
      yield* PubSub.publish(changes, sessionId);
    },
    Effect.asVoid,
    Effect.uninterruptible,
  );
  const awaitWorkspaceBinding = Effect.fn("WorkspaceOwner.awaitWorkspaceBinding")(function* (
    caller: Caller,
  ) {
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(changes);
        while (true) {
          const governed = yield* requireWorkspaceAccess(caller).pipe(
            Effect.as(true),
            Effect.catchTags({
              WorkspaceOwnerError: (error) =>
                error.reason === "storage_failed"
                  ? Effect.fail(error)
                  : Effect.succeed(error.reason === "binding_revoked"),
            }),
          );
          if (governed) return;
          yield* PubSub.take(subscription);
        }
      }),
    );
  });
  const awaitAuthorityInvalidation = Effect.fn("WorkspaceOwner.awaitAuthorityInvalidation")(
    function* (
      caller: Caller,
      expectedBindingRevision?: string,
      requiredScopes: ReadonlyArray<AuthEnvironmentScope> = [],
      ownerOnly = true,
    ) {
      return yield* Effect.scoped(
        Effect.gen(function* () {
          // Subscribe to both sources before reading. Ownership never follows a proof-key successor.
          const ownerChanges = yield* PubSub.subscribe(changes);
          const sessionChanges = yield* sessions.subscribeChanges;
          let initialRevision = expectedBindingRevision;
          while (true) {
            const valid = yield* (ownerOnly ? requireOwner : requireWorkspaceAccess)(
              caller,
              requiredScopes,
            ).pipe(
              Effect.map((owner) => {
                initialRevision ??= owner.bindingRevision;
                return owner.bindingRevision === initialRevision;
              }),
              Effect.catchTags({
                WorkspaceOwnerError: (error) =>
                  error.reason === "storage_failed" ? Effect.fail(error) : Effect.succeed(false),
              }),
            );
            if (!valid) return;
            const row = yield* readSession(caller.sessionId);
            if (Option.isNone(row)) return;
            const now = yield* DateTime.now;
            const remaining = row.value.expiresAt.epochMilliseconds - now.epochMilliseconds;
            if (remaining <= 0) continue;
            const changed = yield* Effect.raceFirst(
              Effect.raceFirst(
                PubSub.take(ownerChanges),
                PubSub.take(sessionChanges).pipe(Effect.as(undefined)),
              ),
              Effect.sleep(Duration.millis(remaining)),
            );
            if (changed === caller.sessionId) return;
          }
        }),
      );
    },
  );
  const awaitInvalidation = (
    caller: Caller,
    revision?: string,
    scopes: ReadonlyArray<AuthEnvironmentScope> = [],
  ) => awaitAuthorityInvalidation(caller, revision, scopes);
  const awaitWorkspaceInvalidation = (
    caller: Caller,
    revision?: string,
    scopes: ReadonlyArray<AuthEnvironmentScope> = [],
  ) => awaitAuthorityInvalidation(caller, revision, scopes, false);
  const subscribeAccess = (caller: Caller) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const authority = yield* requireWorkspaceAccess(caller, ["orchestration:read"]).pipe(
          Effect.catchTags({
            WorkspaceOwnerError: (error) =>
              error.reason === "storage_failed" ? Effect.fail(error) : Effect.succeed(null),
          }),
        );
        if (authority === null) return Stream.succeed(null);
        return Stream.concat(
          Stream.succeed({
            role: authority.role,
            sessionId: authority.sessionId,
            bindingRevision: authority.bindingRevision,
          }),
          Stream.fromEffect(
            awaitWorkspaceInvalidation(caller, authority.bindingRevision, [
              "orchestration:read",
            ]).pipe(Effect.as(null)),
          ),
        );
      }),
    );
  return WorkspaceOwner.of({
    subscribeAccess,
    status,
    requireOwner,
    requireWorkspaceAccess,
    awaitWorkspaceInvalidation,
    awaitWorkspaceBinding,
    claim,
    pairingOutlook,
    admitPairedSession,
    listBindings,
    listClients,
    bindSession,
    unbindSession,
    recoverSession,
    awaitInvalidation,
  });
});

export const layer = Layer.effect(WorkspaceOwner, make).pipe(
  Layer.provideMerge(HostLocalAdmin.layer),
);
