import * as HostLocalAdmin from "../auth/HostLocalAdmin.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { AuthAdministrativeClientScopes } from "@linecamp/contracts/auth";
import { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import type { OrchestratorMcpCapabilitiesResult } from "@linecamp/contracts/orchestratorMcp";
import { ProviderInstanceId } from "@linecamp/contracts/providerInstance";
import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as WorkspaceOwner from "../auth/WorkspaceOwner.ts";
import * as AgentProfiles from "./AgentProfiles.ts";
import * as ProfileReadiness from "./ProfileReadiness.ts";

const unavailable: ProfileReadiness.ProfileReadiness["Service"]["check"] = (profile) =>
  Effect.succeed({
    profileId: profile.id,
    profileRevision: profile.revision,
    checkedAt: "2026-01-01T00:00:00.000Z",
    status: "unknown",
    reason: "unknown",
    providerAvailable: null,
    verifiedTaskReady: false,
  });
const testLayer = (
  check = unavailable,
  remoteCatalog: ProfileReadiness.ProfileReadiness["Service"]["remoteCatalog"] = () =>
    Effect.die("unexpected catalog request"),
) =>
  AgentProfiles.layer.pipe(
    Layer.provide(
      Layer.succeed(ProfileReadiness.ProfileReadiness, {
        check,
        remoteCatalog,
        remoteProjects: () => Effect.die("unexpected remote projects request"),
      }),
    ),
    Layer.provideMerge(WorkspaceOwner.layer),
    Layer.provideMerge(SessionStore.layer),
    Layer.provideMerge(Sqlite.layerMemory),
    Layer.provide(ServerSecretStore.layer),
    Layer.provide(ServerEnvironment.layerIdentity),
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "lc-profiles-test-" })),
    Layer.provide(NodeServices.layer),
    Layer.provide(NodeCrypto.layer),
  );
const input = {
  id: "researcher",
  name: "Researcher",
  purpose: "Inspect the project",
  environmentId: EnvironmentId.make("actual-host-id"),
  modelSelection: {
    instanceId: ProviderInstanceId.make("provider-one"),
    model: "model-one",
    options: [{ id: "effort", value: "high" }],
  },
  runtimeModeCeiling: "approval-required",
} as const;
const ownerInput = { audience: "client", scopes: AuthAdministrativeClientScopes } as const;

it.effect(
  "persists options and host, deduplicates concurrent create, and returns the original retry after edits",
  () =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const owner = yield* WorkspaceOwner.WorkspaceOwner;
      const profiles = yield* AgentProfiles.AgentProfiles;
      const caller = yield* sessions.issue(ownerInput);
      yield* owner.claim(caller);
      const [a, b] = yield* Effect.all(
        [profiles.create(caller, input), profiles.create(caller, input)],
        { concurrency: "unbounded" },
      );
      expect(a).toEqual(b);
      expect(a).toMatchObject({
        revision: 1,
        concurrency: 1,
        modelSelection: input.modelSelection,
        environmentId: input.environmentId,
      });
      const edited = yield* profiles.update(caller, {
        ...input,
        name: "Changed",
        expectedRevision: 1,
        concurrency: 2,
      });
      expect(edited.revision).toBe(2);
      const phone = yield* sessions.issue(ownerInput);
      for (const role of ["controller", "viewer"] as const) {
        yield* owner.bindSession(caller, phone.sessionId, role);
        expect(yield* profiles.get(phone, input.id)).toEqual(edited);
        expect(
          (yield* profiles
            .create(phone, { ...input, id: "unauthorized-profile" })
            .pipe(Effect.flip)).reason,
        ).toBe("owner_required");
      }
      expect(yield* profiles.create(caller, input)).toEqual(a);
      expect(
        (yield* profiles.create(caller, { ...input, purpose: "Other" }).pipe(Effect.flip)).reason,
      ).toBe("id_conflict");
      expect(
        yield* profiles
          .get(caller, input.id)
          .pipe(Effect.provideService(SqlClient.SafeIntegers, true)),
      ).toEqual(edited);
      const recovered = yield* sessions.issue(ownerInput);
      const admin = yield* (yield* HostLocalAdmin.HostLocalAdmin).issue(
        AuthAdministrativeClientScopes,
      );
      yield* sessions.revoke(caller.sessionId);
      yield* owner.recoverSession(admin, recovered.sessionId);
      expect(yield* profiles.get(recovered, input.id)).toEqual(edited);
      expect(yield* profiles.create(recovered, input)).toEqual(a);
    }).pipe(Effect.provide(testLayer())),
);

