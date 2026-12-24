import { coordinatorSetupRpcHandlers } from "./coordinatorSetupRpc.ts";
import * as RpcAuthorization from "./RpcAuthorization.ts";
import * as RpcTest from "effect/rpc/RpcTest";
import { AuthAdministrativeClientScopes } from "@linecamp/contracts/auth";
import { WS_METHODS, WsRpcGroup } from "@linecamp/contracts/rpc";
import * as CoordinatorSetup from "./CoordinatorSetup.ts";
import * as DatabaseStorage from "../persistence/DatabaseStorage.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@linecamp/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ProcessRunner from "../processRunner.ts";
import { acquireServerOwnership, ServerOwnershipLease } from "../serverOwnership.ts";
import * as SessionStore from "./SessionStore.ts";
import * as ServerSecretStore from "./ServerSecretStore.ts";
import * as WorkspaceOwner from "./WorkspaceOwner.ts";
import * as HostLocalAdmin from "./HostLocalAdmin.ts";
import * as CoordinatorPolicy from "./CoordinatorPolicy.ts";
import { coordinatorActivationPreflight } from "./coordinatorActivationPreflight.ts";
import * as CoordinatorActivation from "./CoordinatorActivation.ts";

const dependencies = Layer.mergeAll(WorkspaceOwner.layer, CoordinatorPolicy.layer).pipe(
  Layer.provideMerge(SessionStore.layer),
  Layer.provideMerge(Sqlite.layerMemory),
  Layer.provideMerge(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provideMerge(ProcessRunner.layer),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "lc-activation-test-" })),
  Layer.provide(NodeServices.layer),
  Layer.provide(NodeCrypto.layer),
);

it.effect(
  "pending transitions require exact owner authority, revisions and exclusive ownership; reversal preserves records and requires restart",
  () =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const owner = yield* WorkspaceOwner.WorkspaceOwner;
      const policy = yield* CoordinatorPolicy.CoordinatorPolicy;
      const sql = yield* SqlClient.SqlClient;
      const config = yield* ServerConfig.ServerConfig;
      const ownership = yield* acquireServerOwnership(config.serverRuntimeStatePath).pipe(
        Effect.provideService(HostProcess.HomeDirectory, config.baseDir),
      );
      const input = { audience: "client", scopes: AuthAdministrativeClientScopes } as const;
      const a = yield* sessions.issue(input);
      const b = yield* sessions.issue(input);
      const agent = yield* sessions.issue({
        ...input,
        audience: "agent",
        client: { label: "owner", deviceType: "bot" },
      });
      yield* owner.claim(a);
      const before = yield* owner.listBindings(a);
      const initial = yield* policy.status;
      yield* Effect.gen(function* () {
        const activation = yield* CoordinatorActivation.CoordinatorActivation;
        expect((yield* activation.request(a, initial.revision).pipe(Effect.flip)).reason).toBe(
          "ownership_required",
        );
      }).pipe(Effect.provide(CoordinatorActivation.layer));
      const admitted = yield* CoordinatorPolicy.externalAdmission;
      yield* Effect.gen(function* () {
        const activation = yield* CoordinatorActivation.CoordinatorActivation;
        for (const caller of [b, agent])
          expect(
            (yield* activation.request(caller, initial.revision).pipe(Effect.flip)).reason,
          ).toBe("authority_required");
        expect((yield* activation.request(a, initial.revision + 1).pipe(Effect.flip)).reason).toBe(
          "stale_revision",
        );
        yield* activation.request(a, initial.revision);
        const pending = yield* policy.status;
        expect((yield* admitted.check.pipe(Effect.flip))._tag).toBe("AutomaticRootDisabled");
        expect(yield* coordinatorActivationPreflight()).toBe(false);
        yield* sql`UPDATE coordinator_activation SET requested_pid = 1`;
        expect(yield* coordinatorActivationPreflight()).toBe(false);
        expect(
          (yield* sql<{
            blockers_json: string;
          }>`SELECT blockers_json FROM coordinator_activation`)[0]!.blockers_json,
        ).toContain("restart_required");
        expect(pending.pending).toBe(true);
        expect(pending.enabled).toBe(false);
        expect(pending.epoch).toBe(initial.epoch);
        expect(pending.revision).toBe(initial.revision + 1);
        const [proposal] = yield* sql<{
          proposed_epoch: string;
        }>`SELECT proposed_epoch FROM coordinator_activation`;
        expect(proposal!.proposed_epoch).not.toBe(initial.epoch);
        expect((yield* activation.request(a, initial.revision).pipe(Effect.flip)).reason).toBe(
          "stale_revision",
        );
        yield* activation.request(a, pending.revision);
        expect(yield* policy.status).toEqual(pending);
        expect((yield* policy.requireNewWorkAllowed.pipe(Effect.flip))._tag).toBe(
          "AutomaticRootDisabled",
        );
        expect((yield* policy.requireAutomaticRootsAllowed.pipe(Effect.flip))._tag).toBe(
          "AutomaticRootDisabled",
        );
        expect((yield* activation.reverse(b, pending.revision).pipe(Effect.flip)).reason).toBe(
          "authority_required",
        );
        const admin = yield* (yield* HostLocalAdmin.HostLocalAdmin).issue(
          AuthAdministrativeClientScopes,
        );
        expect(yield* activation.reverse(admin, pending.revision)).toEqual({
          restartRequired: true,
        });
        expect((yield* policy.status).enabled).toBe(false);
        expect((yield* policy.status).pending).toBeUndefined();
        expect((yield* policy.status).epoch).toBe(initial.epoch);
        expect((yield* policy.requireNewWorkAllowed.pipe(Effect.flip))._tag).toBe(
          "AutomaticRootDisabled",
        );
        expect(yield* owner.listBindings(a)).toEqual(before);
      }).pipe(
        Effect.provide(CoordinatorActivation.layer),
        Effect.provideService(ServerOwnershipLease, ownership.lease),
      );
    }).pipe(
      Effect.provide(Layer.mergeAll(dependencies, NodeCrypto.layer, NodeServices.layer)),
      Effect.scoped,
    ),
);

