import * as HostLocalAdmin from "./HostLocalAdmin.ts";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { AuthAdministrativeClientScopes } from "@linecamp/contracts/auth";
import { expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as SessionStore from "./SessionStore.ts";
import * as ServerSecretStore from "./ServerSecretStore.ts";
import * as WorkspaceOwner from "./WorkspaceOwner.ts";

const testLayer = WorkspaceOwner.layer.pipe(
  Layer.provideMerge(SessionStore.layer),
  Layer.provideMerge(Sqlite.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "lc-owner-test-" })),
  Layer.provide(NodeServices.layer),
  Layer.provide(NodeCrypto.layer),
);
const clientInput = { audience: "client", scopes: AuthAdministrativeClientScopes } as const;

it.layer(Layer.empty)("WorkspaceOwner", (it) => {
  it.effect(
    "recovers only through exact scoped local administration and preserves ownership history",
    () =>
      Effect.gen(function* () {
        const sessions = yield* SessionStore.SessionStore;
        const owner = yield* WorkspaceOwner.WorkspaceOwner;
        const sql = yield* SqlClient.SqlClient;
        const original = yield* sessions.issue(clientInput);
        const target = yield* sessions.issue(clientInput);
        const admin = yield* (yield* HostLocalAdmin.HostLocalAdmin).issue(
          AuthAdministrativeClientScopes,
        );
        expect(
          (yield* sessions
            .renew(admin.token, {
              proofKeyThumbprint: "unrelated-key",
              consumeProof: Effect.void,
              ttl: Duration.minutes(2),
              renewalWindow: Duration.minutes(2),
            })
            .pipe(Effect.flip))._tag,
        ).toBe("SessionTokenNotRenewableError");
        expect((yield* owner.recoverSession(admin, target.sessionId).pipe(Effect.flip))._tag).toBe(
          "WorkspaceOwnerError",
        );
        yield* owner.claim(original);
        const principal = (yield* owner.requireOwner(original)).principalId;
        for (const audience of ["client", "agent", "mcp", "peer", "unknown"] as const) {
          const impostor = yield* sessions.issue({
            ...clientInput,
            audience,
            subject: "cli",
            client: { label: "linecamp cli", ipAddress: "127.0.0.1", deviceType: "bot" },
          });
          expect(
            (yield* owner.recoverSession(impostor, target.sessionId).pipe(Effect.flip))._tag,
          ).toBe("HostLocalAdminRequiredError");
          if (audience !== "client")
            expect(
              (yield* owner.recoverSession(admin, impostor.sessionId).pipe(Effect.flip))._tag,
            ).toBe("WorkspaceOwnerError");
        }
        expect(
          (yield* owner.recoverSession(original, target.sessionId).pipe(Effect.flip))._tag,
        ).toBe("HostLocalAdminRequiredError");
        const narrow = yield* (yield* HostLocalAdmin.HostLocalAdmin).issue(["access:write"]);
        expect(
          (yield* owner
            .recoverSession({ ...narrow, scopes: AuthAdministrativeClientScopes }, target.sessionId)
            .pipe(Effect.flip))._tag,
        ).toBe("HostLocalAdminRequiredError");
        expect(
          (yield* owner
            .recoverSession({ ...admin, scopes: ["access:write"] }, target.sessionId)
            .pipe(Effect.flip))._tag,
        ).toBe("HostLocalAdminRequiredError");
        const reader = yield* sessions.issue({ audience: "client", scopes: ["access:read"] });
        expect((yield* owner.recoverSession(admin, reader.sessionId).pipe(Effect.flip))._tag).toBe(
          "WorkspaceOwnerError",
        );
        const expired = yield* sessions.issue({ ...clientInput, ttl: Duration.millis(1) });
        const revoked = yield* sessions.issue(clientInput);
        yield* sessions.revoke(revoked.sessionId);
        yield* TestClock.adjust(Duration.millis(2));
        for (const invalid of [expired, revoked])
          expect(
            (yield* owner.recoverSession(admin, invalid.sessionId).pipe(Effect.flip))._tag,
          ).toBe("WorkspaceOwnerError");
        yield* owner.recoverSession(admin, target.sessionId);
        const recovered = yield* owner.requireOwner(target);
        expect(recovered.principalId).toBe(principal);
        yield* owner.recoverSession(admin, target.sessionId);
        expect(yield* owner.requireOwner(target)).toEqual(recovered);
        expect(
          (yield* owner.listBindings(original)).find((b) => b.sessionId === target.sessionId)
            ?.boundBySessionId,
        ).toBe(admin.sessionId);
        yield* owner.unbindSession(original, target.sessionId);
        yield* owner.recoverSession(admin, target.sessionId);
        expect((yield* owner.requireOwner(target)).bindingRevision).toBe("3");
        yield* sessions.revoke(original.sessionId);
        expect((yield* owner.requireOwner(target)).principalId).toBe(principal);
        yield* sessions.revoke(admin.sessionId);
        expect((yield* owner.recoverSession(admin, target.sessionId).pipe(Effect.flip))._tag).toBe(
          "HostLocalAdminRequiredError",
        );
        const expires = yield* (yield* HostLocalAdmin.HostLocalAdmin).issue(
          AuthAdministrativeClientScopes,
        );
        // Extending the auth row cannot extend the independent administrative lifetime.
        yield* sql`UPDATE auth_sessions SET expires_at = '2099-01-01T00:00:00.000Z' WHERE session_id = ${expires.sessionId}`;
        yield* TestClock.adjust(Duration.minutes(2));
        expect(
          (yield* owner.recoverSession(expires, target.sessionId).pipe(Effect.flip))._tag,
        ).toBe("HostLocalAdminRequiredError");
        const scopedId = yield* Effect.scoped(
          Effect.gen(function* () {
            const scoped = yield* (yield* HostLocalAdmin.HostLocalAdmin).scoped(
              AuthAdministrativeClientScopes,
            );
            yield* owner.recoverSession(scoped, reader.sessionId).pipe(Effect.result);
            return scoped.sessionId;
          }),
        );
        expect(
          yield* sql`SELECT session_id FROM auth_sessions WHERE session_id = ${scopedId} AND revoked_at IS NOT NULL`,
        ).toHaveLength(1);
      }).pipe(Effect.provide(testLayer)),
  );

  it.effect("claims atomically, rejects another client, and never reclaims a revoked owner", () =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const owner = yield* WorkspaceOwner.WorkspaceOwner;
      const a = yield* sessions.issue(clientInput);
      const b = yield* sessions.issue(clientInput);
      const claims = yield* Effect.all(
        [owner.claim(a).pipe(Effect.result), owner.claim(b).pipe(Effect.result)],
        { concurrency: "unbounded" },
      );
      expect(claims.filter((result) => result._tag === "Success")).toHaveLength(1);
      const winner = (yield* owner.status(a)).currentSessionIsOwner ? a : b;
      const other = winner === a ? b : a;
      expect(yield* owner.claim(winner)).toEqual({
        claimed: true,
        currentSessionIsOwner: true,
        currentRole: "owner",
      });
      expect((yield* owner.claim(other).pipe(Effect.flip)).reason).toBe("already_claimed");
      yield* sessions.revoke(winner.sessionId);
      expect(yield* owner.status(other)).toEqual({
        claimed: true,
        currentSessionIsOwner: false,
        currentRole: "viewer",
      });
      expect((yield* owner.claim(other).pipe(Effect.flip)).reason).toBe("already_claimed");
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("lists only active trusted clients with the access each one has", () =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const owner = yield* WorkspaceOwner.WorkspaceOwner;
      const a = yield* sessions.issue({
        ...clientInput,
        client: { label: "Laptop", deviceType: "desktop", os: "macOS", browser: "Safari" },
      });
      const b = yield* sessions.issue({
        ...clientInput,
        client: { label: "Phone", deviceType: "mobile" },
      });
      yield* sessions.markConnected(a.sessionId);
      const expired = yield* sessions.issue({ ...clientInput, ttl: Duration.millis(1) });
      const revoked = yield* sessions.issue(clientInput);
      yield* sessions.revoke(revoked.sessionId);
      for (const audience of ["agent", "mcp", "peer", "unknown"] as const)
        yield* sessions.issue({
          ...clientInput,
          audience,
          client: { label: "Phone", deviceType: "mobile" },
        });
      yield* owner.claim(a);
      yield* TestClock.adjust(Duration.millis(2));
      const clients = yield* owner.listClients(a);
      expect(clients).toHaveLength(2);
      expect(clients.find((client) => client.sessionId === a.sessionId)).toMatchObject({
        label: "Laptop",
        current: true,
        bound: true,
        device: {
          deviceType: "desktop",
          os: "macOS",
          browser: "Safari",
          connected: true,
          lastConnectedAt: expect.any(String),
        },
      });
      expect(clients.find((client) => client.sessionId === b.sessionId)).toMatchObject({
        label: "Phone",
        current: false,
        bound: true,
        role: "viewer",
        device: { deviceType: "mobile", connected: false, lastConnectedAt: null },
      });
      expect(clients.some((client) => client.sessionId === expired.sessionId)).toBe(false);
      expect((yield* owner.listClients(b).pipe(Effect.flip)).reason).toBe("owner_required");
      yield* owner.bindSession(a, b.sessionId);
      expect(
        (yield* owner.listClients(a)).find((client) => client.sessionId === b.sessionId)?.bound,
      ).toBe(true);
      yield* owner.unbindSession(a, b.sessionId);
      const removed = (yield* owner.listClients(a)).find(
        (client) => client.sessionId === b.sessionId,
      );
      expect(removed?.bound).toBe(false);
      expect(removed?.role).toBeUndefined();
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("requires both scopes and trusted client provenance despite spoofed labels", () =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const owner = yield* WorkspaceOwner.WorkspaceOwner;
      for (const audience of ["agent", "mcp", "peer", "unknown"] as const) {
        const candidate = yield* sessions.issue({
          ...clientInput,
          audience,
          subject: "desktop-bootstrap",
          client: { label: "Owner", deviceType: "desktop" },
        });
        expect((yield* owner.claim(candidate).pipe(Effect.flip)).reason).toBe(
          audience === "unknown" ? "fresh_pairing_required" : "session_unavailable",
        );
      }
      for (const scopes of [["access:write"], ["orchestration:operate"]] as const) {
        const candidate = yield* sessions.issue({ ...clientInput, scopes });
        expect((yield* owner.claim(candidate).pipe(Effect.flip)).reason).toBe("owner_required");
      }
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "binds exact active client rows without granting scopes and refuses the last active removal",
    () =>
      Effect.gen(function* () {
        const sessions = yield* SessionStore.SessionStore;
        const owner = yield* WorkspaceOwner.WorkspaceOwner;
        const a = yield* sessions.issue(clientInput);
        const b = yield* sessions.issue({ ...clientInput, ttl: Duration.seconds(1) });
        const narrow = yield* sessions.issue({ ...clientInput, scopes: ["orchestration:read"] });
        yield* owner.claim(a);
        yield* owner.bindSession(a, narrow.sessionId);
        expect((yield* owner.status(narrow)).currentSessionIsOwner).toBe(true);
        expect((yield* owner.listBindings(narrow).pipe(Effect.flip)).reason).toBe("owner_required");
        expect((yield* owner.bindSession(narrow, b.sessionId).pipe(Effect.flip)).reason).toBe(
          "owner_required",
        );
        yield* owner.unbindSession(a, narrow.sessionId);
        yield* owner.bindSession(a, b.sessionId);
        yield* TestClock.adjust("1 second");
        expect((yield* owner.unbindSession(a, a.sessionId).pipe(Effect.flip)).reason).toBe(
          "last_owner_binding",
        );
        expect((yield* owner.bindSession(a, b.sessionId).pipe(Effect.flip)).reason).toBe(
          "session_unavailable",
        );
        expect(
          (yield* owner
            .listBindings(a)
            .pipe(Effect.provideService(SqlClient.SafeIntegers, true))).filter(
            (binding) => binding.active,
          ),
        ).toHaveLength(1);
      }).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "invalidates on unbinding and revocation, including when invalidation starts after the change",
    () =>
      Effect.gen(function* () {
        const sessions = yield* SessionStore.SessionStore;
        const owner = yield* WorkspaceOwner.WorkspaceOwner;
        const a = yield* sessions.issue(clientInput);
        const b = yield* sessions.issue(clientInput);
        yield* owner.claim(a);
        yield* owner.bindSession(a, b.sessionId);
        const waiting = yield* owner
          .awaitInvalidation(b)
          .pipe(Effect.forkScoped({ startImmediately: true }));
        yield* owner.unbindSession(a, b.sessionId);
        yield* owner.bindSession(a, b.sessionId);
        yield* Fiber.join(waiting);
        yield* owner.unbindSession(a, b.sessionId);
        yield* owner.awaitInvalidation(b);
        yield* owner.bindSession(a, b.sessionId);
        const revoked = yield* owner
          .awaitInvalidation(b)
          .pipe(Effect.forkScoped({ startImmediately: true }));
        yield* sessions.revoke(b.sessionId);
        yield* Fiber.join(revoked);
        expect((yield* owner.bindSession(a, b.sessionId).pipe(Effect.flip)).reason).toBe(
          "session_unavailable",
        );
      }).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "observes same-row extension and expires exactly without inheriting a proof-key successor",
    () =>
      Effect.gen(function* () {
        const sessions = yield* SessionStore.SessionStore;
        const owner = yield* WorkspaceOwner.WorkspaceOwner;
        const a = yield* sessions.issue({
          ...clientInput,
          ttl: Duration.seconds(1),
          proofKeyThumbprint: "owner-key",
        });
        yield* owner.claim(a);
        const waiting = yield* owner
          .awaitInvalidation(a)
          .pipe(Effect.forkScoped({ startImmediately: true }));
        const now = yield* DateTime.now;
        yield* sessions.extend(a.sessionId, DateTime.add(now, { seconds: 2 }), Duration.millis(1));
        yield* TestClock.adjust("1 second");
        expect((yield* owner.status(a)).currentSessionIsOwner).toBe(true);
        const successor = yield* sessions.issue({
          ...clientInput,
          proofKeyThumbprint: "owner-key",
        });
        yield* TestClock.adjust("1 second");
        yield* Fiber.join(waiting);
        expect((yield* owner.status(a)).currentSessionIsOwner).toBe(false);
        expect((yield* owner.status(successor)).currentSessionIsOwner).toBe(false);
        expect((yield* owner.claim(successor).pipe(Effect.flip)).reason).toBe("already_claimed");
      }).pipe(Effect.provide(testLayer)),
  );
});

it.effect(
  "preserves owner defaults and protects the last owner across role changes and recovery",
  () =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const owner = yield* WorkspaceOwner.WorkspaceOwner;
      const a = yield* sessions.issue(clientInput);
      const b = yield* sessions.issue(clientInput);
      yield* owner.claim(a);
      expect((yield* owner.requireWorkspaceAccess(a)).role).toBe("owner");
      yield* owner.bindSession(a, b.sessionId, "viewer");
      expect((yield* owner.requireWorkspaceAccess(b, ["orchestration:read"])).role).toBe("viewer");
      expect((yield* owner.requireOwner(b).pipe(Effect.flip)).reason).toBe("owner_required");
      expect(
        (yield* owner.requireWorkspaceAccess(b, ["orchestration:operate"]).pipe(Effect.flip))
          .reason,
      ).toBe("owner_required");
      expect(
        (yield* owner.bindSession(a, a.sessionId, "controller").pipe(Effect.flip)).reason,
      ).toBe("last_owner_binding");
      expect((yield* owner.unbindSession(a, a.sessionId).pipe(Effect.flip)).reason).toBe(
        "last_owner_binding",
      );
      const first = yield* owner.requireWorkspaceAccess(b);
      yield* owner.bindSession(a, b.sessionId, "controller");
      yield* owner.awaitWorkspaceInvalidation(b, first.bindingRevision);
      const controller = yield* owner.requireWorkspaceAccess(b, [
        "orchestration:operate",
        "terminal:operate",
      ]);
      expect(controller.principalId).toBe(first.principalId);
      expect(controller.bindingRevision).not.toBe(first.bindingRevision);
      expect(
        (yield* owner.requireWorkspaceAccess(b, ["access:write"]).pipe(Effect.flip)).reason,
      ).toBe("owner_required");
      yield* owner.awaitInvalidation(b, controller.bindingRevision);
      const admin = yield* (yield* HostLocalAdmin.HostLocalAdmin).issue(
        AuthAdministrativeClientScopes,
      );
      expect(
        yield* owner.recoverSession(admin, a.sessionId, "viewer").pipe(Effect.flip),
      ).toMatchObject({ reason: "last_owner_binding" });
      yield* owner.recoverSession(admin, b.sessionId, "viewer");
      expect((yield* owner.requireWorkspaceAccess(b)).role).toBe("viewer");
      yield* owner.recoverSession(admin, b.sessionId, "controller");
      expect((yield* owner.requireWorkspaceAccess(b)).role).toBe("controller");
      yield* owner.recoverSession(admin, b.sessionId);
      expect((yield* owner.requireOwner(b)).role).toBe("owner");
      yield* owner.bindSession(a, a.sessionId, "viewer");
      yield* owner.unbindSession(b, a.sessionId);
      yield* owner.bindSession(b, a.sessionId);
      expect((yield* owner.requireOwner(a)).role).toBe("owner");
      yield* sessions.revoke(a.sessionId);
      yield* owner.awaitWorkspaceInvalidation(a);
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "adopts only an explicitly confirmed active legacy client through host administration atomically",
  () =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const owner = yield* WorkspaceOwner.WorkspaceOwner;
      const sql = yield* SqlClient.SqlClient;
      const a = yield* sessions.issue(clientInput);
      yield* owner.claim(a);
      const admin = yield* (yield* HostLocalAdmin.HostLocalAdmin).issue(
        AuthAdministrativeClientScopes,
      );
      const legacy = yield* sessions.issue({ ...clientInput, audience: "unknown" });
      const untouched = yield* sessions.issue({ ...clientInput, audience: "unknown" });
      const before = yield* sql`SELECT * FROM auth_sessions WHERE session_id = ${legacy.sessionId}`;
      expect(
        yield* owner.recoverSession(admin, legacy.sessionId, "controller").pipe(Effect.flip),
      ).toMatchObject({ reason: "fresh_pairing_required" });
      expect(
        yield* owner.recoverSession(a, legacy.sessionId, "controller", true).pipe(Effect.flip),
      ).toMatchObject({ _tag: "HostLocalAdminRequiredError" });
      expect(
        yield* owner.bindSession(a, legacy.sessionId, "controller").pipe(Effect.flip),
      ).toMatchObject({ reason: "fresh_pairing_required" });
      yield* owner.recoverSession(admin, legacy.sessionId, "controller", true);
      expect(
        yield* sql`SELECT * FROM auth_sessions WHERE session_id = ${legacy.sessionId}`,
      ).toEqual(before.map((row) => ({ ...row, audience: "client" })));
      expect((yield* owner.requireWorkspaceAccess(legacy)).role).toBe("controller");
      expect(
        yield* sql`SELECT audience FROM auth_sessions WHERE session_id = ${untouched.sessionId}`,
      ).toEqual([{ audience: "unknown" }]);
      for (const audience of ["agent", "peer", "mcp"] as const) {
        const known = yield* sessions.issue({ ...clientInput, audience });
        expect(
          yield* owner.recoverSession(admin, known.sessionId, "viewer", true).pipe(Effect.flip),
        ).toMatchObject({ reason: "session_unavailable" });
        expect(
          yield* sql`SELECT audience FROM auth_sessions WHERE session_id = ${known.sessionId}`,
        ).toEqual([{ audience }]);
      }
      const narrow = yield* sessions.issue({ audience: "unknown", scopes: ["orchestration:read"] });
      expect(
        yield* owner.recoverSession(admin, narrow.sessionId, "viewer", true).pipe(Effect.flip),
      ).toMatchObject({ reason: "owner_required" });
      expect(
        yield* sql`SELECT audience FROM auth_sessions WHERE session_id = ${narrow.sessionId}`,
      ).toEqual([{ audience: "unknown" }]);
      expect(
        yield* sql`SELECT session_id FROM workspace_owner_sessions WHERE session_id = ${narrow.sessionId}`,
      ).toEqual([]);
      const revoked = yield* sessions.issue({ ...clientInput, audience: "unknown" });
      yield* sessions.revoke(revoked.sessionId);
      const expired = yield* sessions.issue({
        ...clientInput,
        audience: "unknown",
        ttl: Duration.millis(1),
      });
      yield* TestClock.adjust(Duration.millis(2));
      for (const unavailable of [revoked, expired]) {
        expect(
          yield* owner
            .recoverSession(admin, unavailable.sessionId, "viewer", true)
            .pipe(Effect.flip),
        ).toMatchObject({ reason: "session_unavailable" });
        expect(
          yield* sql`SELECT audience FROM auth_sessions WHERE session_id = ${unavailable.sessionId}`,
        ).toEqual([{ audience: "unknown" }]);
      }
    }).pipe(Effect.provide(testLayer)),
);
