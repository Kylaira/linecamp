import { expect, it } from "@effect/vitest";
import { AgentProfile } from "@linecamp/contracts/agentProfile";
import { EnvironmentId, ProjectId } from "@linecamp/contracts/baseSchemas";
import {
  OrchestratorMcpCapabilitiesInput,
  OrchestratorMcpCapabilitiesResult,
} from "@linecamp/contracts/orchestratorMcp";
import { PeerLinkError } from "@linecamp/contracts/peerLink";
import { ProviderDriverKind, ProviderInstanceId } from "@linecamp/contracts/providerInstance";
import type { RuntimeMode } from "@linecamp/contracts/providerPolicy";
import type { ServerProvider } from "@linecamp/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@linecamp/contracts/settings";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { ProviderInstance } from "@linecamp/provider-core/server/driver";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ProfileReadiness from "./ProfileReadiness.ts";

const localId = EnvironmentId.make("local-real-id");
const isCapabilitiesInput = Schema.is(OrchestratorMcpCapabilitiesInput);
const instanceId = ProviderInstanceId.make("test-provider");
const profile = Schema.decodeSync(AgentProfile)({
  id: "agent",
  name: "Agent",
  purpose: "Research",
  revision: 3,
  environmentId: localId,
  modelSelection: { instanceId, model: "test-model", options: { effort: "high" } },
  runtimeModeCeiling: "approval-required",
  concurrency: 1,
  archivedAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});
const provider: ServerProvider = {
  instanceId,
  driver: ProviderDriverKind.make("test"),
  enabled: true,
  installed: true,
  version: "1",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-01-01T00:00:00.000Z",
  supportedRuntimeModes: ["approval-required"],
  slashCommands: [],
  skills: [],
  models: [
    {
      slug: "test-model",
      aliases: ["test-alias"],
      isCustom: false,
      name: "Test",
      capabilities: {
        optionDescriptors: [
          {
            type: "select",
            id: "effort",
            label: "Effort",
            options: [{ id: "high", label: "High" }],
          },
        ],
      },
    },
  ],
};
const remoteCapabilities = Schema.decodeSync(OrchestratorMcpCapabilitiesResult)({
  parentThreadId: null,
  inheritedProviderInstanceId: null,
  inheritedModel: null,
  runtimeMode: "approval-required",
  interactionMode: "default",
  providers: [
    {
      providerInstanceId: instanceId,
      driverKind: "test",
      displayName: null,
      runtimeModes: ["approval-required"],
      models: [{ id: "test-model", options: [{ id: "effort", values: ["high"] }] }],
      canRunChildTask: true,
      canRunCrossProviderChildTask: true,
      constraints: [],
    },
  ],
  features: {
    appOwnedSubagents: true,
    asyncPolling: true,
    cancellation: true,
    batchThreadCreation: true,
    threadManagement: true,
    incrementalThreadRead: true,
    scheduledTasks: false,
    maxBatchThreads: 1,
  },
});
const stub = <A>(value: Partial<A>): A => value as A;
const projectId = ProjectId.make("project");
const localLayer = (
  options: {
    provider?: ServerProvider;
    blockedMode?: RuntimeMode;
    managedCeiling?: RuntimeMode;
    peer?: PeerLinks.PeerLinks["Service"];
    peerClient?: PeerMcpClient.PeerMcpClient["Service"];
    forbidLocal?: boolean;
  } = {},
) =>
  Layer.fresh(ProfileReadiness.layer).pipe(
    Layer.provide(
      Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
        getEnvironmentId: Effect.succeed(localId),
      }),
    ),
    Layer.provide(
      Layer.succeed(
        ProviderRegistry.ProviderRegistry,
        stub<ProviderRegistry.ProviderRegistry["Service"]>({
          getProviders: options.forbidLocal
            ? Effect.die("remote request fell back locally")
            : Effect.succeed([options.provider ?? provider]),
          runtimeModeLimits: () =>
            Effect.succeed(
              options.blockedMode
                ? [{ mode: options.blockedMode, reason: "project-settings" }]
                : [],
            ),
        }),
      ),
    ),
    Layer.provide(
      Layer.succeed(
        ProviderInstanceRegistry.ProviderInstanceRegistry,
        stub<ProviderInstanceRegistry.ProviderInstanceRegistry["Service"]>({
          getInstance: () =>
            options.forbidLocal
              ? Effect.die("remote request touched local instance")
              : Effect.succeed(stub<ProviderInstance>({ enabled: true })),
        }),
      ),
    ),
    Layer.provide(
      Layer.succeed(
        ProjectService.ProjectService,
        stub<ProjectService.ProjectService["Service"]>({
          getById: () =>
            Effect.gen(function* () {
              expect(yield* SqlClient.SafeIntegers).toBe(false);
              return Option.some({
                id: projectId,
                title: "Project",
                workspaceRoot: "/project",
                defaultModelSelection: null,
                scripts: [],
                createdAt: "2026-01-01T00:00:00.000Z",
                updatedAt: "2026-01-01T00:00:00.000Z",
                deletedAt: null,
              });
            }),
        }),
      ),
    ),
    Layer.provide(
      Layer.succeed(
        ServerSettings.ServerSettingsService,
        stub<ServerSettings.ServerSettingsService["Service"]>({
          managedPolicy: options.managedCeiling
            ? {
                organization: "Test owner",
                lockedSettings: [],
                limits: { maxRuntimeMode: options.managedCeiling },
              }
            : undefined,
          getSettings: Effect.succeed({
            ...DEFAULT_SERVER_SETTINGS,
            providerInstances: {
              [instanceId]: { driver: ProviderDriverKind.make("test"), enabled: true },
            },
          }),
        }),
      ),
    ),
    Layer.provide(
      Layer.succeed(
        PeerLinks.PeerLinks,
        options.peer ??
          stub<PeerLinks.PeerLinks["Service"]>({
            resolve: () => Effect.die("local request used peer"),
          }),
      ),
    ),
    Layer.provide(
      Layer.succeed(
        PeerMcpClient.PeerMcpClient,
        options.peerClient ??
          stub<PeerMcpClient.PeerMcpClient["Service"]>({
            call: () => Effect.die("local request called peer"),
          }),
      ),
    ),
  );

