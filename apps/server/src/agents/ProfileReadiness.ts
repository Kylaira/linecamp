import {
  type AgentProfile,
  AgentProfileError,
  type AgentProfileReadiness,
  type AgentProfileRemoteCatalogInput,
  type AgentProfileRemoteProjects,
  type AgentProfileRemoteProjectsInput,
} from "@linecamp/contracts/agentProfile";
import type { ProjectId } from "@linecamp/contracts/baseSchemas";
import { managedRuntimeModeDenial } from "@linecamp/contracts/managedPolicy";
import { OrchestratorMcpCapabilitiesResult } from "@linecamp/contracts/orchestratorMcp";
import { isRuntimeModeAbove, RuntimeMode } from "@linecamp/contracts/providerPolicy";
import type { ServerProvider } from "@linecamp/contracts/server";
import { resolveProjectProviderInstanceEnabled } from "@linecamp/contracts/settings";
import { ProjectToolkit } from "../mcp/toolkits/project/tools.ts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ServerSettings from "../serverSettings.ts";

type Observation = Pick<
  AgentProfileReadiness,
  "status" | "reason" | "providerAvailable" | "verifiedTaskReady"
>;
export class ProfileReadiness extends Context.Service<
  ProfileReadiness,
  {
    readonly remoteProjects: (
      input: AgentProfileRemoteProjectsInput,
    ) => Effect.Effect<AgentProfileRemoteProjects, AgentProfileError>;
    readonly remoteCatalog: (
      input: AgentProfileRemoteCatalogInput,
    ) => Effect.Effect<OrchestratorMcpCapabilitiesResult, AgentProfileError>;
    readonly check: (
      profile: AgentProfile,
      projectId?: ProjectId,
    ) => Effect.Effect<AgentProfileReadiness>;
  }
>()("linecamp/agents/ProfileReadiness") {}
const blocked = (
  reason: Observation["reason"],
  providerAvailable: boolean | null = false,
): Observation => ({ status: "blocked", reason, providerAvailable, verifiedTaskReady: false });
const unknown = (reason: Observation["reason"]): Observation => ({
  status: "unknown",
  reason,
  providerAvailable: null,
  verifiedTaskReady: false,
});

/** Agents with no sign-in to report, such as local ACP agents, are ready with auth "unknown". */
const signInUnproven = (provider: ServerProvider) =>
  provider.auth.status === "unknown" && provider.status !== "ready";

