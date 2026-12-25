import { AuthAdministrativeClientScopes } from "@linecamp/contracts/auth";
import { CoordinatorTransportError } from "@linecamp/contracts/coordinatorAuthorization";
import { WS_METHODS, WsRpcGroup } from "@linecamp/contracts/rpc";
import * as RpcTest from "effect/rpc/RpcTest";
import * as RpcAuthorization from "./RpcAuthorization.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as CoordinatorAuthorization from "./CoordinatorAuthorization.ts";
import * as CoordinatorPolicy from "./CoordinatorPolicy.ts";
import * as HostLocalAdmin from "./HostLocalAdmin.ts";
import * as SessionStore from "./SessionStore.ts";
import * as ServerSecretStore from "./ServerSecretStore.ts";
import * as WorkspaceOwner from "./WorkspaceOwner.ts";

const testLayer = CoordinatorAuthorization.layer.pipe(
  Layer.provideMerge(CoordinatorPolicy.layer),
  Layer.provideMerge(WorkspaceOwner.layer),
  Layer.provideMerge(SessionStore.layer),
  Layer.provideMerge(Sqlite.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "lc-coordinator-test-" })),
  Layer.provide(NodeServices.layer),
  Layer.provide(NodeCrypto.layer),
);
const clientInput = { audience: "client", scopes: AuthAdministrativeClientScopes } as const;
const enable = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`UPDATE coordinator_policy SET enabled = 1, revision = revision + 1`;
  yield* (yield* CoordinatorPolicy.CoordinatorPolicy).reload;
});

it.effect(
  "preserves off sessions, invalidates on policy changes, and exposes only sanitized bootstrap",
  () =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const auth = yield* CoordinatorAuthorization.CoordinatorAuthorization;
      const client = yield* sessions.issue(clientInput);
      const admission = yield* auth.requireSession(client);
      expect(admission.kind).toBe("off");
      expect(yield* auth.bootstrap(client)).toEqual({
        enforcement: "off",
        policyRevision: 1,
        accessAllowed: true,
        ownerClaimed: false,
        currentSessionIsOwner: false,
        requiresFreshPairing: false,
      });
      yield* enable;
      yield* auth.awaitInvalidation(client, admission);
      expect((yield* auth.requireSession(client).pipe(Effect.flip))._tag).toBe(
        "CoordinatorAccessDenied",
      );
    }).pipe(Effect.provide(testLayer)),
);

it.effect("admits only exact owners or persisted host admins and intersects required scopes", () =>
  Effect.gen(function* () {
    const sessions = yield* SessionStore.SessionStore;
    const auth = yield* CoordinatorAuthorization.CoordinatorAuthorization;
    const owner = yield* WorkspaceOwner.WorkspaceOwner;
    const client = yield* sessions.issue(clientInput);
    yield* owner.claim(client);
    const admin = yield* (yield* HostLocalAdmin.HostLocalAdmin).issue(
      AuthAdministrativeClientScopes,
    );
    expect((yield* auth.bootstrap(admin)).requiresFreshPairing).toBe(false);
    yield* enable;
    expect((yield* auth.requireSession(client)).kind).toBe("owner");
    expect((yield* auth.requireSession(admin)).kind).toBe("host-admin");
    expect((yield* auth.bootstrap(admin)).requiresFreshPairing).toBe(false);
    expect(
      (yield* auth.requireSession({ ...client, scopes: [] }, ["access:write"]).pipe(Effect.flip))
        ._tag,
    ).toBe("CoordinatorAccessDenied");
    const narrow = yield* (yield* HostLocalAdmin.HostLocalAdmin).issue(["access:read"]);
    expect(
      (yield* auth
        .requireSession({ ...narrow, scopes: AuthAdministrativeClientScopes }, ["access:write"])
        .pipe(Effect.flip))._tag,
    ).toBe("CoordinatorAccessDenied");
    for (const audience of ["client", "agent", "mcp", "peer", "unknown"] as const) {
      const impostor = yield* sessions.issue({
        ...clientInput,
        audience,
        subject: "cli",
        client: { label: "linecamp cli", deviceType: "bot" },
      });
      expect((yield* auth.requireSession(impostor).pipe(Effect.flip))._tag).toBe(
        "CoordinatorAccessDenied",
      );
      expect((yield* auth.bootstrap(impostor)).requiresFreshPairing).toBe(audience !== "client");
    }
  }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "retains the admitted owner binding revision across revoke and rebind before watcher startup",
  () =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const auth = yield* CoordinatorAuthorization.CoordinatorAuthorization;
      const owner = yield* WorkspaceOwner.WorkspaceOwner;
      const a = yield* sessions.issue(clientInput);
      const b = yield* sessions.issue(clientInput);
      yield* owner.claim(a);
      yield* owner.bindSession(a, b.sessionId);
      yield* enable;
      const admission = yield* auth.requireSession(b);
      yield* owner.unbindSession(a, b.sessionId);
      yield* owner.bindSession(a, b.sessionId);
      expect((yield* auth.validateAdmission(b, admission, []).pipe(Effect.flip))._tag).toBe(
        "CoordinatorAccessDenied",
      );
      yield* auth.awaitInvalidation(b, admission);
      expect((yield* auth.requireSession(b)).kind).toBe("owner");
    }).pipe(Effect.provide(testLayer)),
);