it.effect(
  "separates configuration readiness from project readiness and respects project mode limits",
  () =>
    Effect.gen(function* () {
      const readiness = yield* ProfileReadiness.ProfileReadiness;
      expect(yield* readiness.check(profile)).toMatchObject({
        status: "configuration_ready",
        verifiedTaskReady: false,
        profileRevision: 3,
      });
      expect(
        yield* readiness
          .check(profile, projectId)
          .pipe(Effect.provideService(SqlClient.SafeIntegers, true)),
      ).toMatchObject({ status: "ready", verifiedTaskReady: true });
      expect(
        yield* readiness.check({
          ...profile,
          modelSelection: { ...profile.modelSelection, model: "test-alias" },
        }),
      ).toMatchObject({ status: "configuration_ready", providerAvailable: true });
      const blocked = yield* Effect.gen(function* () {
        return yield* (yield* ProfileReadiness.ProfileReadiness).check(profile, projectId);
      }).pipe(Effect.provide(localLayer({ blockedMode: "approval-required" })));
      expect(blocked).toMatchObject({ status: "blocked", reason: "runtime_mode_blocked" });
    }).pipe(Effect.provide(localLayer())),
);

it.effect("allows lower modes under a profile ceiling without widening project permissions", () =>
  Effect.gen(function* () {
    const readiness = yield* ProfileReadiness.ProfileReadiness;
    expect(
      yield* readiness.check({ ...profile, runtimeModeCeiling: "full-access" }, projectId),
    ).toMatchObject({ status: "ready", verifiedTaskReady: true });
  }).pipe(
    Effect.provide(
      localLayer({
        provider: { ...provider, supportedRuntimeModes: ["approval-required", "full-access"] },
        blockedMode: "full-access",
      }),
    ),
  ),
);

it.effect.each([
  { blockedMode: "approval-required" as const, status: "blocked", ready: false },
  { blockedMode: "full-access" as const, status: "ready", ready: true },
])("intersects administrator and project mode limits: $status", ({ blockedMode, status, ready }) =>
  Effect.gen(function* () {
    const readiness = yield* ProfileReadiness.ProfileReadiness;
    expect(
      yield* readiness.check({ ...profile, runtimeModeCeiling: "full-access" }, projectId),
    ).toMatchObject({
      status,
      reason: ready ? "ready" : "runtime_mode_blocked",
      verifiedTaskReady: ready,
    });
  }).pipe(
    Effect.provide(
      localLayer({
        provider: { ...provider, supportedRuntimeModes: ["approval-required", "full-access"] },
        blockedMode,
        managedCeiling: "auto-accept-edits",
      }),
    ),
  ),
);