it.effect.each([false, true])(
  "setup persists before restart and reconciles retries (supervised=%s)",
  (supervised) =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const owner = yield* WorkspaceOwner.WorkspaceOwner;
      const policy = yield* CoordinatorPolicy.CoordinatorPolicy;
      const sql = yield* SqlClient.SqlClient;
      const config = yield* ServerConfig.ServerConfig;
      const ownership = yield* acquireServerOwnership(config.serverRuntimeStatePath).pipe(
        Effect.provideService(HostProcess.HomeDirectory, config.baseDir),
      );
      const caller = yield* sessions.issue({
        audience: "client",
        scopes: AuthAdministrativeClientScopes,
      });
      const stranger = yield* sessions.issue({
        audience: "client",
        scopes: AuthAdministrativeClientScopes,
      });
      yield* owner.claim(caller);
      let restarts = 0;
      const restart = Effect.gen(function* () {
        const current = yield* policy.status;
        expect(current.pending || (yield* policy.executionParked)).toBe(true);
        expect(current.enabled).toBe(false);
        restarts++;
      });
      yield* Effect.gen(function* () {
        const setup = yield* CoordinatorSetup.CoordinatorSetup;
        const tags = [
          WS_METHODS.coordinatorSetupStatus,
          WS_METHODS.coordinatorSetupActivate,
          WS_METHODS.coordinatorSetupReverse,
        ] as const;
        const group = WsRpcGroup.omit(
          ...[...WsRpcGroup.requests.keys()].filter(
            (
              tag,
            ): tag is Exclude<
              keyof typeof RpcAuthorization.RPC_REQUIRED_SCOPES,
              (typeof tags)[number]
            > => !(tags as ReadonlyArray<string>).includes(tag),
          ),
        );
        const handlers = group.toLayer(coordinatorSetupRpcHandlers(caller));
        const rpc = yield* RpcTest.makeClient(group).pipe(
          Effect.provide(Layer.merge(handlers, RpcAuthorization.layer(caller.scopes))),
        );
        const initial = yield* rpc[WS_METHODS.coordinatorSetupStatus]({});
        expect(initial.state).toBe("setup");
        expect((yield* setup.status(stranger).pipe(Effect.flip)).reason).toBe("authority_required");
        expect(
          (yield* setup
            .activate({ ...caller, scopes: ["access:write"] }, initial.revision)
            .pipe(Effect.flip)).reason,
        ).toBe("authority_required");
        const host = yield* (yield* HostLocalAdmin.HostLocalAdmin).issue(
          AuthAdministrativeClientScopes,
        );
        expect((yield* setup.activate(host, initial.revision).pipe(Effect.flip)).reason).toBe(
          "authority_required",
        );
        yield* sql`CREATE TRIGGER setup_failure BEFORE INSERT ON coordinator_activation BEGIN SELECT RAISE(ABORT, 'synthetic persistence failure'); END`;
        expect((yield* setup.activate(caller, initial.revision).pipe(Effect.flip)).reason).toBe(
          "unavailable",
        );
        expect(restarts).toBe(0);
        yield* sql`DROP TRIGGER setup_failure`;
        const accepted = yield* rpc[WS_METHODS.coordinatorSetupActivate]({
          expectedRevision: initial.revision,
        });
        expect(accepted.enforcement).toBe("pending");
        expect(accepted.state).toBe(supervised ? "restarting" : "restart_required");
        expect((yield* setup.activate(caller, initial.revision).pipe(Effect.flip)).reason).toBe(
          "stale_revision",
        );
        expect(yield* setup.activate(caller, accepted.revision)).toEqual(accepted);
        expect(yield* setup.status(caller)).toEqual(accepted);
        expect(restarts).toBe(supervised ? 1 : 0);
        const reversed = yield* setup.reverse(host, accepted.revision);
        expect(reversed.enforcement).toBe("off");
        expect(reversed.state).toBe(supervised ? "restarting" : "restart_required");
        expect(yield* policy.executionParked).toBe(true);
        expect(restarts).toBe(supervised ? 2 : 0);
        yield* sessions.revoke(caller.sessionId);
        expect((yield* setup.status(caller).pipe(Effect.flip)).reason).toBe("authority_required");
      }).pipe(
        Effect.provide(CoordinatorSetup.layer.pipe(Layer.provide(CoordinatorActivation.layer))),
        Effect.provideService(ServerOwnershipLease, ownership.lease),
        Effect.provideService(DatabaseStorage.ServerRestart, supervised ? restart : null),
      );
    }).pipe(
      Effect.provide(Layer.mergeAll(dependencies, NodeCrypto.layer, NodeServices.layer)),
      Effect.scoped,
    ),
);
