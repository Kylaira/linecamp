import { RoomsNavigationRow } from "./RoomsNavigationRow";
import { currentWorkspaceRole } from "@linecamp/client-runtime/state/owner-access";
import { AgentAssignmentsPanel } from "./AgentAssignmentsPanel";

import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import { serverEnvironment } from "../../state/server";
import { AgentProfilesPanel } from "./AgentProfilesPanel";
import { OwnerAccessPanel } from "./OwnerAccessPanel";
import { msg } from "gt-i18n";
import { useMessages } from "../../i18n/messages";
import { Text, View } from "nitro-ui-renderer";
export function AgentsPanel({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  return config?.environment.capabilities.agentProfiles === true ? (
    <OwnerAgents environmentId={environmentId} />
  ) : (
    <Text>
      {m(msg("This server does not support named agents. Update the server to continue."))}
    </Text>
  );
}
function OwnerAgents({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const status = useAtomValue(serverEnvironment.workspaceOwnerStatus({ environmentId, input: {} }));
  return (
    <View layout={{ gap: 16, padding: 16 }}>
      <OwnerAccessPanel environmentId={environmentId} />
      <RoomsNavigationRow environmentId={environmentId} />
      {status._tag === "Success" ? (
        status.value.currentSessionIsOwner ? (
          <AgentProfilesPanel environmentId={environmentId} />
        ) : currentWorkspaceRole(status.value) !== "none" ? (
          <AgentAssignmentsPanel environmentId={environmentId} />
        ) : null
      ) : null}
    </View>
  );
}
