import {
  type AgentProfile,
  AgentProfileCreate,
  type AgentProfileReadiness,
} from "@linecamp/contracts/agentProfile";
import type { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import type { ModelSelection } from "@linecamp/contracts/modelSelection";
import type { OrchestratorMcpCapabilitiesResult } from "@linecamp/contracts/orchestratorMcp";
import type { RuntimeMode } from "@linecamp/contracts/providerPolicy";
import type { ServerConfig } from "@linecamp/contracts/server";
import * as Schema from "effect/Schema";
import { msg } from "gt-i18n";

export interface AgentProfileDraft {
  readonly name: string;
  readonly purpose: string;
  readonly environmentId: EnvironmentId;
  readonly model: ModelSelection | null;
  readonly runtimeModeCeiling: RuntimeMode;
  readonly concurrency: string;
}

export function agentProfileDraft(
  environmentId: EnvironmentId,
  profile?: AgentProfile,
): AgentProfileDraft {
  return profile
    ? {
        name: profile.name,
        purpose: profile.purpose,
        environmentId: profile.environmentId,
        model: profile.modelSelection,
        runtimeModeCeiling: profile.runtimeModeCeiling,
        concurrency: String(profile.concurrency),
      }
    : {
        name: "",
        purpose: "Help with questions and tasks in this room. Ask before making changes.",
        environmentId,
        model: null,
        runtimeModeCeiling: "approval-required",
        concurrency: "1",
      };
}

const decodeProfile = Schema.decodeUnknownSync(AgentProfileCreate);
export function parseAgentProfileDraft(id: string, draft: AgentProfileDraft): AgentProfileCreate {
  if (!/^\d+$/.test(draft.concurrency.trim())) throw new Error("Invalid concurrency");
  return decodeProfile({
    id,
    name: draft.name.trim(),
    purpose: draft.purpose,
    environmentId: draft.environmentId,
    modelSelection: draft.model,
    runtimeModeCeiling: draft.runtimeModeCeiling,
    concurrency: Number(draft.concurrency),
  });
}

export interface AgentModelChoice {
  readonly key: string;
  readonly label: string;
  readonly selection: ModelSelection;
  readonly options: ReadonlyArray<{
    readonly id: string;
    readonly label: string;
    readonly values: ReadonlyArray<{ readonly value: string | boolean; readonly label: string }>;
  }>;
}
export const agentModelKey = (selection: ModelSelection) =>
  JSON.stringify([selection.instanceId, selection.model]);

export function localAgentModels(
  config: ServerConfig | null | undefined,
): ReadonlyArray<AgentModelChoice> {
  return (config?.providers ?? []).flatMap((provider) =>
    provider.models.map((model) => {
      const selection: ModelSelection = { instanceId: provider.instanceId, model: model.slug };
      return {
        key: agentModelKey(selection),
        label: `${provider.displayName ?? provider.driver} · ${model.name ?? model.slug}`,
        selection,
        options: (model.capabilities?.optionDescriptors ?? []).map((option) => ({
          id: option.id,
          label: option.label,
          values:
            option.type === "boolean"
              ? [
                  { value: false, label: "false" },
                  { value: true, label: "true" },
                ]
              : option.options.map((value) => ({ value: value.id, label: value.label })),
        })),
      };
    }),
  );
}

export function remoteAgentModels(
  catalog: Pick<OrchestratorMcpCapabilitiesResult, "providers">,
): ReadonlyArray<AgentModelChoice> {
  return catalog.providers.flatMap((provider) =>
    provider.models.map((model) => {
      const selection: ModelSelection = {
        instanceId: provider.providerInstanceId,
        model: model.id,
      };
      return {
        key: agentModelKey(selection),
        label: `${provider.displayName ?? provider.driverKind} · ${model.label ?? model.id}`,
        selection,
        options: (model.options ?? []).map((option) => ({
          id: option.id,
          label: option.id,
          values: option.values.map((value) => ({ value, label: String(value) })),
        })),
      };
    }),
  );
}

export function selectAgentModelOption(
  selection: ModelSelection,
  id: string,
  value: string | boolean | undefined,
): ModelSelection {
  const options = (selection.options ?? []).filter((option) => option.id !== id);
  return { ...selection, options: value === undefined ? options : [...options, { id, value }] };
}

export const agentReadinessMessages = {
  configuration_ready: msg("Configuration ready; choose a project before running a task."),
  ready: msg("Ready for a verified task in this project."),
  archived: msg("Restore this agent before assigning work."),
  host_missing: msg("The selected host is no longer linked."),
  host_offline: msg("The selected host is offline or unreachable."),
  host_expired: msg("The selected host connection has expired."),
  host_denied: msg("The selected host refused access."),
  provider_missing: msg("The selected provider is not installed on this host."),
  provider_disabled: msg("The selected provider is disabled."),
  provider_unavailable: msg("The selected provider is unavailable."),
  authentication_required: msg("Sign in to the selected provider on its host."),
  model_unavailable: msg("The selected model is unavailable."),
  model_unknown: msg("The host could not confirm this model."),
  options_unsupported: msg("The selected model options are no longer supported."),
  runtime_mode_blocked: msg("No permitted agent mode is available."),
  project_missing: msg("The selected project no longer exists."),
  project_unknown: msg("The host could not check this project."),
  remote_verification_unsupported: msg(
    "Remote provider found; verified tasks on remote hosts are not supported yet.",
  ),
  unknown: msg("Readiness could not be confirmed. Refresh to retry."),
} satisfies Record<AgentProfileReadiness["reason"], string>;

export interface AgentProfileEditorState {
  readonly generation: number;
  readonly accepted: AgentProfile | undefined;
  readonly draft: AgentProfileDraft;
}

export function agentProfileEditorState(
  environmentId: EnvironmentId,
  accepted?: AgentProfile,
  generation = 0,
): AgentProfileEditorState {
  return { generation, accepted, draft: agentProfileDraft(environmentId, accepted) };
}

export function mergeRemoteAgentModels(
  catalog: Pick<OrchestratorMcpCapabilitiesResult, "providers">,
  selected: ModelSelection | null,
  selectedCatalog?: Pick<OrchestratorMcpCapabilitiesResult, "providers">,
) {
  const choices = remoteAgentModels(catalog);
  const selectedChoice =
    selected && selectedCatalog
      ? remoteAgentModels(selectedCatalog).find((choice) => choice.key === agentModelKey(selected))
      : undefined;
  return {
    choices:
      selectedChoice && !choices.some((choice) => choice.key === selectedChoice.key)
        ? [...choices, selectedChoice]
        : choices,
    omittedModels: catalog.providers.reduce(
      (total, provider) => total + (provider.omittedModels ?? 0),
      0,
    ),
  };
}
