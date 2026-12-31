import * as ConnectionDriver from "../../../../packages/client-runtime/src/connection/driver.ts";
import * as ConnectionResolver from "../../../../packages/client-runtime/src/connection/resolver.ts";
import * as RemoteAuthorization from "../../../../packages/client-runtime/src/authorization/service.ts";
import * as Connectivity from "../../../../packages/client-runtime/src/connection/connectivity.ts";
import * as Wakeups from "../../../../packages/client-runtime/src/connection/wakeups.ts";
import { RpcSessionFactory } from "../../../../packages/client-runtime/src/rpc/session.ts";
import { createCoordinatorSetupRuntime } from "../../../../packages/client-runtime/src/state/coordinatorSetup.ts";
import { layerRemoteHttpClient } from "../../../../packages/client-runtime/src/rpc/http.ts";
import {
  PrimaryConnectionTarget,
  EnvironmentRegistry,
  EnvironmentSupervisor,
  type PreparedConnection,
} from "../../../../packages/client-runtime/src/connection/index.ts";
import { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import { CoordinatorSetupStatus } from "@linecamp/contracts/coordinatorSetup";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as CoordinatorSetup from "./CoordinatorSetup.ts";
import * as CoordinatorActivation from "./CoordinatorActivation.ts";
import * as SqlClient from "effect/sql/SqlClient";
import * as CoordinatorAuthorization from "./CoordinatorAuthorization.ts";
import * as CoordinatorPolicy from "./CoordinatorPolicy.ts";
import * as HostLocalAdmin from "./HostLocalAdmin.ts";
import * as SessionStore from "./SessionStore.ts";
import * as WorkspaceOwner from "./WorkspaceOwner.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthAccessTokenType,
  AuthAdministrativeClientScopes,
  AuthEnvironmentBootstrapTokenType,
  AuthTokenExchangeGrantType,
} from "@linecamp/contracts/auth";
import { EnvironmentHttpApi } from "@linecamp/contracts/environmentHttp";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import * as Etag from "effect/http/Etag";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpRouter from "effect/http/HttpRouter";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as EnvironmentAuth from "./EnvironmentAuth.ts";
import { makeDpopKey } from "./dpop.testkit.ts";
import * as ServerSecretStore from "./ServerSecretStore.ts";
import * as AuthHttp from "./http.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";

const decodeSetupStatus = Schema.decodeUnknownSync(CoordinatorSetupStatus);
const DEV_TOKEN = "reusable-dev-auth-token-that-is-long-enough";
class AuthTestApi extends HttpApi.make("environment").add(EnvironmentHttpApi.groups.auth) {}

const layerConfig = Layer.effect(
  ServerConfig.ServerConfig,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    return {
      ...config,
      mode: "web",
      devUrl: new URL("http://127.0.0.1:5173"),
      devAuthToken: Redacted.make(DEV_TOKEN),
    } satisfies ServerConfig.ServerConfig["Service"];
  }),
).pipe(Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "lc-auth-http-test-" })));