const make = Effect.gen(function* () {
  const identity = yield* ServerEnvironment.ServerEnvironmentIdentity;
  const registry = yield* ProviderRegistry.ProviderRegistry;
  const instances = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const links = yield* PeerLinks.PeerLinks;
  const peers = yield* PeerMcpClient.PeerMcpClient;
  const projects = yield* ProjectService.ProjectService;
  const settings = yield* ServerSettings.ServerSettingsService;

  const remote = Effect.fn("ProfileReadiness.remote")(function* (
    profile: AgentProfile,
    projectId?: ProjectId,
  ): Effect.fn.Return<Observation> {
    const resolved = yield* links.resolve(profile.environmentId).pipe(Effect.result);
    if (resolved._tag === "Failure") {
      const reason = resolved.failure.reason;
      if (reason === "storage") return unknown("unknown");
      return blocked(
        reason === "unknown_link"
          ? "host_missing"
          : reason === "expired"
            ? "host_expired"
            : reason === "unreachable"
              ? "host_offline"
              : "host_denied",
      );
    }
    const response = yield* peers
      .call({
        environmentId: profile.environmentId,
        tool: "orchestrator_capabilities",
        arguments: { search: profile.modelSelection.model },
        limits: { runtimeMode: profile.runtimeModeCeiling, interactionMode: "default" },
        success: OrchestratorMcpCapabilitiesResult,
      })
      .pipe(Effect.result);
    if (response._tag === "Failure")
      return response.failure.code === "capability_denied"
        ? blocked("host_denied")
        : unknown("host_offline");
    const provider = response.success.providers.find(
      (entry) => entry.providerInstanceId === profile.modelSelection.instanceId,
    );
    if (!provider) return blocked("provider_unavailable");
    if (!provider.canRunChildTask) return blocked("provider_unavailable");
    const model = provider.models.find((entry) => entry.id === profile.modelSelection.model);
    if (!model) return unknown("model_unknown");
    if (
      !(provider.runtimeModes ?? RuntimeMode.literals).some(
        (mode) =>
          !isRuntimeModeAbove(mode, profile.runtimeModeCeiling) &&
          managedRuntimeModeDenial(settings.managedPolicy, mode) === undefined &&
          !isRuntimeModeAbove(mode, response.success.runtimeMode),
      )
    )
      return blocked("runtime_mode_blocked", true);
    if (
      (profile.modelSelection.options ?? []).some(
        (selection) =>
          !model.options?.some(
            (option) => option.id === selection.id && option.values.includes(selection.value),
          ),
      )
    )
      return blocked("options_unsupported", true);
    if (projectId !== undefined) {
      if (resolved.success.link.access !== "full-access") return blocked("host_denied", true);
      const project = yield* peers
        .call({
          environmentId: profile.environmentId,
          tool: "lc_project_read",
          arguments: { projectId },
          limits: { runtimeMode: "full-access", interactionMode: "default" },
          success: ProjectToolkit.tools.lc_project_read.successSchema,
        })
        .pipe(Effect.result);
      if (project._tag === "Failure") return blocked("project_unknown", true);
    }
    return {
      status: projectId === undefined ? "configuration_ready" : "ready",
      reason: projectId === undefined ? "configuration_ready" : "ready",
      providerAvailable: true,
      verifiedTaskReady: projectId !== undefined,
    };
  });
  const local = Effect.fn("ProfileReadiness.local")(function* (
    profile: AgentProfile,
    projectId?: ProjectId,
  ): Effect.fn.Return<Observation> {
    const instance = yield* instances.getInstance(profile.modelSelection.instanceId);
    let blockedModes: ReadonlyArray<RuntimeMode> = [];
    let provider = (yield* registry.getProviders).find(
      (entry) => entry.instanceId === profile.modelSelection.instanceId,
    );
    if (!provider) return blocked("provider_missing");
    if (!instance) return blocked("provider_unavailable");
    if (!instance.enabled || !provider.enabled) return blocked("provider_disabled");
    if (
      !provider.installed ||
      provider.availability === "unavailable" ||
      provider.status === "error" ||
      provider.status === "disabled"
    )
      return blocked("provider_unavailable");
    if (provider.auth.status === "unauthenticated") return blocked("authentication_required");
    if (signInUnproven(provider)) return unknown("authentication_required");
    if (projectId !== undefined) {
      const project = yield* projects
        .getById(projectId)
        .pipe(Effect.provideService(SqlClient.SafeIntegers, false), Effect.result);
      if (project._tag === "Failure") return unknown("project_unknown");
      if (Option.isNone(project.success)) return blocked("project_missing", true);
      const currentSettings = yield* settings.getSettings.pipe(Effect.result);
      if (currentSettings._tag === "Failure") return unknown("project_unknown");
      if (
        !resolveProjectProviderInstanceEnabled(
          currentSettings.success,
          projectId,
          profile.modelSelection.instanceId,
        )
      )
        return blocked("provider_disabled");
      const cwd = project.success.value.workspaceRoot;
      const limits = yield* registry.runtimeModeLimits({
        instanceId: profile.modelSelection.instanceId,
        scanCwd: cwd,
      });
      blockedModes = limits.map((limit) => limit.mode);
      if (instance.snapshotForCwd) {
        const snapshot = yield* instance.snapshotForCwd(cwd).pipe(Effect.result);
        if (snapshot._tag === "Failure" || snapshot.success.workspaceModelsPending)
          return unknown("model_unknown");
        provider = {
          ...snapshot.success,
          models: snapshot.success.workspaceModels ?? snapshot.success.models,
        };
      }
    }
    // A workspace probe can change auth or availability after the machine snapshot was read.
    if (!provider.enabled) return blocked("provider_disabled");
    if (
      !provider.installed ||
      provider.availability === "unavailable" ||
      provider.status === "error" ||
      provider.status === "disabled"
    )
      return blocked("provider_unavailable");
    if (provider.auth.status === "unauthenticated") return blocked("authentication_required");
    if (signInUnproven(provider)) return unknown("authentication_required");
    if (
      !(provider.supportedRuntimeModes ?? RuntimeMode.literals).some(
        (mode) =>
          !isRuntimeModeAbove(mode, profile.runtimeModeCeiling) &&
          managedRuntimeModeDenial(settings.managedPolicy, mode) === undefined &&
          !blockedModes.includes(mode),
      )
    )
      return blocked("runtime_mode_blocked", true);
    const model = provider.models.find(
      (entry) =>
        entry.slug === profile.modelSelection.model ||
        entry.aliases?.includes(profile.modelSelection.model),
    );
    if (!model)
      return provider.models.length === 0
        ? unknown("model_unknown")
        : blocked("model_unavailable", true);
    if (
      (profile.modelSelection.options ?? []).some((selection) => {
        const option = model.capabilities?.optionDescriptors?.find(
          (entry) => entry.id === selection.id,
        );
        return (
          !option ||
          (option.type === "boolean"
            ? typeof selection.value !== "boolean"
            : !option.options.some((choice) => choice.id === selection.value))
        );
      })
    )
      return blocked("options_unsupported", true);
    return {
      status: projectId === undefined ? "configuration_ready" : "ready",
      reason: projectId === undefined ? "configuration_ready" : "ready",
      providerAvailable: true,
      verifiedTaskReady: projectId !== undefined,
    };
  });
  return ProfileReadiness.of({
    remoteProjects: Effect.fn("ProfileReadiness.remoteProjects")(function* (input) {
      const response = yield* peers
        .call({
          environmentId: input.environmentId,
          tool: "lc_project_list",
          arguments: { cursor: input.cursor ?? 0, limit: 100 },
          limits: { runtimeMode: "approval-required", interactionMode: "default" },
          success: ProjectToolkit.tools.lc_project_list.successSchema,
        })
        .pipe(
          Effect.mapError(
            (cause) => new AgentProfileError({ reason: "catalog_unavailable", cause }),
          ),
        );
      return {
        projects: response.projects.map(({ id, title, workspaceRoot }) => ({
          id,
          title,
          workspaceRoot,
        })),
        nextCursor: response.nextCursor,
      };
    }),
    remoteCatalog: Effect.fn("ProfileReadiness.remoteCatalog")(function* (input) {
      const environmentId = yield* identity.getEnvironmentId;
      if (input.environmentId === environmentId)
        return yield* new AgentProfileError({ reason: "invalid_profile" });
      const search = input.search.trim();
      return yield* peers
        .call({
          environmentId: input.environmentId,
          tool: "orchestrator_capabilities",
          arguments: search.length === 0 ? {} : { search },
          limits: { runtimeMode: input.runtimeModeCeiling, interactionMode: "default" },
          success: OrchestratorMcpCapabilitiesResult,
        })
        .pipe(
          Effect.mapError(
            (cause) => new AgentProfileError({ reason: "catalog_unavailable", cause }),
          ),
        );
    }),
    check: Effect.fn("ProfileReadiness.check")(function* (profile, projectId) {
      const environmentId = yield* identity.getEnvironmentId;
      const observation =
        profile.archivedAt !== null
          ? blocked("archived", null)
          : profile.environmentId === environmentId
            ? yield* local(profile, projectId)
            : yield* remote(profile, projectId);
      return {
        ...observation,
        profileId: profile.id,
        profileRevision: profile.revision,
        checkedAt: DateTime.formatIso(yield* DateTime.now),
      };
    }),
  });
});
export const layer = Layer.effect(ProfileReadiness, make);
