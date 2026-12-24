import { msg } from "gt-i18n";
import { useState } from "react";
import { useRoute } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";
import type { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import type { DetailRoutes } from "../../routes";
import { useMessages } from "../../i18n/messages";
import { NavigationBar } from "../../ui/NavigationBar";
import { Pressable } from "../../ui/Pressable";
import { useTheme } from "../../ui/theme";
import { useSettingsScopeFilter } from "../settings/EnvironmentPicker";
import { RoomsPanel } from "./RoomsPanel";

export function RoomsScreen() {
  const m = useMessages();
  const theme = useTheme();
  const params = useRoute().params as DetailRoutes["Rooms"];
  const [chosen, setChosen] = useState<EnvironmentId | undefined>(undefined);
  const { availableTargets, scopeConfigPending } = useSettingsScopeFilter();
  const targets = availableTargets.filter(
    (target) => target.serverConfig.environment.capabilities.rooms === true,
  );
  const targetId = params?.environmentId ?? chosen;
  const target = targetId ? targets.find((entry) => entry.environmentId === targetId) : targets[0];
  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      {!target ? <NavigationBar title={{ text: m(msg("Rooms")) }} /> : null}
      {target ? (
        <View layout={{ flex: 1 }}>
          {targets.length > 1 && !params?.environmentId ? (
            <View layout={{ flexDirection: "row", flexWrap: "wrap" }}>
              {targets.map((entry) => (
                <Pressable
                  key={entry.environmentId}
                  layout={{ minHeight: 44, padding: 12 }}
                  onPress={() => setChosen(entry.environmentId)}
                >
                  <Text>{entry.label}</Text>
                </Pressable>
              ))}
            </View>
          ) : null}
          <RoomsPanel
            key={`${target.environmentId}:${params?.request ?? 0}:${params?.create ?? false}`}
            environmentId={target.environmentId}
            createInitially={params?.create ?? false}
          />
        </View>
      ) : (
        <Text>
          {scopeConfigPending ? m(msg("Loading…")) : m(msg("Select a connected environment."))}
        </Text>
      )}
    </View>
  );
}
