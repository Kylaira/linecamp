import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import type { Room } from "@linecamp/contracts/room";
import { useNavigation } from "@react-navigation/native";
import { msg, useMessages } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppBar } from "../../components/ui/AppBar";
import type { AppBarMenu } from "../../components/ui/AppBar.types";
import { AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRow } from "../../components/ui/ListRow";
import { ListSection } from "../../components/ui/ListSection";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { serverEnvironment } from "../../state/server";
import { RoomConversation } from "./RoomConversation";
import { ROOM_ICON, usePullToRefresh, useRooms } from "./useRooms";

export function RoomsPanel({
  environmentId,
  createInitially,
  openRoomId,
  environmentMenu,
}: {
  readonly environmentId: EnvironmentId;
  readonly createInitially: boolean;
  /** A room named by the link that opened this screen. */
  readonly openRoomId?: string | undefined;
  readonly environmentMenu: AppBarMenu | null;
}) {
  const navigation = useNavigation();
  const { controller, view } = useRooms(environmentId);
  const [creating, setCreating] = useState(createInitially);
  // A room opened from this list goes back to it. One opened from the chat list leaves the screen.
  const [openedFromList, setOpenedFromList] = useState(false);
  const { shown, selected, busy } = view;
  const linkOpened = useRef(false);
  // oxlint-disable-next-line linecamp/no-unreasoned-state-sync -- a link names the room; opening it loads from the server, and no handler runs for a link
  useEffect(() => {
    if (!openRoomId || linkOpened.current || !shown || busy) return;
    linkOpened.current = true;
    controller.open(openRoomId);
  }, [busy, controller, openRoomId, shown]);
  if (shown && creating)
    return (
      <CreateRoom
        environmentId={environmentId}
        onCreated={() => setCreating(false)}
        onCancel={() => {
          controller.cancelCreate();
          if (createInitially && navigation.canGoBack()) navigation.goBack();
          else setCreating(false);
        }}
      />
    );
  if (shown && selected)
    return (
      <RoomConversation
        key={selected}
        environmentId={environmentId}
        roomId={selected}
        backToRooms={openedFromList}
        onClose={() => {
          controller.open(null);
          setOpenedFromList(false);
        }}
      />
    );
  return (
    <RoomList
      environmentId={environmentId}
      environmentMenu={environmentMenu}
      onOpen={(roomId) => {
        setOpenedFromList(true);
        controller.open(roomId);
      }}
      onCreate={() => setCreating(true)}
    />
  );
}

