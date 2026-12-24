import { useGT, T } from "gt-react-native";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AppText as Text } from "../../components/ui/AppText";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { AgentsPanel } from "../workflows/AgentsPanel";
import { SettingsScreen } from "./components/SettingsScreen";
import { useSettingsEnvironmentMenu } from "./components/SettingsEnvironmentFilterHeader";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";

export function SettingsAgentsRouteScreen() {
  const gt = useGT();
  const menu = useSettingsEnvironmentMenu();
  const { selectedTargets, configPending } = useSettingsEnvironmentFilter();
  const insets = useSafeAreaInsets();
  return (
    <SettingsScreen title={gt`Agents and rooms`} menus={[menu]}>
      <ScreenScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {selectedTargets.length === 0 ? (
          <Text className="text-foreground-muted">
            {configPending ? <T>Loading…</T> : <T>Select a connected environment.</T>}
          </Text>
        ) : (
          selectedTargets.map((target) => (
            <View key={target.environmentId} className="gap-3">
              {selectedTargets.length > 1 ? (
                <Text textRole="headline" className="px-2 font-lc-bold">
                  {target.label}
                </Text>
              ) : null}
              <AgentsPanel environmentId={target.environmentId} />
            </View>
          ))
        )}
      </ScreenScrollView>
    </SettingsScreen>
  );
}