it.effect(
  "serializes revisions and archive/restore, requiring owner and ordinary scopes independently",
  () =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const owner = yield* WorkspaceOwner.WorkspaceOwner;
      const profiles = yield* AgentProfiles.AgentProfiles;
      const caller = yield* sessions.issue(ownerInput);
      const outsider = yield* sessions.issue(ownerInput);
      yield* owner.claim(caller);
      expect((yield* profiles.create(outsider, input).pipe(Effect.flip)).reason).toBe(
        "owner_required",
      );
      yield* profiles.create(caller, input);
      const updates = yield* Effect.all(
        [
          profiles
            .update(caller, { ...input, name: "One", expectedRevision: 1, concurrency: 1 })
            .pipe(Effect.result),
          profiles
            .update(caller, { ...input, name: "Two", expectedRevision: 1, concurrency: 1 })
            .pipe(Effect.result),
        ],
        { concurrency: "unbounded" },
      );
      expect(updates.filter((result) => result._tag === "Success")).toHaveLength(1);
      const archived = yield* profiles.setArchived(caller, {
        id: input.id,
        expectedRevision: 2,
        archived: true,
      });
      expect(archived.revision).toBe(3);
      expect(yield* profiles.list(caller)).toEqual([]);
      expect(yield* profiles.list(caller, true)).toEqual([archived]);
      expect(
        (yield* profiles
          .setArchived(caller, { id: input.id, expectedRevision: 2, archived: false })
          .pipe(Effect.flip)).reason,
      ).toBe("revision_conflict");
      expect(
        (yield* profiles.setArchived(caller, {
          id: input.id,
          expectedRevision: 3,
          archived: false,
        })).revision,
      ).toBe(4);
      const reader = yield* sessions.issue({ ...ownerInput, scopes: ["orchestration:read"] });
      yield* owner.bindSession(caller, reader.sessionId);
      expect(yield* profiles.list(reader)).toHaveLength(1);
      expect(
        (yield* profiles
          .update(reader, { ...input, expectedRevision: 4, concurrency: 1 })
          .pipe(Effect.flip)).reason,
      ).toBe("owner_required");
      expect(
        (yield* profiles
          .update(
            { ...reader, scopes: AuthAdministrativeClientScopes },
            { ...input, expectedRevision: 4, concurrency: 1 },
          )
          .pipe(Effect.flip)).reason,
      ).toBe("owner_required");
      yield* sessions.revoke(caller.sessionId);
      expect((yield* profiles.get(caller, input.id).pipe(Effect.flip)).reason).toBe(
        "session_unavailable",
      );
    }).pipe(Effect.provide(testLayer())),
);

it.effect("rechecks ownership before returning a slow readiness result", () =>
  Effect.gen(function* () {
    const entered = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    yield* Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const owner = yield* WorkspaceOwner.WorkspaceOwner;
      const profiles = yield* AgentProfiles.AgentProfiles;
      const caller = yield* sessions.issue(ownerInput);
      yield* owner.claim(caller);
      yield* profiles.create(caller, input);
      const pending = yield* profiles
        .readiness(caller, { id: input.id })
        .pipe(Effect.result, Effect.forkScoped);
      yield* Deferred.await(entered);
      yield* sessions.revoke(caller.sessionId);
      yield* Deferred.succeed(release, undefined);
      expect(yield* Fiber.join(pending)).toMatchObject({
        _tag: "Failure",
        failure: { reason: "session_unavailable" },
      });
    }).pipe(
      Effect.provide(
        testLayer((profile) =>
          Deferred.succeed(entered, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.andThen(unavailable(profile)),
          ),
        ),
      ),
    );
  }),
);

it.effect("authorizes catalog reads before dispatch and after remote completion", () =>
  Effect.gen(function* () {
    const entered = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    yield* Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const owner = yield* WorkspaceOwner.WorkspaceOwner;
      const profiles = yield* AgentProfiles.AgentProfiles;
      const caller = yield* sessions.issue(ownerInput);
      const other = yield* sessions.issue(ownerInput);
      yield* owner.claim(caller);
      const request = {
        environmentId: input.environmentId,
        search: "model",
        runtimeModeCeiling: "approval-required" as const,
      };
      yield* owner.unbindSession(caller, other.sessionId);
      expect((yield* profiles.remoteCatalog(other, request).pipe(Effect.flip)).reason).toBe(
        "binding_revoked",
      );
      const pending = yield* profiles
        .remoteCatalog(caller, request)
        .pipe(Effect.result, Effect.forkScoped);
      yield* Deferred.await(entered);
      yield* sessions.revoke(caller.sessionId);
      yield* Deferred.succeed(release, undefined);
      expect(yield* Fiber.join(pending)).toMatchObject({
        _tag: "Failure",
        failure: { reason: "session_unavailable" },
      });
    }).pipe(
      Effect.provide(
        testLayer(unavailable, () =>
          Deferred.succeed(entered, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.as({} as OrchestratorMcpCapabilitiesResult),
          ),
        ),
      ),
    );
  }),
);
