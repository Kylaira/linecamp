import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { type EnvironmentId } from "@linecamp/contracts";
import { msg, useMessages } from "gt-react-native";
import { serverEnvironment } from "../../state/server";
import { uuidv4 as randomUUID } from "../../lib/uuid";
import { View, TextInput, Pressable } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import {
  useContext,
  useState,
  useSyncExternalStore,
  type ComponentType,
  type ReactNode,
} from "react";

// The sidebar draws this list, so it must not import the page parts: they reach the sidebar again.
export interface RoomsScreenParts {
  readonly Header: ComponentType;
  readonly Page: ComponentType<{ readonly children: ReactNode }>;
  readonly Conversation: ComponentType<{
    readonly environmentId: EnvironmentId;
    readonly roomId: string;
    readonly onClose: () => void;
  }>;
}

export function RoomsPanel({
  environmentId,
  screen,
  onOpen,
  createInitially = false,
  scopeLabel,
}: {
  readonly environmentId: EnvironmentId;
  /** The parts of the full page. Without them this is the short list in the sidebar. */
  readonly screen?: RoomsScreenParts;
  readonly scopeLabel?: string;
  readonly onOpen?: (create: boolean) => void;
  readonly createInitially?: boolean;
}) {
  const navigationOnly = screen === undefined;
  // The full page pads its content. The short list does not, so its messages line up with its rooms.
  const messageInset = navigationOnly ? "px-6" : "";
  const [creating, setCreating] = useState(createInitially);
  const m = useMessages();
  const registry = useContext(RegistryContext);
  const controller = serverEnvironment.roomController(registry, environmentId, randomUUID);
  const {
    after,
    selected,
    title,
    busy,
    error,
    profiles,
    createMemberIds,
    createPending,
    rooms,
    access,
  } = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const permitted = useAtomValue(serverEnvironment.roomsCreate.permissionAtom(environmentId));
  const setTitle = (value: string) => controller.setTitle(value);
  const setSelected = (value: string | null) => controller.open(value);
  const setAfter = (value: string | null) => controller.page(value);
  const refresh = () => {
    serverEnvironment.refreshRoomAccess(registry, environmentId);
    void controller.refresh();
  };
  if (access !== "allowed")
    return (
      <View className="gap-3">
        {screen ? <screen.Header /> : null}
        <Text className={messageInset}>
          {access === "checking"
            ? m(msg("Checking workspace access…"))
            : m(
                msg(
                  "This device needs workspace access. Ask an owner to grant Controller or Viewer access.",
                ),
              )}
        </Text>
        <Pressable
          className="min-h-11 justify-center rounded border border-border-subtle px-3"
          onPress={refresh}
        >
          <Text>{m(msg("Refresh"))}</Text>
        </Pressable>
      </View>
    );
  if (selected && screen && !creating)
    return (
      <screen.Conversation
        key={selected}
        environmentId={environmentId}
        roomId={selected}
        onClose={() => {
          setSelected(null);
          refresh();
        }}
      />
    );
  const content = (
    <View className="gap-4">
      <View className="flex-row items-center justify-between">
        <Pressable
          className="min-h-11 justify-center px-3"
          onPress={() => {
            controller.open(null);
            onOpen?.(false);
          }}
        >
          <Text>
            {m(msg("Rooms"))}
            {scopeLabel ? ` · ${scopeLabel}` : ""}
          </Text>
        </Pressable>
        <Pressable
          className="min-h-11 justify-center px-3"
          accessibilityRole="button"
          accessibilityLabel={m(msg("Create room"))}
          disabled={!permitted || busy}
          onPress={() => {
            controller.open(null);
            if (onOpen) onOpen(true);
            else setCreating(true);
          }}
        >
          <Text accessibilityLabel={m(msg("Create room"))}>＋</Text>
        </Pressable>
      </View>
      {creating && !navigationOnly ? (
        <>
          <Text>{m(msg("Room title"))}</Text>
          <TextInput
            accessibilityLabel={m(msg("Room title"))}
            placeholder={m(msg("Room title"))}
            className="min-h-11 rounded border border-border-subtle px-3 text-foreground"
            value={title}
            editable={!busy && !createPending}
            maxLength={200}
            onChangeText={setTitle}
          />
          <Text>{m(msg("Members"))}</Text>
          {profiles._tag === "Success" ? (
            profiles.value
              .filter((profile) => profile.archivedAt === null)
              .map((profile) => (
                <Pressable
                  key={profile.id}
                  className="min-h-11 justify-center px-3"
                  disabled={busy || createPending || !permitted}
                  onPress={() => controller.toggleCreateMember(profile.id)}
                >
                  <Text>
                    {createMemberIds.includes(profile.id) ? "✓ " : "○ "}
                    {profile.name}
                  </Text>
                </Pressable>
              ))
          ) : (
            <Text>{m(msg("Agents unavailable. Refresh to retry."))}</Text>
          )}
          <Pressable
            className="min-h-11 justify-center rounded border border-border-subtle px-3"
            disabled={busy || !permitted || !title.trim()}
            onPress={() =>
              void controller.create().then(() => {
                if (controller.getSnapshot().selected) setCreating(false);
              })
            }
          >
            <Text>{m(msg("Create room"))}</Text>
          </Pressable>
          <Pressable
            className="min-h-11 justify-center px-3"
            disabled={busy}
            onPress={() => {
              controller.cancelCreate();
              setCreating(false);
            }}
          >
            <Text>{m(msg("Cancel"))}</Text>
          </Pressable>
        </>
      ) : null}
      {!navigationOnly || error ? (
        <>
          <Pressable
            className="min-h-11 justify-center rounded border border-border-subtle px-3"
            onPress={refresh}
          >
            <Text>{m(msg("Refresh"))}</Text>
          </Pressable>
        </>
      ) : null}
      {error ? (
        <Text accessibilityRole="alert" className={messageInset}>
          {m(msg("Room request failed. Refresh and retry."))}
        </Text>
      ) : null}
      {rooms._tag === "Success" ? (
        <>
          {rooms.value.rooms.length === 0 ? (
            <Text className={messageInset}>{m(msg("No rooms yet."))}</Text>
          ) : null}
          {rooms.value.rooms.slice(0, navigationOnly ? 5 : undefined).map((room) => (
            <Pressable
              key={room.id}
              className={
                navigationOnly
                  ? "min-h-11 justify-center rounded-lg px-6"
                  : "min-h-11 justify-center rounded border border-border-subtle px-3"
              }
              onPress={() => {
                setSelected(room.id);
                setCreating(false);
                onOpen?.(false);
              }}
            >
              <Text>
                {selected === room.id ? "› " : ""}# {room.title}
                {room.archivedAt ? (
                  <Text className="text-foreground-muted">{` · ${m(msg("Archived"))}`}</Text>
                ) : null}
              </Text>
            </Pressable>
          ))}
          {navigationOnly && rooms.value.rooms.length > 5 ? (
            <Pressable
              className="min-h-11 justify-center px-6"
              onPress={() => {
                controller.open(null);
                onOpen?.(false);
              }}
            >
              <Text>{m(msg("View all rooms"))}</Text>
            </Pressable>
          ) : null}
          {after ? (
            <Pressable
              className="min-h-11 justify-center rounded border border-border-subtle px-3"
              onPress={() => setAfter(null)}
            >
              <Text>{m(msg("First page"))}</Text>
            </Pressable>
          ) : null}
          {rooms.value.next ? (
            <Pressable
              className="min-h-11 justify-center rounded border border-border-subtle px-3"
              onPress={() => setAfter(rooms.value.next)}
            >
              <Text>{m(msg("Next rooms"))}</Text>
            </Pressable>
          ) : null}
        </>
      ) : (
        <Text className={messageInset}>
          {rooms._tag === "Failure"
            ? m(msg("Rooms unavailable. Refresh to retry."))
            : m(msg("Loading rooms…"))}
        </Text>
      )}
    </View>
  );
  return screen ? <screen.Page>{content}</screen.Page> : content;
}
