import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import { useFocusEffect } from "@react-navigation/native";
import { msg, useMessages } from "gt-react-native";
import { useCallback } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { usePaneRole } from "../../components/ui/Pane";
import { RowPressable } from "../../components/ui/RowPressable";
import { subscribeAppActive } from "../../lib/appState";
import { cn } from "../../lib/cn";
import { useEnvironments } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { useThreadRowMetrics } from "../threads/thread-list-items";
import {
  THREAD_LIST_ROW_CONTENT_CLASS_NAME,
  THREAD_LIST_ROW_DIVIDERS,
} from "../threads/thread-list-row-appearance";
import { ROOM_ICON, useRooms } from "./useRooms";

const SHOWN_ROOMS = 5;

/** The rooms above the chats, in the look of the thread list. */
export function RoomsNavigationRow(props: {
  /** The list's environment filter; null shows the rooms of every environment. */
  readonly selectedEnvironmentId: EnvironmentId | null;
}) {
  const { environments } = useEnvironments();
  return environments
    .filter(
      (environment) =>
        environment.serverConfig?.environment.capabilities.rooms === true &&
        (props.selectedEnvironmentId === null ||
          environment.environmentId === props.selectedEnvironmentId),
    )
    .map((environment) => (
      <RoomsShelf
        key={environment.environmentId}
        environmentId={environment.environmentId}
        connected={environment.connection.phase === "connected"}
        scopeLabel={environments.length > 1 ? environment.label : undefined}
      />
    ));
}

function RoomsShelf({
  environmentId,
  connected,
  scopeLabel,
}: {
  readonly environmentId: EnvironmentId;
  readonly connected: boolean;
  readonly scopeLabel: string | undefined;
}) {
  const m = useMessages();
  const selectDetail = useSelectWorkspaceDetail();
  const { projectIconSize } = useThreadRowMetrics();
  const sidebarPane = usePaneRole() === "sidebar";
  const { controller, view } = useRooms(environmentId);
  const { access, rooms, busy } = view;
  // The server does not announce rooms made on another device.
  useFocusEffect(
    useCallback(() => {
      void controller.refresh();
      return subscribeAppActive(() => void controller.refresh());
    }, [controller]),
  );
  const permitted = useAtomValue(serverEnvironment.roomsCreate.permissionAtom(environmentId));
  const open = (roomId: string | null, create = false) => {
    controller.open(roomId);
    selectDetail({
      name: "Rooms",
      params: { environmentId, create, request: Date.now() },
    });
  };
  // Loaded rooms stay through a reconnect, like the threads below them.
  if ((access === "checking" || !connected) && rooms._tag !== "Success") return null;
  const listed =
    rooms._tag === "Success"
      ? rooms.value.rooms.filter((room) => room.archivedAt === null).slice(0, SHOWN_ROOMS)
      : [];
  const hiddenRooms =
    rooms._tag === "Success" &&
    (rooms.value.rooms.length > listed.length || rooms.value.next !== null);
  const mutedText = sidebarPane ? "text-drawer-foreground-muted" : "text-foreground-tertiary";
  const mutedTint = sidebarPane ? "accent-drawer-foreground-muted" : "accent-foreground-tertiary";
  const rowClassName = cn(
    "min-h-[44px] flex-row items-center gap-2",
    sidebarPane ? "px-3 py-2" : THREAD_LIST_ROW_CONTENT_CLASS_NAME,
  );
  const note =
    access === "denied"
      ? m(msg("This device needs workspace access"))
      : rooms._tag === "Failure"
        ? m(msg("Rooms unavailable. Refresh to retry."))
        : rooms._tag === "Success" && rooms.value.rooms.length === 0
          ? m(msg("No rooms yet."))
          : null;
  return (
    <View className="w-full self-stretch pb-3">
      <View className={cn("mt-1 flex-row items-center gap-2.5", sidebarPane ? "px-3" : "px-5")}>
        <Pressable
          accessibilityRole="button"
          className="min-h-9 shrink justify-center active:opacity-60"
          onPress={() => open(null)}
        >
          <Text className={cn("text-xs font-lc-medium", mutedText)} numberOfLines={1}>
            {m(msg("Rooms"))}
            {scopeLabel ? ` · ${scopeLabel}` : ""}
          </Text>
        </Pressable>
        <View className={cn("h-px flex-1", sidebarPane ? "bg-drawer-border" : "bg-border")} />
        {access === "allowed" && permitted ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={m(msg("Create room"))}
            className="size-9 items-center justify-center active:opacity-60"
            hitSlop={6}
            disabled={busy}
            onPress={() => open(null, true)}
          >
            <SymbolView name="plus" size={15} tintColorClassName={mutedTint} type="monochrome" />
          </Pressable>
        ) : null}
      </View>
      {listed.map((room, index) => (
        <RowPressable
          key={room.id}
          accessibilityRole="button"
          accessibilityLabel={room.title}
          interactionClassName={sidebarPane ? "bg-thread-hover" : "bg-row-hover"}
          className={cn("active:opacity-70", sidebarPane && "rounded-xl")}
          onPress={() => open(room.id)}
        >
          <View className={rowClassName}>
            <View style={{ width: projectIconSize }} className="items-center">
              <SymbolView
                name={ROOM_ICON}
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
              {room.title}
            </Text>
          </View>
          {THREAD_LIST_ROW_DIVIDERS &&
          !sidebarPane &&
          (index < listed.length - 1 || hiddenRooms) ? (
            <View className="ml-5 h-px bg-border-subtle" />
          ) : null}
        </RowPressable>
      ))}
      {note !== null || hiddenRooms ? (
        <RowPressable
          accessibilityRole="button"
          accessibilityLabel={note ?? m(msg("View all rooms"))}
          interactionClassName={sidebarPane ? "bg-thread-hover" : "bg-row-hover"}
          className={cn("active:opacity-70", sidebarPane && "rounded-xl")}
          onPress={() => open(null)}
        >
          <View className={rowClassName}>
            <Text className={cn("min-w-0 flex-1 text-sm", mutedText)}>
              {note ?? m(msg("View all rooms"))}
            </Text>
            <SymbolView
              name="chevron.right"
              size={12}
              tintColorClassName={mutedTint}
              type="monochrome"
            />
          </View>
        </RowPressable>
      ) : null}
    </View>
  );
}
