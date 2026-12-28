import { useAtomValue } from "@effect/atom-react";
import { buildAgentMap } from "@linecamp/client-runtime/state/agent-map";
import { useIsFocused } from "@react-navigation/native";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { part, plural, useGT } from "gt-react-native";
import { useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { ListSection } from "../../components/ui/ListSection";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { cn } from "../../lib/cn";
import { useAgentMapThreadShells } from "../../state/entities";
import { useLandscapeWhileFocused } from "../../native/pageLandscape";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { UsageLimitsSection } from "../usage/UsageLimitsPooled";
import { useRefreshLimits } from "../usage/UsageLimitsSection";
import { AgentMapCanvas } from "./AgentMapCanvas";

export function AgentMapRouteScreen() {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  useLandscapeWhileFocused();
  const screen = useWindowDimensions();
  // On its side a phone has little height, so the switch shares the counts' line.
  const sideways = screen.width > screen.height;
  const isFocused = useIsFocused();
  const threads = useAgentMapThreadShells();
  const showIdle = useAtomValue(
    mobilePreferencesAtom,
    (preferences) =>
      AsyncResult.isSuccess(preferences) && preferences.value.agentMapShowIdle === true,
  );
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const limits = useRefreshLimits(null, isFocused);
  const map = buildAgentMap(threads, { showIdle });
  const { attention, review, working } = map.counts;
  const hidden = map.hiddenIdleCount;
  const hiddenLabel =
    !showIdle && hidden > 0
      ? gt`${plural({ count: hidden }, { one: part`${{ count: hidden }} idle thread hidden`, other: part`${{ count: hidden }} idle threads hidden` })}`
      : undefined;
  const setShowIdle = (value: boolean) => void savePreferences({ agentMapShowIdle: value });
  const counts = [
    {
      key: "attention",
      count: attention,
      className: "text-adaptive-indigo-600-300",
      label: gt`${plural({ count: attention }, { one: part`${{ count: attention }} waiting for you`, other: part`${{ count: attention }} waiting for you` })}`,
    },
    {
      key: "review",
      count: review,
      className: "text-adaptive-emerald-700-300",
      label: gt`${plural({ count: review }, { one: part`${{ count: review }} to review`, other: part`${{ count: review }} to review` })}`,
    },
    {
      key: "working",
      count: working,
      className: "text-adaptive-sky-600-400",
      label: gt`${plural({ count: working }, { one: part`${{ count: working }} working`, other: part`${{ count: working }} working` })}`,
    },
  ];
  return (
    <View className="flex-1 bg-screen">
      <AppBar
        title={gt`Agent map`}
        guardBack={false}
        refresh={{ accessibilityLabel: gt`Refresh`, onPress: () => void limits.refresh() }}
      />
      <ScreenContent surface="screen">
        <ScreenScrollView
          className="flex-1"
          contentInsetAdjustmentBehavior="automatic"
          contentContainerClassName="grow gap-5 px-5 pt-4"
          contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
          refreshControl={
            <RefreshControl
              refreshing={limits.refreshing}
              onRefresh={() => void limits.refresh()}
            />
          }
        >
          <View className="flex-row items-center gap-4 px-1">
            <View className="flex-1 flex-row flex-wrap gap-x-4 gap-y-1">
              {counts.map((entry) => (
                <Text
                  key={entry.key}
                  textRole="footnote"
                  className={cn(
                    "font-lc-bold",
                    entry.count > 0 ? entry.className : "text-foreground-tertiary",
                  )}
                >
                  {entry.label}
                </Text>
              ))}
            </View>
            {sideways ? (
              <View className="flex-row items-center gap-2">
                <Text textRole="footnote" className="text-foreground-muted">
                  {gt`Show idle`}
                </Text>
                <ThemedSwitch
                  accessibilityLabel={gt`Show idle`}
                  accessibilityHint={hiddenLabel}
                  value={showIdle}
                  onValueChange={setShowIdle}
                />
              </View>
            ) : null}
          </View>
          {sideways ? null : (
            <ListSection>
              <ListToggleRow
                label={gt`Show idle`}
                {...(hiddenLabel ? { description: hiddenLabel } : {})}
                value={showIdle}
                onValueChange={setShowIdle}
              />
            </ListSection>
          )}
          {map.roots.length === 0 ? (
            <Text textRole="body" className="px-6 py-10 text-center text-foreground-muted">
              {gt`No agents are working right now.`}
            </Text>
          ) : (
            <AgentMapCanvas roots={map.roots} />
          )}
          <View className="gap-2">
            <Text textRole="footnote" className="px-2 font-lc-medium text-foreground-muted">
              {gt`Usage limits`}
            </Text>
            <UsageLimitsSection
              now={limits.now}
              failedLabels={limits.failedLabels}
              selectedEnvironmentIds={null}
            />
          </View>
        </ScreenScrollView>
      </ScreenContent>
    </View>
  );
}
