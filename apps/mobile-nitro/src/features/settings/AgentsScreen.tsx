import { useAtomValue } from "@effect/atom-react";
import { msg } from "gt-i18n";
import { View, Text } from "nitro-ui-renderer";
import { useMessages } from "../../i18n/messages.ts";
import { useTheme } from "../../ui/theme.ts";
import { AgentsPanel } from "../workflows/AgentsPanel.tsx";
import { Note, SettingsPage } from "./controls.tsx";
import { settingsTargetsAtom, settingsConfigPendingAtom } from "./EnvironmentPicker.tsx";

export function AgentsScreen() {
  const m = useMessages();
  const theme = useTheme();
  const targets = useAtomValue(settingsTargetsAtom);
  const pending = useAtomValue(settingsConfigPendingAtom);
  return (
    <SettingsPage>
      {targets.length === 0 ? (
        <Note>{pending ? m(msg("Loading…")) : m(msg("Select a connected environment."))}</Note>
      ) : null}
      {targets.map((target) => (
        <View key={target.environmentId} layout={{ gap: 12 }}>
          <Text fontSize={18} color={theme.foreground} numberOfLines={0}>
            {target.label}
          </Text>
          <AgentsPanel environmentId={target.environmentId} />
        </View>
      ))}
    </SettingsPage>
  );
}