it.effect("allows same-ID extension but never follows an owner proof-key successor", () =>
  Effect.gen(function* () {
    const sessions = yield* SessionStore.SessionStore;
    const auth = yield* CoordinatorAuthorization.CoordinatorAuthorization;
    const owner = yield* WorkspaceOwner.WorkspaceOwner;
    const client = yield* sessions.issue({
      ...clientInput,
      ttl: Duration.seconds(1),
      proofKeyThumbprint: "owner-key",
    });
    yield* owner.claim(client);
    yield* enable;
    const admission = yield* auth.requireSession(client);
    const waiting = yield* auth
      .awaitInvalidation(client, admission)
      .pipe(Effect.forkScoped({ startImmediately: true }));
    yield* sessions.extend(
      client.sessionId,
      DateTime.add(yield* DateTime.now, { seconds: 2 }),
      Duration.millis(1),
    );
    yield* TestClock.adjust("1 second");
    expect((yield* auth.requireSession(client)).kind).toBe("owner");
    yield* sessions.issue({ ...clientInput, proofKeyThumbprint: "owner-key" });
    yield* TestClock.adjust("1 second");
    yield* Fiber.join(waiting);
    expect((yield* auth.requireSession(client).pipe(Effect.flip))._tag).toBe(
      "CoordinatorAccessDenied",
    );
  }).pipe(Effect.provide(testLayer)),
);

