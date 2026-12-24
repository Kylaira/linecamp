import { roomTaskStatusLabel } from "@linecamp/client-runtime/rooms";
import type { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import type { RoomTask } from "@linecamp/contracts/room";
import { useGT, useMessages } from "gt-react-native";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useLiveAgent, useOpenRoomThread } from "./useRooms";

const STATUS_ICONS = {
  queued: { name: "circle.dashed", tint: "accent-icon-muted" },
  working: { name: "circle.dashed", tint: "accent-adaptive-sky-600-400" },
  done: { name: "checkmark.circle", tint: "accent-adaptive-emerald-600-400" },
  failed: { name: "xmark.circle", tint: "accent-danger-foreground" },
  cancelled: { name: "slash.circle", tint: "accent-icon-muted" },
} as const;

/** Work an agent took on from a message, with the way to its thread. */
export function RoomTaskCard({
  environmentId,
  agentName,
  liveProfileId,
  task,
}: {
  readonly environmentId: EnvironmentId;
  readonly agentName: string;
  readonly liveProfileId?: string;
  readonly task: RoomTask;
}) {
  const gt = useGT();
  const m = useMessages();
  const openThread = useOpenRoomThread(environmentId);
  const unfinished = task.status === "queued" || task.status === "working";
  const offline = useLiveAgent(environmentId, liveProfileId)?.status === "offline" && unfinished;
  const icon = offline ? STATUS_ICONS.queued : STATUS_ICONS[task.status];
  const status = offline ? gt`Offline` : roomTaskStatusLabel(task.status, m);
  const { threadId } = task;
  return (
    <Pressable
      accessibilityRole={threadId === null ? undefined : "button"}
      accessibilityLabel={`${task.title}, ${agentName}, ${status}`}
      accessibilityHint={threadId === null ? undefined : gt`Open thread`}
      disabled={threadId === null}
      className="min-h-14 w-full flex-row items-center gap-3 rounded-2xl border border-border bg-card px-3.5 py-2.5 active:opacity-70"
      onPress={() => {
        if (threadId !== null)
          openThread({ threadId, environmentId: task.environmentId, agentName, title: task.title });
      }}
    >
      <SymbolView name={icon.name} size={18} tintColorClassName={icon.tint} type="monochrome" />
      <View className="min-w-0 flex-1 gap-0.5">
        <Text className="text-base font-lc-medium text-foreground" numberOfLines={1}>
          {task.title}
        </Text>
        <Text className="text-xs text-foreground-muted" numberOfLines={1}>
          {agentName} · {status}
        </Text>
      </View>
      {threadId === null ? null : (
        <SymbolView
          name="chevron.right"
          size={14}
          tintColorClassName="accent-chevron"
          type="monochrome"
          weight="semibold"
        />
      )}
    </Pressable>
  );
}
