import { useNavigation, type StackNavigationProp } from "nitro-ui-navigation";
import type { DetailRoutes } from "../../routes";
import { selectSplitDetail, useSplitRole } from "../../navigation/splitView";
import { useAtomValue } from "@effect/atom-react";
import { View } from "nitro-ui-renderer";
import type { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import { settingsTargetsAtom } from "../settings/EnvironmentPicker";
import { RoomsPanel } from "./RoomsPanel";

export function RoomsNavigationRow({
  onOpen,
  environmentId,
}: {
  readonly environmentId?: EnvironmentId;
  readonly onOpen?: (environmentId: EnvironmentId, create: boolean) => void;
}) {
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const splitRole = useSplitRole();
  const open =
    onOpen ??
    ((environmentId: EnvironmentId, create: boolean) =>
      selectSplitDetail<DetailRoutes, "Rooms">(navigation, splitRole, "Rooms", {
        environmentId,
        create,
        request: Date.now(),
      }));
  const targets = useAtomValue(settingsTargetsAtom);
  return (
    <View>
      {targets
        .filter(
          (target) =>
            (!environmentId || target.environmentId === environmentId) &&
            target.serverConfig.environment.capabilities.rooms === true,
        )
        .map((target) => (
          <RoomsPanel
            key={target.environmentId}
            environmentId={target.environmentId}
            scopeLabel={targets.length > 1 ? target.label : undefined}
            navigationOnly
            onOpen={(create) => open(target.environmentId, create)}
          />
        ))}
    </View>
  );
}
