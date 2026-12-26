import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthAdministrativeClientScopes,
  type AuthClientMetadata,
  AuthStandardClientScopes,
  type WorkspaceRole,
} from "@linecamp/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as EnvironmentAuth from "./EnvironmentAuth.ts";
import * as ServerSecretStore from "./ServerSecretStore.ts";
import * as SessionStore from "./SessionStore.ts";
import * as WorkspaceOwner from "./WorkspaceOwner.ts";

const layerTest = EnvironmentAuth.layer.pipe(
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "lc-pairing-roles-test-" })),
);

const device: AuthClientMetadata = { deviceType: "desktop", os: "Linux", browser: "Firefox" };

const setup = Effect.gen(function* () {
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const sessions = yield* SessionStore.SessionStore;
  const owners = yield* WorkspaceOwner.WorkspaceOwner;
  const signedIn = (token: string) =>
    sessions.verify(token).pipe(
      Effect.map(({ sessionId, scopes }) => ({ sessionId, scopes })),
      Effect.orDie,
    );
  const openInBrowser = (credential: string) =>
    auth
      .createBrowserSession(credential, device)
      .pipe(Effect.flatMap(({ sessionToken }) => signedIn(sessionToken)));
  const openInApp = (credential: string, proofKeyThumbprint?: string) =>
    auth
      .exchangeBootstrapCredentialForAccessToken(
        credential,
        undefined,
        device,
        proofKeyThumbprint ? { proofKeyThumbprint } : undefined,
      )
      .pipe(Effect.flatMap(({ access_token }) => signedIn(access_token)));
  const roleOf = (session: Effect.Success<ReturnType<typeof signedIn>>) =>
    owners
      .requireWorkspaceAccess(session)
      .pipe(Effect.map(({ role, assigned }) => (assigned ? role : "unassigned")));
  const hostLink = (workspaceRole?: WorkspaceRole) =>
    auth.createPairingLink(workspaceRole ? { workspaceRole } : {});
  /** A server whose first device has paired, and so owns it. */
  const firstOwner = Effect.gen(function* () {
    return yield* openInBrowser((yield* hostLink()).credential);
  });
  return { auth, sessions, owners, openInBrowser, openInApp, roleOf, hostLink, firstOwner };
});

