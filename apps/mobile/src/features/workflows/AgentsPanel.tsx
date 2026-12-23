import { currentWorkspaceRole } from "@linecamp/client-runtime/state/owner-access";
import { AgentAssignmentsPanel } from "./AgentAssignmentsPanel";
import { RoomsNavigationRow } from "./RoomsNavigationRow";
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@linecamp/contracts";
import { serverEnvironment } from "../../state/server";
import { AgentProfilesPanel } from "./AgentProfilesPanel";
import { OwnerAccessPanel } from "./OwnerAccessPanel";
import { msg, useMessages } from "gt-react-native";
import { View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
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
    <View className="gap-4 p-4">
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
