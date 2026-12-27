import { useGT } from "gt-react-native";
import { View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { usePaneRole } from "../../components/ui/Pane";
import { RowPressable } from "../../components/ui/RowPressable";
import { cn } from "../../lib/cn";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { useThreadRowMetrics } from "../threads/thread-list-items";
import { THREAD_LIST_ROW_CONTENT_CLASS_NAME } from "../threads/thread-list-row-appearance";

/** Opens the agent map from above the chats, in the look of the thread list. */
export function AgentMapNavigationRow() {
  const gt = useGT();
  const selectDetail = useSelectWorkspaceDetail();
  const { projectIconSize } = useThreadRowMetrics();
  const sidebarPane = usePaneRole() === "sidebar";
  const mutedTint = sidebarPane ? "accent-drawer-foreground-muted" : "accent-foreground-tertiary";
  return (
    <RowPressable
      accessibilityRole="button"
      accessibilityLabel={gt`Agent map`}
      interactionClassName={sidebarPane ? "bg-thread-hover" : "bg-row-hover"}
      className={cn("w-full self-stretch active:opacity-70", sidebarPane && "rounded-xl")}
      onPress={() => selectDetail({ name: "AgentMap", params: undefined })}
    >
      <View
        className={cn(
          "min-h-[44px] flex-row items-center gap-2",
          sidebarPane ? "px-3 py-2" : THREAD_LIST_ROW_CONTENT_CLASS_NAME,
        )}
      >
        <View style={{ width: projectIconSize }} className="items-center">
          <SymbolView
            name="point.3.connected.trianglepath.dotted"
            size={Math.round(projectIconSize * 0.8)}
            tintColorClassName={mutedTint}
            type="monochrome"
          />
        </View>
        <Text
          className={cn(
            "min-w-0 flex-1 text-base",
            sidebarPane ? "text-drawer-foreground-muted" : "text-foreground-muted",
          )}
          numberOfLines={1}
        >
          {gt`Agent map`}
        </Text>
        <SymbolView
          name="chevron.right"
          size={12}
          tintColorClassName={mutedTint}
          type="monochrome"
        />
      </View>
    </RowPressable>
  );
}
