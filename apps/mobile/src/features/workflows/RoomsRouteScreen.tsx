import { type StaticScreenProps } from "@react-navigation/native";
import type { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import { useState } from "react";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { AppBar } from "../../components/ui/AppBar";
import type { AppBarMenu } from "../../components/ui/AppBar.types";
import { EmptyState } from "../../components/ui/EmptyState";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { useSettingsEnvironmentFilter } from "../settings/settings-environment-filter";
import { RoomsPanel } from "./RoomsPanel";

export function RoomsRouteScreen({
  route,
}: StaticScreenProps<
  { environmentId?: EnvironmentId; create?: boolean; request?: number; roomId?: string } | undefined
>) {
  const gt = useGT();
  const { availableTargets, configPending } = useSettingsEnvironmentFilter();
  const [chosen, setChosen] = useState<EnvironmentId | undefined>(undefined);
  const targets = availableTargets.filter(
    (target) => target.serverConfig.environment.capabilities.rooms === true,
  );
  const targetId = chosen ?? route.params?.environmentId;
  const target = targetId ? targets.find((entry) => entry.environmentId === targetId) : targets[0];
  const environmentMenu: AppBarMenu | null =
    target && targets.length > 1
      ? {
          title: gt`Choose environment`,
          icon: "desktopcomputer",
          items: targets.map((entry) => ({
            id: entry.environmentId,
            title: entry.label,
            selected: entry.environmentId === target.environmentId,
            onPress: () => setChosen(entry.environmentId),
          })),
        }
      : null;
  return (
    <View className="flex-1 bg-screen">
      {target ? (
        <RoomsPanel
          key={`${target.environmentId}:${route.params?.request ?? 0}:${route.params?.create ?? false}`}
          environmentId={target.environmentId}
          createInitially={route.params?.create ?? false}
          openRoomId={route.params?.roomId}
          environmentMenu={environmentMenu}
        />
      ) : (
        <>
          <AppBar title={gt`Rooms`} />
          <ScreenContent surface="screen">
            <View className="flex-1 items-center justify-center">
              <EmptyState
                variant="plain"
                title={gt`Rooms`}
                detail={configPending ? gt`Loading…` : gt`Select a connected environment.`}
              />
            </View>
          </ScreenContent>
        </>
      )}
    </View>
  );
}