const layerEnvironmentAuth = Layer.merge(
  CoordinatorAuthorization.layer,
  CoordinatorSetup.layer.pipe(Layer.provide(CoordinatorActivation.layer)),
).pipe(
  Layer.provideMerge(CoordinatorPolicy.layer),
  Layer.provideMerge(WorkspaceOwner.layer),
  Layer.provideMerge(EnvironmentAuth.layer),
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provide(layerConfig),
);
const layerRoutes = HttpApiBuilder.layer(AuthTestApi).pipe(
  Layer.provide(AuthHttp.layer),
  Layer.provide(AuthHttp.layerAuthenticatedAuth),
  Layer.provideMerge(layerEnvironmentAuth),
  Layer.provide(layerConfig),
  Layer.provideMerge(
    HttpPlatform.layer.pipe(
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      Layer.provideMerge(Etag.layerWeak),
    ),
  ),
  Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const postJson = (path: string, body: unknown, headers?: Readonly<Record<string, string>>) =>
  new Request(`http://127.0.0.1${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: encodeJson(body),
  });

it.effect("sets the selected browser session cookies through the HTTP route", () =>
  Effect.gen(function* () {
    const random = yield* SecureRandom.SecureRandom;
    const secretStore = yield* ServerSecretStore.ServerSecretStore;
    const requestContext = Context.make(SecureRandom.SecureRandom, random).pipe(
      Context.add(ServerSecretStore.ServerSecretStore, secretStore),
    );
    return yield* Effect.acquireUseRelease(
      Effect.sync(
        () =>
          [
            HttpRouter.toWebHandler(layerRoutes, { disableLogger: true }),
            HttpRouter.toWebHandler(layerRoutes, { disableLogger: true }),
          ] as const,
      ),
      ([environmentA, environmentB]) =>
        Effect.promise(async () => {
          const devResponse = await environmentA.handler(
            postJson("/api/auth/browser-session", { credential: DEV_TOKEN }),
            requestContext,
          );
          expect(devResponse.status).toBe(200);
          const retiredScopeResponse = await environmentA.handler(
            new Request("http://127.0.0.1/oauth/token", {
              method: "POST",
              body: new URLSearchParams({
                grant_type: AuthTokenExchangeGrantType,
                subject_token: DEV_TOKEN,
                subject_token_type: AuthEnvironmentBootstrapTokenType,
                requested_token_type: AuthAccessTokenType,
                scope: "review:write",
              }),
            }),
            requestContext,
          );
          expect(retiredScopeResponse.status).toBe(400);
          expect(await retiredScopeResponse.json()).toMatchObject({ reason: "invalid_scope" });

          const devCookies = devResponse.headers.getSetCookie();
          const devCookie = devCookies.find((cookie) => cookie.startsWith("lc_dev_session_"));
          expect(devCookie).toContain("HttpOnly");
          expect(devCookie).toContain(`=${DEV_TOKEN};`);
          expect(devCookies).toContainEqual(
            expect.stringMatching(/^lc_session_[^=]*=;.*Max-Age=0/),
          );
          expect(devCookies.filter((cookie) => /;\s*Secure/i.test(cookie))).toEqual([]);
          const httpsResponse = await environmentA.handler(
            postJson(
              "/api/auth/browser-session",
              { credential: DEV_TOKEN },
              { "x-forwarded-proto": "https" },
            ),
            requestContext,
          );
          const httpsCookies = httpsResponse.headers.getSetCookie();
          expect(httpsCookies).toHaveLength(2);
          for (const cookie of httpsCookies) expect(cookie).toMatch(/;\s*Secure/i);
          const devCookieHeader = devCookie?.split(";", 1)[0] ?? "";
          const environmentBSession = await environmentB.handler(
            new Request("http://127.0.0.1/api/auth/session", {
              headers: { cookie: devCookieHeader },
            }),
            requestContext,
          );
          expect(environmentBSession.status).toBe(200);
          expect(await environmentBSession.json()).toMatchObject({ authenticated: true });

          const pairingResponse = await environmentA.handler(
            postJson(
              "/api/auth/pairing-token",
              { scopes: ["orchestration:read"] },
              { cookie: devCookieHeader },
            ),
            requestContext,
          );
          expect(pairingResponse.status).toBe(200);
          // Only a session with a proof key can bind a code to it.
          const unboundKeyResponse = await environmentA.handler(
            postJson(
              "/api/auth/pairing-token",
              { bindToSessionKey: true },
              { cookie: devCookieHeader },
            ),
            requestContext,
          );
          expect(unboundKeyResponse.status).toBe(400);
          expect(await unboundKeyResponse.json()).toMatchObject({ reason: "session_key_required" });
          const pairing = (await pairingResponse.json()) as { credential: string };
          const restrictedResponse = await environmentA.handler(
            postJson("/api/auth/browser-session", { credential: pairing.credential }),
            requestContext,
          );
          expect(restrictedResponse.status).toBe(200);
          const restrictedCookies = restrictedResponse.headers.getSetCookie();
          expect(restrictedCookies).toHaveLength(1);
          expect(restrictedCookies[0]).toMatch(/^lc_session_/);
          expect(restrictedCookies[0]).not.toContain("lc_dev_session_");
        }),
      ([environmentA, environmentB]) =>
        Effect.promise(() => Promise.all([environmentA.dispose(), environmentB.dispose()])),
    );
  }).pipe(
    Effect.provide(
      ServerSecretStore.layer.pipe(
        Layer.provide(layerConfig),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  ),
);

// The web handler runs on its own runtime, so proofs need wall-clock time.
it.live("checks token-endpoint DPoP proofs without writing replay state", () =>
  Effect.gen(function* () {
    const random = yield* SecureRandom.SecureRandom;
    const baseSecretStore = yield* ServerSecretStore.ServerSecretStore;
    const written: Array<string> = [];
    const recordingSecretStore = ServerSecretStore.ServerSecretStore.of({
      ...baseSecretStore,
      create: (name, value) =>
        Effect.sync(() => void written.push(name)).pipe(
          Effect.andThen(baseSecretStore.create(name, value)),
        ),
    });
    const requestContext = Context.make(SecureRandom.SecureRandom, random).pipe(
      Context.add(ServerSecretStore.ServerSecretStore, recordingSecretStore),
    );
    const url = "http://127.0.0.1/oauth/token";
    const key = makeDpopKey();
    const iat = Math.floor((yield* DateTime.now).epochMilliseconds / 1_000);
    const tokenRequest = (subjectToken: string, proof: string) =>
      new Request(url, {
        method: "POST",
        headers: { host: "127.0.0.1", dpop: proof },
        body: new URLSearchParams({
          grant_type: AuthTokenExchangeGrantType,
          subject_token: subjectToken,
          subject_token_type: AuthEnvironmentBootstrapTokenType,
          requested_token_type: AuthAccessTokenType,
        }),
      });
    return yield* Effect.acquireUseRelease(
      Effect.sync(() => HttpRouter.toWebHandler(layerRoutes, { disableLogger: true })),
      (environment) =>
        Effect.promise(async () => {
          const unknownToken = await environment.handler(
            tokenRequest("not-a-pairing-token", key.sign({ method: "POST", url, token: "", iat })),
            requestContext,
          );
          expect(unknownToken.status).toBe(401);
          expect(await unknownToken.json()).not.toHaveProperty("dpopFailureReason");

          const accepted = await environment.handler(
            tokenRequest(DEV_TOKEN, key.sign({ method: "POST", url, token: "", iat })),
            requestContext,
          );
          expect(accepted.status).toBe(200);
          expect(await accepted.json()).toMatchObject({ token_type: "DPoP" });

          const badProof = await environment.handler(
            tokenRequest(DEV_TOKEN, "not-a-proof"),
            requestContext,
          );
          expect(badProof.status).toBe(401);
          expect(badProof.headers.get("www-authenticate")).toBe("DPoP");
          expect(written).toEqual([]);
        }),
      (environment) => Effect.promise(() => environment.dispose()),
    );
  }).pipe(
    Effect.provide(
      ServerSecretStore.layer.pipe(
        Layer.provide(layerConfig),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  ),
);

it.effect("reports expired and revoked sessions on 401 without revealing unverified tokens", () =>
  Effect.gen(function* () {
    const services = yield* Layer.build(
      HttpRouter.serve(layerRoutes, { disableListenLog: true, disableLogger: true }).pipe(
        Layer.provideMerge(layerEnvironmentAuth),
        Layer.provide(ServerSecretStore.layer.pipe(Layer.provide(layerConfig))),
        Layer.provideMerge(NodeHttpServer.layerTest),
      ),
    );
    const serverAuth = Context.get(services, EnvironmentAuth.EnvironmentAuth);
    const client = Context.get(services, HttpClient.HttpClient);

    const expired = yield* serverAuth.issueSession();
    const revoked = yield* serverAuth.issueSession();
    yield* serverAuth.revokeSession(revoked.sessionId);

    const ticket = (authorization: string) =>
      client
        .execute(
          HttpClientRequest.post("/api/auth/websocket-ticket/rpc").pipe(
            HttpClientRequest.setHeader("authorization", authorization),
          ),
        )
        .pipe(
          Effect.flatMap((response) =>
            response.json.pipe(Effect.map((body) => ({ status: response.status, body }))),
          ),
        );

    const revokedReply = yield* ticket(`Bearer ${revoked.token}`);
    expect(revokedReply.status).toBe(401);
    expect(revokedReply.body).toMatchObject({
      code: "auth_invalid",
      reason: "invalid_credential",
      credentialFailureReason: "session_revoked",
    });

    yield* TestClock.adjust("31 days");
    const expiredReply = yield* ticket(`Bearer ${expired.token}`);
    expect(expiredReply.status).toBe(401);
    expect(expiredReply.body).toMatchObject({
      code: "auth_invalid",
      reason: "invalid_credential",
      credentialFailureReason: "session_expired",
    });

    const forgedReply = yield* ticket("Bearer forged.token");
    expect(forgedReply.status).toBe(401);
    expect(forgedReply.body).toMatchObject({
      code: "auth_invalid",
      reason: "invalid_credential",
    });
    expect(forgedReply.body).not.toHaveProperty("credentialFailureReason");
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.live(
  "gates active HTTP content, exposes safe status, and reserves recovery for host admins",
  () =>
    Effect.gen(function* () {
      const random = yield* SecureRandom.SecureRandom;
      const secrets = yield* ServerSecretStore.ServerSecretStore;
      const context = Context.make(SecureRandom.SecureRandom, random).pipe(
        Context.add(ServerSecretStore.ServerSecretStore, secrets),
      );
      const key = makeDpopKey();
      const iat = Math.floor((yield* DateTime.now).epochMilliseconds / 1000);
      let credentials:
        | {
            admin: string;
            ordinary: string;
            owner: string;
            viewer: string;
            controller: string;
            delegated: string;
            target: string;
            legacyId: string;
            legacyToken: string;
            dpop: string;
          }
        | undefined;
      const seed = Layer.effectDiscard(
        Effect.gen(function* () {
          const auth = yield* EnvironmentAuth.EnvironmentAuth;
          const sessions = yield* SessionStore.SessionStore;
          const owner = yield* WorkspaceOwner.WorkspaceOwner;
          const first = yield* sessions.issue({
            audience: "client",
            scopes: AuthAdministrativeClientScopes,
          });
          const target = yield* sessions.issue({
            audience: "client",
            scopes: AuthAdministrativeClientScopes,
          });
          const legacy = yield* sessions.issue({
            audience: "unknown",
            scopes: AuthAdministrativeClientScopes,
          });
          yield* owner.claim(first);
          const viewer = yield* sessions.issue({
            audience: "client",
            scopes: AuthAdministrativeClientScopes,
          });
          const controller = yield* sessions.issue({
            audience: "client",
            scopes: AuthAdministrativeClientScopes,
          });
          yield* owner.bindSession(first, viewer.sessionId, "viewer");
          yield* owner.bindSession(first, controller.sessionId, "controller");
          const ordinary = yield* auth.issueSession({
            subject: "cli",
            label: "linecamp cli",
            scopes: AuthAdministrativeClientScopes,
          });
          const admin = yield* (yield* HostLocalAdmin.HostLocalAdmin).issue(
            AuthAdministrativeClientScopes,
          );
          const pairing = yield* auth.issuePairingCredential(
            { scopes: AuthAdministrativeClientScopes },
            undefined,
            admin.sessionId,
          );
          const delegated = yield* auth.createBrowserSession(pairing.credential, {
            deviceType: "desktop",
          });
          const dpop = yield* sessions.issue({
            audience: "client",
            scopes: AuthAdministrativeClientScopes,
            proofKeyThumbprint: key.thumbprint,
          });
          const sql = yield* SqlClient.SqlClient;
          yield* sql`UPDATE coordinator_policy SET enabled = 1, revision = revision + 1`;
          yield* (yield* CoordinatorPolicy.CoordinatorPolicy).reload;
          credentials = {
            dpop: dpop.token,
            delegated: delegated.sessionToken,
            admin: admin.token,
            ordinary: ordinary.token,
            owner: first.token,
            viewer: viewer.token,
            controller: controller.token,
            target: target.sessionId,
            legacyId: legacy.sessionId,
            legacyToken: legacy.token,
          };
        }),
      ).pipe(Layer.provide(layerEnvironmentAuth));
      yield* Effect.acquireUseRelease(
        Effect.sync(() =>
          HttpRouter.toWebHandler(
            Layer.merge(layerRoutes, seed).pipe(
              Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
            ),
            { disableLogger: true },
          ),
        ),
        (app) =>
          Effect.promise(async () => {
            await app.handler(new Request("http://127.0.0.1/"), context);
            if (!credentials) throw new Error("Credential fixture did not initialize");
            const statusUrl = "http://127.0.0.1/api/auth/session";
            for (const [token, role] of [
              [credentials.viewer, "viewer"],
              [credentials.controller, "controller"],
            ] as const) {
              const response = await app.handler(
                new Request(statusUrl, { headers: { authorization: `Bearer ${token}` } }),
                context,
              );
              const body = await response.json();
              expect(body).toMatchObject({
                coordinatorBootstrap: { accessAllowed: true, currentSessionIsOwner: false },
                permissions: expect.arrayContaining(["orchestration:read"]),
              });
              expect(body).not.toMatchObject({
                permissions: expect.arrayContaining(["access:write"]),
              });
              if (role === "controller")
                expect(body).toMatchObject({
                  permissions: expect.arrayContaining(["orchestration:operate"]),
                });
              else
                expect(body).not.toMatchObject({
                  permissions: expect.arrayContaining(["orchestration:operate"]),
                });
              const denied = await app.handler(
                new Request("http://127.0.0.1/api/auth/coordinator/status", {
                  headers: { authorization: `Bearer ${token}` },
                }),
                context,
              );
              expect(denied.status).toBe(403);
            }
            const anonymous = await app.handler(new Request(statusUrl), context);
            const anonymousBody = await anonymous.json();
            expect(anonymousBody).toMatchObject({ authenticated: false });
            expect(anonymousBody).not.toHaveProperty("coordinatorBootstrap");
            const unbound = await app.handler(
              new Request(statusUrl, {
                headers: { authorization: `Bearer ${credentials.delegated}` },
              }),
              context,
            );
            expect(unbound.headers.get("cache-control")).toBe("no-store");
            expect(await unbound.json()).toMatchObject({
              authenticated: true,
              coordinatorBootstrap: {
                enforcement: "enabled",
                accessAllowed: false,
                currentSessionIsOwner: false,
                ownerClaimed: true,
              },
            });
            const proof = key.sign({
              method: "GET",
              url: statusUrl,
              token: credentials.dpop,
              iat,
            });
            const dpopStatus = await app.handler(
              new Request(statusUrl, {
                headers: {
                  host: "127.0.0.1",
                  authorization: `DPoP ${credentials.dpop}`,
                  dpop: proof,
                },
              }),
              context,
            );
            expect(dpopStatus.status).toBe(200);
            expect(await dpopStatus.json()).toMatchObject({
              authenticated: true,
              coordinatorBootstrap: { accessAllowed: false },
            });
            for (const [path, expected] of [
              ["/api/auth/websocket-ticket", 200],
              ["/api/auth/websocket-ticket/rpc", 200],
              ["/api/auth/websocket-ticket/media", 403],
              ["/api/auth/websocket-ticket/terminal", 403],
            ] as const) {
              const response = await app.handler(
                postJson(path, {}, { authorization: `Bearer ${credentials.delegated}` }),
                context,
              );
              expect(response.status).toBe(expected);
            }
            for (const use of ["media", "terminal"] as const) {
              for (const [token, expected] of [
                [credentials.admin, 403],
                [credentials.owner, use === "media" ? 200 : 400],
              ] as const) {
                const response = await app.handler(
                  postJson(
                    `/api/auth/websocket-ticket/${use}`,
                    {},
                    { authorization: `Bearer ${token}` },
                  ),
                  context,
                );
                expect(response.status).toBe(expected);
              }
            }
            for (const [token, confirmed, succeeds] of [
              [credentials.owner, true, false],
              [credentials.admin, false, false],
              [credentials.admin, true, true],
            ] as const) {
              const response = await app.handler(
                postJson(
                  "/api/auth/owner/recover",
                  {
                    sessionId: credentials.legacyId,
                    role: "controller",
                    confirmLegacyClient: confirmed,
                  },
                  { authorization: `Bearer ${token}` },
                ),
                context,
              );
              expect(response.ok).toBe(succeeds);
            }
            const adopted = await app.handler(
              new Request(statusUrl, {
                headers: { authorization: `Bearer ${credentials.legacyToken}` },
              }),
              context,
            );
            expect(await adopted.json()).toMatchObject({
              authenticated: true,
              coordinatorBootstrap: {
                accessAllowed: true,
                currentSessionIsOwner: false,
                requiresFreshPairing: false,
              },
              permissions: expect.arrayContaining(["orchestration:operate"]),
            });
            for (const token of [credentials.ordinary, credentials.owner, credentials.delegated]) {
              const response = await app.handler(
                postJson(
                  "/api/auth/owner/recover",
                  {
                    sessionId: credentials.target,
                    hostLocalAdmin: true,
                    subject: "cli",
                    label: "linecamp cli",
                  },
                  { authorization: `Bearer ${token}` },
                ),
                context,
              );
              expect(response.status).toBe(403);
              expect(await response.json()).toMatchObject({
                _tag: "EnvironmentHttpForbiddenError",
              });
            }
            for (const [token, expected] of [
              [credentials.owner, 200],
              [credentials.admin, 200],
              [credentials.ordinary, 403],
              [credentials.delegated, 403],
            ] as const) {
              const details = await app.handler(
                new Request("http://127.0.0.1/api/auth/coordinator/status", {
                  headers: { authorization: `Bearer ${token}` },
                }),
                context,
              );
              expect(details.status).toBe(expected);
              if (expected === 200)
                expect(await details.json()).toMatchObject({
                  state: "enabled",
                  enforcement: "enabled",
                  blockers: [],
                  supervised: false,
                });
            }
            const recovered = await app.handler(
              postJson(
                "/api/auth/owner/recover",
                { sessionId: credentials.target },
                { authorization: `Bearer ${credentials.admin}` },
              ),
              context,
            );
            expect(recovered.status).toBe(200);
            const details = await app.handler(
              new Request("http://127.0.0.1/api/auth/coordinator/status", {
                headers: { authorization: `Bearer ${credentials.admin}` },
              }),
              context,
            );
            const setup = decodeSetupStatus(await details.json());
            const reversed = await app.handler(
              postJson(
                "/api/auth/coordinator/reverse",
                { expectedRevision: setup.revision },
                { authorization: `Bearer ${credentials.admin}` },
              ),
              context,
            );
            expect(reversed.status).toBe(200);
            expect(await reversed.json()).toMatchObject({
              enforcement: "off",
              state: "restart_required",
              supervised: false,
            });
            const stale = await app.handler(
              postJson(
                "/api/auth/coordinator/reverse",
                { expectedRevision: setup.revision },
                { authorization: `Bearer ${credentials.admin}` },
              ),
              context,
            );
            expect(await stale.json()).toMatchObject({ reason: "stale_revision" });
          }),
        (app) => Effect.promise(() => app.dispose()),
      );
    }).pipe(
      Effect.provide(
        ServerSecretStore.layer.pipe(
          Layer.provideMerge(layerConfig),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
);

it.live(
  "recovers a parked owner through shared client state and authenticated HTTP without a socket",
  () =>
    Effect.gen(function* () {
      const context = Context.make(
        SecureRandom.SecureRandom,
        yield* SecureRandom.SecureRandom,
      ).pipe(
        Context.add(
          ServerSecretStore.ServerSecretStore,
          yield* ServerSecretStore.ServerSecretStore,
        ),
      );
      let token = "";
      let loseOwner: Effect.Effect<void> = Effect.void;
      const seed = Layer.effectDiscard(
        Effect.gen(function* () {
          const sessions = yield* SessionStore.SessionStore;
          const owner = yield* WorkspaceOwner.WorkspaceOwner;
          const issued = yield* sessions.issue({
            audience: "client",
            scopes: AuthAdministrativeClientScopes,
          });
          yield* owner.claim(issued);
          token = issued.token;
          const sql = yield* SqlClient.SqlClient;
          yield* sql`INSERT INTO coordinator_activation(singleton, proposed_epoch, requested_pid, blockers_json, inspected_pid) VALUES (1, 'synthetic-epoch', 1, '["workflows","execution_outbox"]', 2)`;
          yield* sql`UPDATE coordinator_policy SET revision = revision + 1`;
          yield* (yield* CoordinatorPolicy.CoordinatorPolicy).reload;
          loseOwner = sessions.revoke(issued.sessionId).pipe(Effect.asVoid, Effect.orDie);
        }),
      ).pipe(Layer.provide(layerEnvironmentAuth));
      const app = yield* Effect.acquireRelease(
        Effect.sync(() =>
          HttpRouter.toWebHandler(
            Layer.merge(layerRoutes, seed).pipe(
              Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
            ),
            { disableLogger: true },
          ),
        ),
        (app) => Effect.promise(() => app.dispose()),
      );
      yield* Effect.promise(() => app.handler(new Request("http://127.0.0.1/"), context));
      const target = new PrimaryConnectionTarget({
        environmentId: EnvironmentId.make("parked"),
        label: "Parked",
        httpBaseUrl: "http://127.0.0.1",
        wsBaseUrl: "ws://127.0.0.1",
      });
      const prepared: PreparedConnection = {
        target,
        environmentId: target.environmentId,
        label: target.label,
        httpBaseUrl: target.httpBaseUrl,
        socketUrl: "ws://127.0.0.1/ws",
        httpAuthorization: { _tag: "Bearer", token },
        descriptor: {
          environmentId: target.environmentId,
          label: target.label,
          serverVersion: "1.0.0",
          platform: { os: "linux", arch: "x64" },
          capabilities: {
            coordinatorSetup: true,
            coordinatorBootstrap: true,
            repositoryIdentity: false,
          },
        },
      };
      const replyReady = Promise.withResolvers<void>();
      const releaseReply = Promise.withResolvers<void>();
      let holdStatus = false;
      const httpLayer = layerRemoteHttpClient(async (input, init) => {
        const request = new Request(input, init);
        const path = new URL(request.url).pathname;
        if (path === "/.well-known/linecamp/environment") return Response.json(prepared.descriptor);
        const response = await app.handler(request, context);
        if (holdStatus && path === "/api/auth/coordinator/status") {
          replyReady.resolve();
          await releaseReply.promise;
        }
        return response;
      });
      let socketAttempts = 0;
      const driver = ConnectionDriver.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            httpLayer,
            Layer.succeed(ConnectionResolver.ConnectionResolver, {
              prepare: () => Effect.succeed(prepared),
              prepareForUpdate: () => Effect.die("Unexpected update preparation"),
            }),
            Layer.succeed(RpcSessionFactory, {
              connect: () =>
                Effect.sync(() => {
                  socketAttempts++;
                  throw new Error("Pending owner must not open a socket");
                }),
            }),
            Layer.succeed(RemoteAuthorization.RemoteEnvironmentAuthorization, {
              rememberCheckedDescriptor: () => Effect.void,
            } as unknown as RemoteAuthorization.RemoteEnvironmentAuthorization["Service"]),
          ),
        ),
      );
      const supervisor = yield* EnvironmentSupervisor.make(
        { target, profile: Option.none(), enabled: true },
        { initiallyDesired: true },
      ).pipe(
        Effect.provide(
          driver.pipe(
            Layer.provideMerge(
              Layer.merge(
                Connectivity.layer({ status: Effect.succeed("online"), changes: Stream.never }),
                Wakeups.layer({ changes: Stream.never }),
              ),
            ),
          ),
        ),
      );
      yield* SubscriptionRef.changes(supervisor.state).pipe(
        Stream.filter((state) => state.phase === "blocked"),
        Stream.runHead,
      );
      expect(Option.getOrNull(yield* SubscriptionRef.get(supervisor.prepared))).toBe(prepared);
      expect(socketAttempts).toBe(0);
      const followStream: EnvironmentRegistry.EnvironmentRegistry["Service"]["followStream"] = (
        _id,
        stream,
      ) => Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
      const run: EnvironmentRegistry.EnvironmentRegistry["Service"]["run"] = (_id, effect) =>
        Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
      const runtime = Atom.runtime(
        Layer.mergeAll(
          Layer.succeed(
            EnvironmentRegistry.EnvironmentRegistry,
            EnvironmentRegistry.EnvironmentRegistry.of({
              run,
              followStream,
            } as EnvironmentRegistry.EnvironmentRegistry["Service"]),
          ),
          httpLayer,
        ),
      );
      const registry = yield* Effect.acquireRelease(Effect.sync(AtomRegistry.make), (registry) =>
        Effect.sync(() => registry.dispose()),
      );
      const shared = createCoordinatorSetupRuntime(runtime);
      const controller = shared.coordinatorRecoveryController(registry, target.environmentId);
      const snapshots = yield* Queue.unbounded<ReturnType<typeof controller.getSnapshot>>();
      const stop = controller.subscribe(() =>
        Queue.offerUnsafe(snapshots, controller.getSnapshot()),
      );
      yield* Effect.addFinalizer(() => Effect.sync(stop));
      const nextStatus = Effect.gen(function* () {
        for (;;) {
          const value = yield* Queue.take(snapshots);
          if (value.status !== null) return value.status;
        }
      });
      const blocked = yield* nextStatus;
      expect(blocked).toMatchObject({
        enforcement: "pending",
        state: "blocked",
        blockers: ["workflows", "execution_outbox"],
      });
      expect(Option.isNone(yield* SubscriptionRef.get(supervisor.session))).toBe(true);
      holdStatus = true;
      const refresh = controller.refresh();
      yield* Effect.promise(() => replyReady.promise);
      yield* SubscriptionRef.set(supervisor.prepared, Option.none());
      for (;;) {
        if ((yield* Queue.take(snapshots)).access === "denied") break;
      }
      releaseReply.resolve();
      yield* Effect.promise(() => refresh);
      expect(controller.getSnapshot().status).toBeNull();
      holdStatus = false;
      yield* SubscriptionRef.set(supervisor.prepared, Option.some(prepared));
      yield* nextStatus;
      yield* Effect.promise(() => controller.change(true));
      expect(controller.getSnapshot().status).toMatchObject({
        enforcement: "off",
        state: "restart_required",
      });
      yield* loseOwner;
      yield* Effect.promise(() => controller.refresh());
      expect(controller.getSnapshot().status).toBeNull();
      expect(controller.getSnapshot().access).not.toBe("allowed");
    }).pipe(
      Effect.provide(
        ServerSecretStore.layer.pipe(
          Layer.provideMerge(layerConfig),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
);