function RoomList({
  environmentId,
  environmentMenu,
  onOpen,
  onCreate,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentMenu: AppBarMenu | null;
  readonly onOpen: (roomId: string) => void;
  readonly onCreate: () => void;
}) {
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const { controller, view, refresh } = useRooms(environmentId);
  const { access, shown, after, rooms, busy, error } = view;
  const pull = usePullToRefresh(refresh);
  const permitted = useAtomValue(serverEnvironment.roomsCreate.permissionAtom(environmentId));
  const canCreate = access === "allowed" && permitted;
  const all = rooms._tag === "Success" ? rooms.value.rooms : [];
  const next = rooms._tag === "Success" ? rooms.value.next : null;
  const row = (room: Room) => (
    <ListRow
      key={room.id}
      icon={ROOM_ICON}
      label={room.title}
      disabled={busy}
      onPress={() => onOpen(room.id)}
    />
  );
  const open = all.filter((room) => room.archivedAt === null);
  const archived = all.filter((room) => room.archivedAt !== null);
  const unavailable = access === "denied" || rooms._tag === "Failure";
  return (
    <>
      <AppBar
        title={m(msg("Rooms"))}
        guardBack={false}
        actions={
          canCreate
            ? [
                {
                  accessibilityLabel: m(msg("Create room")),
                  icon: "plus",
                  disabled: busy,
                  onPress: onCreate,
                },
              ]
            : []
        }
        {...(environmentMenu ? { menus: [environmentMenu] } : {})}
        refresh={{ accessibilityLabel: m(msg("Refresh")), onPress: pull.onRefresh }}
      />
      <ScreenContent surface="screen">
        <ScreenScrollView
          className="flex-1"
          contentInsetAdjustmentBehavior="automatic"
          contentContainerClassName="grow gap-6 px-5 pt-4"
          contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
          refreshControl={
            <RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} />
          }
        >
          {error ? (
            <ErrorBanner message={m(msg("Room request failed. Refresh and retry."))} />
          ) : null}
          {unavailable ? (
            <View className="grow justify-center">
              <EmptyState
                variant="plain"
                title={access === "denied" ? m(msg("Workspace access")) : m(msg("Rooms"))}
                detail={
                  access === "denied"
                    ? m(
                        msg(
                          "This device needs workspace access. Ask an owner to grant Controller or Viewer access.",
                        ),
                      )
                    : m(msg("Rooms unavailable. Refresh to retry."))
                }
                actionLabel={m(msg("Refresh"))}
                onAction={pull.onRefresh}
              />
            </View>
          ) : !shown || rooms._tag !== "Success" ? (
            <View className="grow items-center justify-center">
              <AppActivityIndicator colorClassName="accent-icon" />
            </View>
          ) : all.length === 0 && after === null ? (
            <View className="grow justify-center">
              <EmptyState
                variant="plain"
                title={m(msg("No rooms yet."))}
                detail={m(msg("Create a room to bring your agents together."))}
                {...(canCreate ? { actionLabel: m(msg("Create room")), onAction: onCreate } : {})}
              />
            </View>
          ) : (
            <>
              {open.length > 0 ? <ListSection>{open.map(row)}</ListSection> : null}
              {archived.length > 0 ? (
                <ListSection title={m(msg("Archived"))}>{archived.map(row)}</ListSection>
              ) : null}
              {after !== null || next !== null ? (
                <ListSection>
                  {next !== null ? (
                    <ListActionRow
                      label={m(msg("Next rooms"))}
                      onPress={() => controller.page(next)}
                    />
                  ) : null}
                  {after !== null ? (
                    <ListActionRow
                      label={m(msg("First page"))}
                      onPress={() => controller.page(null)}
                    />
                  ) : null}
                </ListSection>
              ) : null}
            </>
          )}
        </ScreenScrollView>
      </ScreenContent>
    </>
  );
}

function CreateRoom({
  environmentId,
  onCreated,
  onCancel,
}: {
  readonly environmentId: EnvironmentId;
  readonly onCreated: () => void;
  readonly onCancel: () => void;
}) {
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const { controller, view } = useRooms(environmentId);
  const { title, busy, error, profiles, createMemberIds, createPending } = view;
  const permitted = useAtomValue(serverEnvironment.roomsCreate.permissionAtom(environmentId));
  const agents =
    profiles._tag === "Success"
      ? profiles.value.filter((profile) => profile.archivedAt === null)
      : [];
  const canCreate = permitted && !busy && title.trim().length > 0;
  const create = () =>
    void controller.create().then(() => {
      if (controller.getSnapshot().selected) onCreated();
    });
  return (
    <>
      <AppBar title={m(msg("Create room"))} guardBack onBack={onCancel} />
      <ScreenContent surface="screen" avoidsKeyboard>
        <ScreenScrollView
          className="flex-1"
          automaticallyAdjustKeyboardInsets
          contentInsetAdjustmentBehavior="automatic"
          keyboardShouldPersistTaps="handled"
          contentContainerClassName="gap-6 px-5 pt-4"
          contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
        >
          <AppTextInput
            autoFocus
            accessibilityLabel={m(msg("Room title"))}
            placeholder={m(msg("Room title"))}
            value={title}
            editable={!busy && !createPending}
            maxLength={200}
            returnKeyType="done"
            onChangeText={(value) => controller.setTitle(value)}
          />
          {profiles._tag === "Failure" ? (
            <ErrorBanner message={m(msg("Agents unavailable. Refresh to retry."))} />
          ) : agents.length > 0 ? (
            <ListSection title={m(msg("Members"))}>
              {agents.map((profile) => (
                <ListToggleRow
                  key={profile.id}
                  label={profile.name}
                  value={createMemberIds.includes(profile.id)}
                  disabled={busy || createPending || !permitted}
                  onValueChange={() => controller.toggleCreateMember(profile.id)}
                />
              ))}
            </ListSection>
          ) : null}
          {error ? (
            <ErrorBanner message={m(msg("Room request failed. Refresh and retry."))} />
          ) : null}
          <Button
            tone="primary"
            fullWidth
            label={m(msg("Create room"))}
            loading={busy}
            disabled={!canCreate}
            onPress={create}
          />
        </ScreenScrollView>
      </ScreenContent>
    </>
  );
}
