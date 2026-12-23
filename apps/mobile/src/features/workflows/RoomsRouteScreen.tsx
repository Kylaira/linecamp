import { type StaticScreenProps } from "@react-navigation/native";
import type { EnvironmentId } from "@linecamp/contracts";
import { useState, type ReactNode } from "react";
import { T, useGT } from "gt-react-native";
import { Pressable, View } from "react-native";
import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { useSettingsEnvironmentFilter } from "../settings/settings-environment-filter";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { RoomConversation } from "./RoomConversation";
import { RoomsPanel } from "./RoomsPanel";

function RoomsHeader() {
  const gt = useGT();
  return <AppBar title={gt`Rooms`} />;
}

function RoomsPage({ children }: { readonly children: ReactNode }) {
  return (
    <>
      <RoomsHeader />
      <ScreenScrollView
        automaticallyAdjustKeyboardInsets
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="p-4"
        keyboardShouldPersistTaps="handled"
      >
        {children}
      </ScreenScrollView>
    </>
  );
}

const ROOMS_SCREEN = { Header: RoomsHeader, Page: RoomsPage, Conversation: RoomConversation };

export function RoomsRouteScreen({
  route,
}: StaticScreenProps<
  { environmentId?: EnvironmentId; create?: boolean; request?: number } | undefined
>) {
  const gt = useGT();
  const { availableTargets, configPending } = useSettingsEnvironmentFilter();
  const [chosen, setChosen] = useState<EnvironmentId | undefined>(undefined);
  const targets = availableTargets.filter(
    (target) => target.serverConfig.environment.capabilities.rooms === true,
  );
  const targetId = route.params?.environmentId ?? chosen;
  const target = targetId ? targets.find((entry) => entry.environmentId === targetId) : targets[0];
  return (
    <View className="flex-1 bg-screen">
      {!target ? <AppBar title={gt`Rooms`} /> : null}
      <ScreenContent>
        {target ? (
          <View className="flex-1">
            {targets.length > 1 && !route.params?.environmentId ? (
              <View className="flex-row flex-wrap">
                {targets.map((entry) => (
                  <Pressable
                    key={entry.environmentId}
                    className="min-h-11 justify-center px-3"
                    onPress={() => setChosen(entry.environmentId)}
                  >
                    <Text>{entry.label}</Text>
                  </Pressable>
                ))}
              </View>
            ) : null}
            <RoomsPanel
              key={`${target.environmentId}:${route.params?.request ?? 0}:${route.params?.create ?? false}`}
              environmentId={target.environmentId}
              createInitially={route.params?.create ?? false}
              screen={ROOMS_SCREEN}
            />
          </View>
        ) : (
          <Text>{configPending ? <T>Loading…</T> : <T>Select a connected environment.</T>}</Text>
        )}
      </ScreenContent>
    </View>
  );
}