it.effect.each([
  { patch: { enabled: false }, reason: "provider_disabled" },
  { patch: { auth: { status: "unauthenticated" as const } }, reason: "authentication_required" },
  {
    patch: { status: "warning" as const, auth: { status: "unknown" as const } },
    reason: "authentication_required",
  },
  { patch: { models: [] }, reason: "model_unknown" },
])("reports unavailable provider configuration: $reason", ({ patch, reason }) =>
  Effect.gen(function* () {
    const readiness = yield* ProfileReadiness.ProfileReadiness;
    expect(yield* readiness.check(profile)).toMatchObject({ reason, verifiedTaskReady: false });
  }).pipe(Effect.provide(localLayer({ provider: { ...provider, ...patch } }))),
);

it.effect("runs a ready agent that has no sign-in to report", () =>
  Effect.gen(function* () {
    const readiness = yield* ProfileReadiness.ProfileReadiness;
    expect(yield* readiness.check(profile, projectId)).toMatchObject({ status: "ready" });
  }).pipe(
    Effect.provide(
      localLayer({ provider: { ...provider, status: "ready", auth: { status: "unknown" } } }),
    ),
  ),
);

it.effect.each(["unknown_link", "expired", "unreachable", "storage"] as const)(
  "does not fall back locally when a remote host is %s",
  (reason) =>
    Effect.gen(function* () {
      const readiness = yield* ProfileReadiness.ProfileReadiness;
      expect(
        yield* readiness.check({ ...profile, environmentId: EnvironmentId.make("remote") }),
      ).toMatchObject({
        reason:
          reason === "unknown_link"
            ? "host_missing"
            : reason === "expired"
              ? "host_expired"
              : reason === "unreachable"
                ? "host_offline"
                : "unknown",
        status: reason === "storage" ? "unknown" : "blocked",
        providerAvailable: reason === "storage" ? null : false,
        verifiedTaskReady: false,
      });
    }).pipe(
      Effect.provide(
        localLayer({
          forbidLocal: true,
          peer: stub<PeerLinks.PeerLinks["Service"]>({
            resolve: () => Effect.fail(new PeerLinkError({ reason, message: "Unavailable" })),
          }),
        }),
      ),
    ),
);

it.effect.each([true, false])(
  "refuses remote verification on a narrower peer link when provider availability is %s",
  (available) =>
    Effect.gen(function* () {
      const readiness = yield* ProfileReadiness.ProfileReadiness;
      expect(
        yield* readiness.check(
          {
            ...profile,
            environmentId: EnvironmentId.make("remote"),
            runtimeModeCeiling: "full-access",
          },
          projectId,
        ),
      ).toMatchObject({
        status: "blocked",
        reason: available ? "host_denied" : "provider_unavailable",
        providerAvailable: available,
        verifiedTaskReady: false,
      });
    }).pipe(
      Effect.provide(
        localLayer({
          forbidLocal: true,
          peer: stub<PeerLinks.PeerLinks["Service"]>({
            resolve: () =>
              Effect.succeed({
                link: { access: "approval-required" },
              } as PeerLinks.ResolvedPeerLink),
          }),
          peerClient: {
            call: (input) => {
              expect(input.tool).toBe("orchestrator_capabilities");
              expect(input.limits.runtimeMode).toBe("full-access");
              return Effect.succeed({
                ...remoteCapabilities,
                providers: remoteCapabilities.providers.map((provider) => ({
                  ...provider,
                  canRunChildTask: available,
                })),
              } as (typeof input.success)["Type"]);
            },
          },
        }),
      ),
    ),
);

it.effect.each(["", "  ", " test "])("remote catalog validates peer search %s", (search) =>
  Effect.gen(function* () {
    const readiness = yield* ProfileReadiness.ProfileReadiness;
    const input = {
      environmentId: EnvironmentId.make("remote"),
      search,
      runtimeModeCeiling: "approval-required" as const,
    };
    expect(yield* readiness.remoteCatalog(input)).toEqual(remoteCapabilities);
    expect(
      (yield* readiness.remoteCatalog({ ...input, environmentId: localId }).pipe(Effect.flip))
        .reason,
    ).toBe("invalid_profile");
  }).pipe(
    Effect.provide(
      localLayer({
        forbidLocal: true,
        peerClient: {
          call: (input) => {
            expect(input.environmentId).toBe("remote");
            expect(input.arguments).toEqual(search.trim() ? { search: "test" } : {});
            expect(isCapabilitiesInput(input.arguments)).toBe(true);
            expect(input.limits.runtimeMode).toBe("approval-required");
            return Effect.succeed(remoteCapabilities as (typeof input.success)["Type"]);
          },
        },
      }),
    ),
  ),
);
