import { currentWorkspaceRole } from "@linecamp/client-runtime/state/owner-access";
import { AgentAssignmentsPanel } from "./AgentAssignmentsPanel";
import { RoomsPanel } from "./RoomsPanel";
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import { serverEnvironment } from "../../state/server";
import { AgentProfilesPanel } from "./AgentProfilesPanel";
import { OwnerAccessPanel } from "./OwnerAccessPanel";
import { useGT } from "gt-react";
export function AgentsPanel({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  return config?.environment.capabilities.agentProfiles === true ? (
    <OwnerAgents environmentId={environmentId} />
  ) : (
    <p>{gt`This server does not support named agents. Update the server to continue.`}</p>
  );
}
function OwnerAgents({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const status = useAtomValue(serverEnvironment.workspaceOwnerStatus({ environmentId, input: {} }));
  return (
    <div className="space-y-4">
      <OwnerAccessPanel environmentId={environmentId} />
      {config?.environment.capabilities.rooms === true ? (
        <RoomsPanel environmentId={environmentId} />
      ) : null}
      {status._tag === "Success" ? (
        status.value.currentSessionIsOwner ? (
          <AgentProfilesPanel environmentId={environmentId} />
        ) : currentWorkspaceRole(status.value) !== "none" ? (
          <AgentAssignmentsPanel environmentId={environmentId} />
        ) : null
      ) : null}
    </div>
  );
}