it.layer(Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer))("pairing roles", (it) => {
  it.effect("makes the first device of a new server its owner, and only that one", () =>
    Effect.gen(function* () {
      const { owners, openInBrowser, openInApp, roleOf, hostLink, firstOwner } = yield* setup;
      expect(yield* owners.isClaimed).toBe(false);
      const first = yield* firstOwner;
      expect(yield* roleOf(first)).toBe("owner");
      const browser = yield* openInBrowser((yield* hostLink()).credential);
      const app = yield* openInApp((yield* hostLink()).credential, "app-key");
      expect(yield* roleOf(browser)).toBe("unassigned");
      expect(yield* roleOf(app)).toBe("unassigned");
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("makes a browser that opens the startup link the owner of a new server", () =>
    Effect.gen(function* () {
      const { auth, openInBrowser, roleOf } = yield* setup;
      const { credential } = yield* auth.issueStartupPairingCredential();
      expect(yield* roleOf(yield* openInBrowser(credential))).toBe("owner");
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("gives a new server one owner when two devices pair at the same moment", () =>
    Effect.gen(function* () {
      const { openInBrowser, openInApp, roleOf, hostLink } = yield* setup;
      const [a, b, c] = [yield* hostLink(), yield* hostLink(), yield* hostLink()];
      const paired = yield* Effect.all(
        [openInBrowser(a.credential), openInApp(b.credential, "app-key"), openInApp(c.credential)],
        { concurrency: "unbounded" },
      );
      const roles = yield* Effect.forEach(paired, roleOf);
      expect(roles.toSorted()).toEqual(["owner", "unassigned", "unassigned"]);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("takes nothing from the devices of a server that has no owner yet", () =>
    Effect.gen(function* () {
      const { sessions, owners, openInBrowser, hostLink } = yield* setup;
      const legacy = yield* sessions.issue({ audience: "unknown" });
      yield* openInBrowser((yield* hostLink()).credential);
      expect(yield* owners.isClaimed).toBe(false);
      yield* sessions.revoke(legacy.sessionId);
      expect((yield* hostLink("controller").pipe(Effect.flip))._tag).toBe(
        "ServerAuthPairingRoleRefusedError",
      );
      // Someone at the server can still name the owner outright.
      yield* openInBrowser((yield* hostLink("owner")).credential);
      expect(yield* owners.isClaimed).toBe(true);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("never makes a linked server's or a narrowed device the owner", () =>
    Effect.gen(function* () {
      const { auth, owners, openInBrowser } = yield* setup;
      const peer = yield* auth.createPairingLink({ audience: "peer" });
      yield* openInBrowser(peer.credential);
      const narrow = yield* auth.createPairingLink({ scopes: ["orchestration:read"] });
      yield* openInBrowser(narrow.credential);
      const connect = yield* auth.createPairingLink({
        subject: EnvironmentAuth.CLOUD_CONNECT_SUBJECT,
      });
      yield* openInBrowser(connect.credential);
      expect(yield* owners.isClaimed).toBe(false);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("gives the paired device the role its owner picked, in a browser and in an app", () =>
    Effect.gen(function* () {
      const { auth, openInBrowser, openInApp, roleOf, firstOwner } = yield* setup;
      const owner = yield* firstOwner;
      for (const role of ["owner", "controller", "viewer"] as const) {
        const link = () =>
          auth.issuePairingCredential({ workspaceRole: role }, undefined, owner.sessionId);
        expect(yield* roleOf(yield* openInBrowser((yield* link()).credential))).toBe(role);
        const app = yield* openInApp((yield* link()).credential, `key-${role}`);
        expect(yield* roleOf(app)).toBe(role);
      }
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("keeps an app paired with a role renewable, with the role", () =>
    Effect.gen(function* () {
      const { auth, sessions, roleOf, hostLink, firstOwner } = yield* setup;
      yield* firstOwner;
      const { credential } = yield* hostLink("controller");
      const paired = yield* auth.exchangeBootstrapCredentialForAccessToken(
        credential,
        undefined,
        device,
        { proofKeyThumbprint: "app-key" },
      );
      const renewed = yield* auth.renewAccessToken(paired.access_token, "app-key", Effect.void);
      expect(yield* roleOf(yield* sessions.verify(renewed.access_token))).toBe("controller");
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("lists the role on a waiting link and hides who chose it", () =>
    Effect.gen(function* () {
      const { auth, firstOwner } = yield* setup;
      const owner = yield* firstOwner;
      yield* auth.issuePairingCredential(
        { workspaceRole: "controller" },
        undefined,
        owner.sessionId,
      );
      const [link] = yield* auth.listPairingLinks();
      expect(link).toMatchObject({ subject: "one-time-token", workspaceRole: "controller" });
      expect(JSON.stringify(link)).not.toContain(owner.sessionId);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("lets only an owner choose a role", () =>
    Effect.gen(function* () {
      const { auth, sessions, openInBrowser, hostLink, firstOwner } = yield* setup;
      yield* firstOwner;
      const controller = yield* openInBrowser((yield* hostLink("controller")).credential);
      const unassigned = yield* openInBrowser((yield* hostLink()).credential);
      const agent = yield* sessions.issue({
        audience: "agent",
        scopes: AuthAdministrativeClientScopes,
      });
      for (const caller of [controller, unassigned, agent]) {
        const refused = yield* auth
          .issuePairingCredential({ workspaceRole: "viewer" }, undefined, caller.sessionId)
          .pipe(Effect.flip);
        expect(refused).toMatchObject({
          _tag: "ServerAuthPairingRoleRefusedError",
          reason: "owner_required",
        });
      }
      expect(yield* auth.listPairingLinks()).toHaveLength(0);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("gives no role once the owner who chose it is demoted, removed or signed out", () =>
    Effect.gen(function* () {
      const { auth, owners, openInBrowser, roleOf, hostLink, firstOwner } = yield* setup;
      const owner = yield* firstOwner;
      const endings = [
        (sessionId: typeof owner.sessionId) => owners.bindSession(owner, sessionId, "controller"),
        (sessionId: typeof owner.sessionId) => owners.unbindSession(owner, sessionId),
        (sessionId: typeof owner.sessionId) => auth.revokeSession(sessionId),
      ];
      for (const end of endings) {
        const second = yield* openInBrowser((yield* hostLink("owner")).credential);
        const link = yield* auth.issuePairingCredential(
          { workspaceRole: "owner" },
          undefined,
          second.sessionId,
        );
        yield* end(second.sessionId);
        expect(yield* roleOf(yield* openInBrowser(link.credential))).toBe("unassigned");
      }
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("refuses an owner code without the permissions an owner needs", () =>
    Effect.gen(function* () {
      const { auth, openInApp, roleOf, hostLink, firstOwner } = yield* setup;
      yield* firstOwner;
      expect(
        yield* auth
          .createPairingLink({ workspaceRole: "owner", scopes: ["orchestration:read"] })
          .pipe(Effect.flip),
      ).toMatchObject({ reason: "owner_permissions" });
      // An app can ask for less than its code holds, and then it cannot act as an owner.
      const { credential } = yield* hostLink("owner");
      const narrowed = yield* auth.exchangeBootstrapCredentialForAccessToken(
        credential,
        ["orchestration:read"],
        device,
      );
      const session = yield* (yield* SessionStore.SessionStore).verify(narrowed.access_token);
      expect(yield* roleOf(session)).toBe("unassigned");
      expect(yield* roleOf(yield* openInApp((yield* hostLink("owner")).credential))).toBe("owner");
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("holds an agent approved with a controller or viewer code to reading", () =>
    Effect.gen(function* () {
      const { auth, openInBrowser, roleOf, hostLink, firstOwner } = yield* setup;
      yield* firstOwner;
      for (const role of ["controller", "viewer"] as const) {
        const { credential } = yield* hostLink(role);
        expect(
          yield* auth.consumeMcpApprovalCode(credential, "full-access").pipe(Effect.flip),
        ).toMatchObject({ reason: "insufficient_scope" });
        // The refused code is unspent.
        expect(yield* roleOf(yield* openInBrowser(credential))).toBe(role);
        const reading = yield* hostLink(role);
        expect(yield* auth.consumeMcpApprovalCode(reading.credential, "read-only")).toBe(
          "read-only",
        );
      }
      const { credential } = yield* hostLink("owner");
      expect(yield* auth.consumeMcpApprovalCode(credential, "full-access")).toBe("full-access");
      const plain = yield* auth.createPairingLink({ scopes: AuthStandardClientScopes });
      expect(yield* auth.consumeMcpApprovalCode(plain.credential, "full-access")).toBe(
        "full-access",
      );
    }).pipe(Effect.provide(layerTest)),
  );
});
