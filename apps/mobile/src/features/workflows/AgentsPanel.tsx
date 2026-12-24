import { useAtomValue } from "@effect/atom-react";
import { currentWorkspaceRole } from "@linecamp/client-runtime/state/owner-access";
import type { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import { useNavigation } from "@react-navigation/native";
import { msg, useMessages } from "gt-react-native";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { ListRow } from "../../components/ui/ListRow";
import { ListSection } from "../../components/ui/ListSection";
import { serverEnvironment } from "../../state/server";
import { AgentAssignmentsPanel } from "./AgentAssignmentsPanel";
import { AgentProfilesPanel } from "./AgentProfilesPanel";
import { OwnerAccessPanel } from "./OwnerAccessPanel";
import { ROOM_ICON, useRooms } from "./useRooms";

export function AgentsPanel({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  if (config?.environment.capabilities.agentProfiles !== true)
    return (
      <Text className="px-2 text-foreground-muted">
        {m(msg("This server does not support named agents. Update the server to continue."))}
      </Text>
    );
  return (
    <View className="gap-6">
      {config.environment.capabilities.rooms === true ? (
        <RoomsRow environmentId={environmentId} />
      ) : null}
      <OwnerAgents environmentId={environmentId} />
      <OwnerAccessPanel environmentId={environmentId} />
    </View>
  );
}

function RoomsRow({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const navigation = useNavigation();
  const { controller } = useRooms(environmentId);
  return (
    <ListSection>
      <ListRow
        icon={ROOM_ICON}
        label={m(msg("Rooms"))}
        onPress={() => {
          controller.open(null);
          navigation.navigate("Rooms", { environmentId, request: Date.now() });
        }}
      />
    </ListSection>
  );
}

function OwnerAgents({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const status = useAtomValue(serverEnvironment.workspaceOwnerStatus({ environmentId, input: {} }));
  if (status._tag !== "Success") return null;
  if (status.value.currentSessionIsOwner)
    return <AgentProfilesPanel environmentId={environmentId} />;
  return currentWorkspaceRole(status.value) === "none" ? null : (
    <AgentAssignmentsPanel environmentId={environmentId} />
  );
}
