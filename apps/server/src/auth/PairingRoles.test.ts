import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthAdministrativeClientScopes,
  type AuthClientMetadata,
  AuthStandardClientScopes,
} from "@linecamp/contracts/auth";
import type { WorkspaceRole } from "@linecamp/contracts/workspaceRole";
import { expect, it } from "@effect/vitest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as EnvironmentAuth from "./EnvironmentAuth.ts";
import * as PairingGrantStore from "./PairingGrantStore.ts";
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
  /** One browser that opens each code in turn, signed in from the one before. */
  const sameBrowser = () => {
    let cookie: string | undefined;
    return (credential: string) =>
      auth.createBrowserSession(credential, device, cookie).pipe(
        Effect.tap(({ sessionToken }) => Effect.sync(() => (cookie = sessionToken))),
        Effect.flatMap(({ sessionToken }) => signedIn(sessionToken)),
      );
  };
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
  const claimed = owners.pairingOutlook.pipe(Effect.map((outlook) => outlook.claimed));
  return {
    auth,
    sessions,
    owners,
    claimed,
    openInBrowser,
    sameBrowser,
    openInApp,
    roleOf,
    hostLink,
    firstOwner,
  };
});

it.layer(Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer))("pairing roles", (it) => {
  it.effect("makes the first device of a new server its owner, and only that one", () =>
    Effect.gen(function* () {
      const { claimed, openInBrowser, openInApp, roleOf, hostLink, firstOwner } = yield* setup;
      expect(yield* claimed).toBe(false);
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
      const { sessions, claimed, openInBrowser, hostLink } = yield* setup;
      const legacy = yield* sessions.issue({ audience: "unknown" });
      yield* openInBrowser((yield* hostLink()).credential);
      expect(yield* claimed).toBe(false);
      yield* sessions.revoke(legacy.sessionId);
      expect((yield* hostLink("controller").pipe(Effect.flip))._tag).toBe(
        "ServerAuthPairingRoleRefusedError",
      );
      // Someone at the server can still name the owner outright.
      yield* openInBrowser((yield* hostLink("owner")).credential);
      expect(yield* claimed).toBe(true);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect.each<
    readonly [
      string,
      NonNullable<Parameters<EnvironmentAuth.EnvironmentAuth["Service"]["createPairingLink"]>[0]>,
    ]
  >([
    ["a linked server's device", { audience: "peer" }],
    ["a narrowed device", { scopes: ["orchestration:read"] }],
    ["a LineCamp Connect device", { subject: EnvironmentAuth.CLOUD_CONNECT_SUBJECT }],
  ])("never makes %s the owner, even alone", ([, link]) =>
    Effect.gen(function* () {
      const { auth, claimed, openInBrowser } = yield* setup;
      yield* openInBrowser((yield* auth.createPairingLink(link)).credential);
      expect(yield* claimed).toBe(false);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("keeps the owner when their browser opens another code", () =>
    Effect.gen(function* () {
      const { auth, sameBrowser, openInBrowser, roleOf, hostLink } = yield* setup;
      const open = sameBrowser();
      const first = yield* open((yield* hostLink()).credential);
      // With another device signed in, only what the browser already held can keep it the owner.
      yield* openInBrowser((yield* hostLink("controller")).credential);
      expect(yield* roleOf(yield* open((yield* hostLink()).credential))).toBe("owner");
      const startup = yield* auth.issueStartupPairingCredential();
      const again = yield* open(startup.credential);
      expect(yield* roleOf(again)).toBe("owner");
      const ownViewerLink = yield* auth.issuePairingCredential(
        { workspaceRole: "viewer" },
        undefined,
        again.sessionId,
      );
      expect(yield* roleOf(yield* open(ownViewerLink.credential))).toBe("owner");
      expect((yield* roleOf(first).pipe(Effect.flip)).reason).toBe("session_unavailable");
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect(
    "raises a browser that opens a code with a higher role, and passes on no lost one",
    () =>
      Effect.gen(function* () {
        const { auth, owners, sameBrowser, roleOf, hostLink, firstOwner } = yield* setup;
        const owner = yield* firstOwner;
        const open = sameBrowser();
        yield* open((yield* hostLink("viewer")).credential);
        const raised = yield* open((yield* hostLink("controller")).credential);
        expect(yield* roleOf(raised)).toBe("controller");
        yield* auth.revokeSession(raised.sessionId);
        expect(yield* roleOf(yield* open((yield* hostLink()).credential))).toBe("unassigned");
        const second = yield* open((yield* hostLink("controller")).credential);
        yield* owners.unbindSession(owner, second.sessionId);
        expect(yield* roleOf(yield* open((yield* hostLink()).credential))).toBe("unassigned");
      }).pipe(Effect.provide(layerTest)),
  );

  it.effect("lets the only owner back in after their sign-in ends", () =>
    Effect.gen(function* () {
      const { auth, owners, openInBrowser, openInApp, roleOf, hostLink, firstOwner } = yield* setup;
      const first = yield* firstOwner;
      const { principalId } = yield* owners.requireOwner(first);
      yield* TestClock.adjust(Duration.days(31));
      const back = yield* openInBrowser((yield* hostLink()).credential);
      expect(yield* owners.requireOwner(back)).toMatchObject({ principalId, role: "owner" });
      // Not while anyone else is signed in: they would gain an owner nobody chose.
      yield* openInApp((yield* hostLink("controller")).credential, "app-key");
      yield* auth.revokeSession(back.sessionId);
      expect(yield* roleOf(yield* openInBrowser((yield* hostLink()).credential))).toBe(
        "unassigned",
      );
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("does not let a removed owner back in with a code they made before", () =>
    Effect.gen(function* () {
      const { auth, openInBrowser, roleOf, hostLink, firstOwner } = yield* setup;
      const stolen = yield* firstOwner;
      const kept = yield* auth.issuePairingCredential({}, undefined, stolen.sessionId);
      yield* auth.revokeSession(stolen.sessionId);
      const back = yield* openInBrowser(kept.credential);
      expect(yield* roleOf(back)).toBe("unassigned");
      yield* auth.revokeSession(back.sessionId);
      expect(yield* roleOf(yield* openInBrowser((yield* hostLink()).credential))).toBe("owner");
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect.each(["viewer", "removed"] as const)(
    "does not raise a %s browser that is the only one left",
    (held) =>
      Effect.gen(function* () {
        const { auth, owners, sameBrowser, roleOf, hostLink, firstOwner } = yield* setup;
        const owner = yield* firstOwner;
        const open = sameBrowser();
        const browser = yield* open((yield* hostLink("viewer")).credential);
        if (held === "removed") yield* owners.unbindSession(owner, browser.sessionId);
        yield* auth.revokeSession(owner.sessionId);
        expect(yield* roleOf(yield* open((yield* hostLink()).credential))).toBe(
          held === "viewer" ? "viewer" : "unassigned",
        );
      }).pipe(Effect.provide(layerTest)),
  );

  it.effect("leaves a server without an owner alone while a Connect device sleeps", () =>
    Effect.gen(function* () {
      const { claimed, owners, openInBrowser, hostLink } = yield* setup;
      const connect = yield* PairingGrantStore.PairingGrantStore;
      yield* connect.trustConnectDevice("phone-key", device);
      expect((yield* owners.pairingOutlook).nextDeviceOwns).toBe(false);
      yield* openInBrowser((yield* hostLink()).credential);
      expect(yield* claimed).toBe(false);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("keeps an app that owns a new server through the startup code signed in", () =>
    Effect.gen(function* () {
      const { auth, sessions, roleOf } = yield* setup;
      const { credential } = yield* auth.issueStartupPairingCredential();
      const paired = yield* auth.exchangeBootstrapCredentialForAccessToken(
        credential,
        undefined,
        device,
        { proofKeyThumbprint: "app-key" },
      );
      yield* TestClock.adjust(Duration.minutes(50));
      const renewed = yield* auth.renewAccessToken(paired.access_token, "app-key", Effect.void);
      yield* TestClock.adjust(Duration.minutes(50));
      expect(yield* roleOf(yield* sessions.verify(renewed.access_token))).toBe("owner");
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("signs out a device whose role could not be saved", () =>
    Effect.gen(function* () {
      const { auth, sessions, hostLink, firstOwner } = yield* setup;
      const sql = yield* SqlClient.SqlClient;
      const owner = yield* firstOwner;
      const { credential } = yield* hostLink("controller");
      yield* sql`CREATE TRIGGER refuse_roles BEFORE INSERT ON workspace_owner_sessions
        BEGIN SELECT RAISE(ABORT, 'refused'); END`;
      expect(yield* auth.createBrowserSession(credential, device).pipe(Effect.flip)).toMatchObject({
        _tag: "ServerAuthWorkspaceRoleError",
      });
      expect((yield* sessions.listActive()).map((session) => session.sessionId)).toEqual([
        owner.sessionId,
      ]);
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