it.effect("expires host administration at its marker even when its session is extended", () =>
  Effect.gen(function* () {
    const sessions = yield* SessionStore.SessionStore;
    const auth = yield* CoordinatorAuthorization.CoordinatorAuthorization;
    const admin = yield* (yield* HostLocalAdmin.HostLocalAdmin).issue(
      AuthAdministrativeClientScopes,
    );
    yield* enable;
    const admission = yield* auth.requireSession(admin);
    yield* sessions.extend(
      admin.sessionId,
      DateTime.add(yield* DateTime.now, { minutes: 10 }),
      Duration.millis(1),
    );
    const waiting = yield* auth
      .awaitInvalidation(admin, admission)
      .pipe(Effect.forkScoped({ startImmediately: true }));
    yield* TestClock.adjust("2 minutes");
    yield* Fiber.join(waiting);
    expect((yield* auth.requireSession(admin).pipe(Effect.flip))._tag).toBe(
      "CoordinatorAccessDenied",
    );
  }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "fails closed on owner storage errors even for a valid host admin and on policy reload failure",
  () =>
    Effect.gen(function* () {
      const auth = yield* CoordinatorAuthorization.CoordinatorAuthorization;
      const sql = yield* SqlClient.SqlClient;
      const admin = yield* (yield* HostLocalAdmin.HostLocalAdmin).issue(
        AuthAdministrativeClientScopes,
      );
      const client = yield* (yield* SessionStore.SessionStore).issue(clientInput);
      yield* enable;
      yield* sql`ALTER TABLE auth_sessions RENAME TO unavailable_sessions`;
      expect((yield* auth.requireSession(admin).pipe(Effect.flip))._tag).toBe(
        "WorkspaceOwnerError",
      );
      yield* sql`DELETE FROM coordinator_policy`;
      yield* (yield* CoordinatorPolicy.CoordinatorPolicy).reload.pipe(Effect.flip);
      expect((yield* auth.requireSession(client).pipe(Effect.flip))._tag).toBe(
        "CoordinatorPolicyUnavailable",
      );
    }).pipe(Effect.provide(testLayer)),
);

it.effect("rejects a policy flip during asynchronous owner admission", () =>
  Effect.gen(function* () {
    const owner = yield* WorkspaceOwner.WorkspaceOwner;
    const sessions = yield* SessionStore.SessionStore;
    const client = yield* sessions.issue(clientInput);
    yield* owner.claim(client);
    yield* enable;
    const context = yield* Layer.build(Layer.fresh(CoordinatorAuthorization.layer)).pipe(
      Effect.provideService(WorkspaceOwner.WorkspaceOwner, {
        ...owner,
        requireWorkspaceAccess: (caller, scopes) =>
          owner
            .requireWorkspaceAccess(caller, scopes)
            .pipe(Effect.tap(() => enable.pipe(Effect.orDie))),
      }),
    );
    const auth = Context.get(context, CoordinatorAuthorization.CoordinatorAuthorization);
    expect((yield* auth.requireSession(client).pipe(Effect.flip))._tag).toBe(
      "CoordinatorAccessDenied",
    );
  }).pipe(Effect.provide(testLayer)),
);

it.effect("preserves ordinary proof-key successor lifetime while policy is off", () =>
  Effect.gen(function* () {
    const auth = yield* CoordinatorAuthorization.CoordinatorAuthorization;
    const sessions = yield* SessionStore.SessionStore;
    const client = yield* sessions.issue({
      ...clientInput,
      proofKeyThumbprint: "ordinary-key",
      ttl: Duration.seconds(1),
    });
    const admission = yield* auth.requireSession(client);
    const invalidated = yield* Deferred.make<void>();
    const watcher = yield* auth
      .awaitInvalidation(client, admission)
      .pipe(
        Effect.andThen(Deferred.succeed(invalidated, undefined)),
        Effect.forkScoped({ startImmediately: true }),
      );
    yield* sessions.issue({
      ...clientInput,
      proofKeyThumbprint: "ordinary-key",
      ttl: Duration.seconds(2),
    });
    yield* TestClock.adjust("1 second");
    expect(yield* Deferred.isDone(invalidated)).toBe(false);
    yield* TestClock.adjust("1 second");
    yield* Fiber.join(watcher);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("fails closed on host-admin provenance storage failure", () =>
  Effect.gen(function* () {
    const auth = yield* CoordinatorAuthorization.CoordinatorAuthorization;
    const sql = yield* SqlClient.SqlClient;
    const admin = yield* (yield* HostLocalAdmin.HostLocalAdmin).issue(
      AuthAdministrativeClientScopes,
    );
    yield* enable;
    const admission = yield* auth.requireSession(admin);
    yield* sql`ALTER TABLE host_local_admin_sessions RENAME TO unavailable_admin_markers`;
    expect((yield* auth.requireSession(admin).pipe(Effect.flip))._tag).toBe(
      "HostLocalAdminStorageError",
    );
    expect((yield* auth.awaitInvalidation(admin, admission).pipe(Effect.flip))._tag).toBe(
      "HostLocalAdminStorageError",
    );
  }).pipe(Effect.provide(testLayer)),
);

it.effect("rejects malformed host-admin expiry at admission and during an existing grant", () =>
  Effect.gen(function* () {
    const auth = yield* CoordinatorAuthorization.CoordinatorAuthorization;
    const sql = yield* SqlClient.SqlClient;
    const admin = yield* (yield* HostLocalAdmin.HostLocalAdmin).issue(
      AuthAdministrativeClientScopes,
    );
    yield* enable;
    const admission = yield* auth.requireSession(admin);
    yield* sql`UPDATE host_local_admin_sessions SET expires_at = 'not-a-date'
      WHERE session_id = ${admin.sessionId}`;
    expect((yield* auth.requireSession(admin).pipe(Effect.flip))._tag).toBe(
      "HostLocalAdminStorageError",
    );
    expect((yield* auth.awaitInvalidation(admin, admission).pipe(Effect.flip))._tag).toBe(
      "HostLocalAdminStorageError",
    );
  }).pipe(Effect.provide(testLayer)),
);

it.effect("checks the original admission before every RPC handler with truthful safe errors", () =>
  Effect.gen(function* () {
    const sessions = yield* SessionStore.SessionStore;
    const auth = yield* CoordinatorAuthorization.CoordinatorAuthorization;
    const owner = yield* WorkspaceOwner.WorkspaceOwner;
    const a = yield* sessions.issue(clientInput);
    const b = yield* sessions.issue(clientInput);
    yield* owner.claim(a);
    yield* owner.bindSession(a, b.sessionId);
    yield* enable;
    const admission = yield* auth.requireSession(b);
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (
          tag,
        ): tag is Exclude<
          keyof typeof RpcAuthorization.RPC_REQUIRED_SCOPES,
          typeof WS_METHODS.workspaceOwnerStatus
        > => tag !== WS_METHODS.workspaceOwnerStatus,
      ),
    );
    let calls = 0;
    const client = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(
        Layer.mergeAll(
          group.toLayerHandler(WS_METHODS.workspaceOwnerStatus, () =>
            Effect.sync(() => {
              calls++;
              return { claimed: true, currentSessionIsOwner: true };
            }),
          ),
          RpcAuthorization.layer(b.scopes, undefined, (required) =>
            auth.validateAdmission(b, admission, required).pipe(
              Effect.mapError(
                (error) =>
                  new CoordinatorTransportError({
                    reason:
                      error._tag === "CoordinatorAccessDenied" ? "access_denied" : "unavailable",
                  }),
              ),
            ),
          ),
        ),
      ),
    );
    yield* client[WS_METHODS.workspaceOwnerStatus]({});
    expect(calls).toBe(1);
    yield* owner.unbindSession(a, b.sessionId);
    yield* owner.bindSession(a, b.sessionId);
    expect(yield* client[WS_METHODS.workspaceOwnerStatus]({}).pipe(Effect.flip)).toMatchObject({
      _tag: "CoordinatorTransportError",
      reason: "access_denied",
    });
    const sql = yield* SqlClient.SqlClient;
    yield* sql`DROP TABLE coordinator_policy`;
    yield* (yield* CoordinatorPolicy.CoordinatorPolicy).reload.pipe(Effect.ignore);
    expect(yield* client[WS_METHODS.workspaceOwnerStatus]({}).pipe(Effect.flip)).toMatchObject({
      _tag: "CoordinatorTransportError",
      reason: "unavailable",
    });
    expect(calls).toBe(1);
  }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "pending bootstrap is sanitized and admits owner recovery while refusing unbound sessions",
  () =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const owner = yield* WorkspaceOwner.WorkspaceOwner;
      const auth = yield* CoordinatorAuthorization.CoordinatorAuthorization;
      const client = yield* sessions.issue(clientInput);
      const other = yield* sessions.issue(clientInput);
      yield* owner.claim(client);
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO coordinator_activation(singleton, proposed_epoch, requested_pid, blockers_json) VALUES (1, 'private-proposal', 1, '["provider_work"]')`;
      yield* sql`UPDATE coordinator_policy SET revision = revision + 1`;
      yield* (yield* CoordinatorPolicy.CoordinatorPolicy).reload;
      expect((yield* auth.requireSession(other).pipe(Effect.flip))._tag).toBe(
        "CoordinatorAccessDenied",
      );
      expect((yield* auth.requireSession(client)).kind).toBe("owner");
      expect(yield* auth.bootstrap(other)).toEqual({
        enforcement: "pending",
        restartRequired: true,
        policyRevision: 2,
        accessAllowed: false,
        ownerClaimed: true,
        currentSessionIsOwner: false,
        requiresFreshPairing: false,
      });
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "enforces delegated role ceilings with policy off and on and invalidates changed authority",
  () =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const owner = yield* WorkspaceOwner.WorkspaceOwner;
      const auth = yield* CoordinatorAuthorization.CoordinatorAuthorization;
      const a = yield* sessions.issue(clientInput);
      const b = yield* sessions.issue(clientInput);
      yield* owner.claim(a);
      yield* owner.bindSession(a, b.sessionId, "viewer");
      for (const enabled of [false, true]) {
        if (enabled) yield* enable;
        const bound = yield* auth.requireSession(b);
        yield* owner.unbindSession(a, b.sessionId);
        yield* auth.awaitInvalidation(b, bound);
        expect((yield* auth.requireSession(b).pipe(Effect.flip))._tag).toBe(
          "CoordinatorAccessDenied",
        );
        expect((yield* auth.requireSession(b, ["access:write"]).pipe(Effect.flip))._tag).toBe(
          "CoordinatorAccessDenied",
        );
        expect(yield* auth.effectiveScopes(b)).toEqual([]);
        expect((yield* auth.bootstrap(b)).accessAllowed).toBe(false);
        yield* owner.bindSession(a, b.sessionId, "controller");
        yield* auth.requireSession(b, ["orchestration:operate"]);
        yield* owner.unbindSession(a, b.sessionId);
        expect((yield* auth.requireSession(b).pipe(Effect.flip))._tag).toBe(
          "CoordinatorAccessDenied",
        );
        yield* owner.bindSession(a, b.sessionId, "viewer");
        const admission = yield* auth.requireSession(b, ["orchestration:read"]);
        expect((yield* auth.bootstrap(b)).currentSessionIsOwner).toBe(false);
        expect([...(yield* auth.effectiveScopes(b))].sort()).toEqual([
          "filesystem:read",
          "orchestration:read",
          "terminal:read",
        ]);
        expect(
          (yield* auth.requireSession(b, ["orchestration:operate"]).pipe(Effect.flip))._tag,
        ).toBe("CoordinatorAccessDenied");
        yield* owner.bindSession(a, b.sessionId, "controller");
        yield* auth.awaitInvalidation(b, admission);
        expect(
          (yield* auth.validateAdmission(b, admission, ["orchestration:read"]).pipe(Effect.flip))
            ._tag,
        ).toBe("CoordinatorAccessDenied");
        const controller = yield* auth.requireSession(b, [
          "terminal:operate",
          "orchestration:operate",
        ]);
        for (const scope of [
          "access:write",
          "settings:write",
          "providers:manage",
          "environment:maintain",
          "relay:write",
        ] as const)
          expect((yield* auth.requireSession(b, [scope]).pipe(Effect.flip))._tag).toBe(
            "CoordinatorAccessDenied",
          );
        yield* owner.bindSession(a, b.sessionId, "viewer");
        yield* auth.awaitInvalidation(b, controller);
      }
      const viewer = yield* auth.requireSession(b);
      yield* owner.unbindSession(a, b.sessionId);
      yield* auth.awaitInvalidation(b, viewer);
      expect((yield* auth.requireSession(b).pipe(Effect.flip))._tag).toBe(
        "CoordinatorAccessDenied",
      );
    }).pipe(Effect.provide(testLayer)),
);

it.effect("limits a client without a role to reading once an owner is set", () =>
  Effect.gen(function* () {
    const sessions = yield* SessionStore.SessionStore;
    const owner = yield* WorkspaceOwner.WorkspaceOwner;
    const auth = yield* CoordinatorAuthorization.CoordinatorAuthorization;
    const a = yield* sessions.issue(clientInput);
    const b = yield* sessions.issue(clientInput);
    const agent = yield* sessions.issue({ ...clientInput, audience: "agent" });
    // Paired before roles existed.
    const old = yield* sessions.issue({ scopes: clientInput.scopes });
    expect((yield* auth.requireSession(old, ["terminal:operate"])).kind).toBe("off");
    const beforeOwner = yield* auth.requireSession(b, ["terminal:operate"]);
    const agentAdmission = yield* auth.requireSession(agent, ["terminal:operate"]);
    expect(beforeOwner.kind).toBe("off");
    const invalidated = yield* Deferred.make<void>();
    const agentInvalidated = yield* Deferred.make<void>();
    const watcher = yield* auth
      .awaitInvalidation(b, beforeOwner)
      .pipe(
        Effect.andThen(Deferred.succeed(invalidated, undefined)),
        Effect.forkScoped({ startImmediately: true }),
      );
    yield* auth
      .awaitInvalidation(agent, agentAdmission)
      .pipe(
        Effect.andThen(Deferred.succeed(agentInvalidated, undefined)),
        Effect.forkScoped({ startImmediately: true }),
      );
    expect(yield* Deferred.isDone(invalidated)).toBe(false);
    yield* owner.claim(a);
    // The connection opened with full control before the claim has to end.
    yield* Fiber.join(watcher);
    expect((yield* auth.validateAdmission(b, beforeOwner, []).pipe(Effect.flip))._tag).toBe(
      "CoordinatorAccessDenied",
    );
    for (const scope of ["terminal:operate", "orchestration:operate", "access:write"] as const)
      expect((yield* auth.requireSession(b, [scope]).pipe(Effect.flip))._tag).toBe(
        "CoordinatorAccessDenied",
      );
    expect([...(yield* auth.effectiveScopes(b))].sort()).toEqual([
      "filesystem:read",
      "orchestration:read",
      "terminal:read",
    ]);
    expect((yield* auth.bootstrap(b)).accessAllowed).toBe(true);
    expect([...(yield* auth.effectiveScopes(old))].sort()).toEqual([
      "filesystem:read",
      "orchestration:read",
      "terminal:read",
    ]);
    expect((yield* auth.requireSession(old, ["access:write"]).pipe(Effect.flip))._tag).toBe(
      "CoordinatorAccessDenied",
    );
    // Agent credentials come from the server's own command line and are not paired devices.
    yield* auth.validateAdmission(agent, agentAdmission, ["terminal:operate"]);
    expect(yield* Deferred.isDone(agentInvalidated)).toBe(false);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("invalidates a client without a role when its first role is assigned", () =>
  Effect.gen(function* () {
    const sessions = yield* SessionStore.SessionStore;
    const owner = yield* WorkspaceOwner.WorkspaceOwner;
    const auth = yield* CoordinatorAuthorization.CoordinatorAuthorization;
    const a = yield* sessions.issue(clientInput);
    const b = yield* sessions.issue(clientInput);
    const c = yield* sessions.issue(clientInput);
    yield* owner.claim(a);
    const admission = yield* auth.requireSession(b, ["orchestration:read"]);
    const invalidated = yield* Deferred.make<void>();
    const watcher = yield* auth
      .awaitInvalidation(b, admission)
      .pipe(
        Effect.andThen(Deferred.succeed(invalidated, undefined)),
        Effect.forkScoped({ startImmediately: true }),
      );
    yield* owner.bindSession(a, c.sessionId, "viewer");
    expect(yield* Deferred.isDone(invalidated)).toBe(false);
    yield* owner.bindSession(a, b.sessionId, "controller");
    yield* Fiber.join(watcher);
    expect((yield* auth.validateAdmission(b, admission, []).pipe(Effect.flip))._tag).toBe(
      "CoordinatorAccessDenied",
    );
    yield* auth.requireSession(b, ["terminal:operate"]);
    const d = yield* sessions.issue(clientInput);
    const beforeRevoke = yield* auth.requireSession(d);
    yield* owner.unbindSession(a, d.sessionId);
    yield* auth.awaitInvalidation(d, beforeRevoke);
    expect((yield* auth.requireSession(d).pipe(Effect.flip))._tag).toBe("CoordinatorAccessDenied");
    yield* owner.bindSession(a, d.sessionId, "viewer");
    yield* auth.requireSession(d, ["orchestration:read"]);
  }).pipe(Effect.provide(testLayer)),
);
