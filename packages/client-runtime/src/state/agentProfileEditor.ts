import type { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import type { ModelSelection } from "@linecamp/contracts/modelSelection";
import type { RuntimeMode } from "@linecamp/contracts/providerPolicy";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type { createServerEnvironmentAtoms } from "./server.ts";
import { executeAtomQuery, runAtomCommand } from "./runtime.ts";
import { mergeRemoteAgentModels } from "../agentProfiles.ts";

export function reloadAgentProfile<R, E>(
  registry: AtomRegistry.AtomRegistry,
  server: ReturnType<typeof createServerEnvironmentAtoms<R, E>>,
  environmentId: EnvironmentId,
  id: string,
) {
  return executeAtomQuery(registry, server.agentProfilesGet({ environmentId, input: { id } }), {
    refresh: true,
  });
}

export async function loadAgentProfileModels<R, E>(
  registry: AtomRegistry.AtomRegistry,
  server: ReturnType<typeof createServerEnvironmentAtoms<R, E>>,
  environmentId: EnvironmentId,
  input: {
    readonly environmentId: EnvironmentId;
    readonly search: string;
    readonly runtimeModeCeiling: RuntimeMode;
    readonly selected: ModelSelection | null;
  },
) {
  const query = (search: string) =>
    executeAtomQuery(
      registry,
      server.agentProfilesRemoteCatalog({
        environmentId,
        input: {
          environmentId: input.environmentId,
          search,
          runtimeModeCeiling: input.runtimeModeCeiling,
        },
      }),
      { refresh: true },
    );
  const result = await query(input.search);
  if (result._tag !== "Success") return result;
  const selected = input.selected;
  if (
    selected &&
    !result.value.providers.some(
      (provider) =>
        provider.providerInstanceId === selected.instanceId &&
        provider.models.some((model) => model.id === selected.model),
    )
  ) {
    const exact = await query(selected.model);
    if (exact._tag !== "Success") return exact;
    return { ...result, value: mergeRemoteAgentModels(result.value, selected, exact.value) };
  }
  return { ...result, value: mergeRemoteAgentModels(result.value, selected) };
}

export async function connectAgentHost<R, E>(
  registry: AtomRegistry.AtomRegistry,
  peers: ReturnType<typeof import("./peerLinks.ts").createPeerLinkEnvironmentAtoms<R, E>>,
  environmentId: EnvironmentId,
  url: string,
  pairingCode: string,
) {
  return runAtomCommand(
    registry,
    peers.link,
    {
      environmentId,
      input: { url: url.trim(), pairingCode: pairingCode.trim(), access: "approval-required" },
    },
    { reportFailure: false, reportDefect: false },
  );
}
