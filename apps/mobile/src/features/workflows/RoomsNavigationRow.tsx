import type { EnvironmentId } from "@linecamp/contracts";
import { View } from "react-native";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { useSettingsEnvironmentFilter } from "../settings/settings-environment-filter";
import { RoomsPanel } from "./RoomsPanel";

export function RoomsNavigationRow({
  environmentId,
}: { readonly environmentId?: EnvironmentId } = {}) {
  const selectDetail = useSelectWorkspaceDetail();
  const { availableTargets } = useSettingsEnvironmentFilter();
  return (
    <View>
      {availableTargets
        .filter(
          (target) =>
            (!environmentId || target.environmentId === environmentId) &&
            target.serverConfig.environment.capabilities.rooms === true,
        )
        .map((target) => (
          <RoomsPanel
            key={target.environmentId}
            environmentId={target.environmentId}
            scopeLabel={availableTargets.length > 1 ? target.label : undefined}
            onOpen={(create) =>
              selectDetail({
                name: "Rooms",
                params: { environmentId: target.environmentId, create, request: Date.now() },
              })
            }
          />
        ))}
    </View>
  );
}
