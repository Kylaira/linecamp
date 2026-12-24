import { ChipRow } from "../../ui/MenuChips";
import { MenuOverlay } from "../../ui/MenuButton";
import { Markdown } from "../markdown/Markdown";
import { Icon } from "../../ui/Icon";
import { NavigationBar } from "../../ui/NavigationBar";
import { ComposerSurface, RoundButton } from "../../ui/ConversationComposerChrome";
import { useTheme } from "../../ui/theme";
import { KeyboardInset } from "../../ui/KeyboardInset";
import { ScrollPage } from "../../ui/ScrollPage";
import { RoomAgentSetup } from "./RoomAgentSetup";
import { useOpenWorkflowThread } from "./WorkflowSubject";
import { AgentAssignmentsPanel, AssignmentRow } from "./AgentAssignmentsPanel";
import { useAtomValue } from "@effect/atom-react";
import { useRef, useState, useSyncExternalStore } from "react";
import { EnvironmentId, ThreadId } from "@linecamp/contracts/baseSchemas";
import { roomReplyPreview, roomTextEdit } from "@linecamp/client-runtime/rooms";
import { msg } from "gt-i18n";
import { useMessages } from "../../i18n/messages";
import { serverEnvironment } from "../../state/server";
import { appAtomRegistry } from "../../state/registry";
import { randomUUID } from "../../platform/native";
import {
  View,
  TextInput,
  Text,
  ScrollView,
  ScrollViewContent,
  type TextInputRef,
} from "nitro-ui-renderer";
import { setFocusedTextSelection } from "../../ui/uikit";
import { Pressable } from "../../ui/Pressable";
export function RoomsPanel({
  environmentId,
  navigationOnly = false,
  onOpen,
  createInitially = false,
  scopeLabel,
}: {
  readonly environmentId: EnvironmentId;
  readonly navigationOnly?: boolean;
  readonly scopeLabel?: string;
  readonly onOpen?: (create: boolean) => void;
  readonly createInitially?: boolean;
}) {
  const [creating, setCreating] = useState(createInitially);
  const m = useMessages();
  const registry = appAtomRegistry;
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
    generation,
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
      <View layout={{ gap: 12 }}>
        {!navigationOnly ? <NavigationBar title={{ text: m(msg("Rooms")) }} /> : null}
        <Text>
          {access === "checking"
            ? m(msg("Checking workspace access…"))
            : m(
                msg(
                  "This device needs workspace access. Ask an owner to grant Controller or Viewer access.",
                ),
              )}
        </Text>
        <Pressable
          layout={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12 }}
          onPress={refresh}
        >
          <Text>{m(msg("Refresh"))}</Text>
        </Pressable>
      </View>
    );
  if (selected && !navigationOnly && !creating)
    return (
      <RoomConversation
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
    <View layout={{ gap: 8, padding: 12 }}>
      <View
        layout={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}
      >
        <Pressable
          layout={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12 }}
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
          layout={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12 }}
          disabled={!permitted || busy}
          onPress={() => {
            controller.open(null);
            if (onOpen) onOpen(true);
            else setCreating(true);
          }}
        >
          <Text>＋</Text>
        </Pressable>
      </View>
      {creating && !navigationOnly ? (
        <>
          <Text>{m(msg("Room title"))}</Text>
          <TextInput
            key={generation}
            placeholder={m(msg("Room title"))}
            onBeforeTextChange={(edit) =>
              roomTextEdit(edit.text, edit.proposedText, busy || createPending, 200)
            }
            defaultValue={title}
            onTextChanged={(e) => setTitle(e.text)}
          />
          <Text>{m(msg("Members"))}</Text>
          {profiles._tag === "Success" ? (
            profiles.value
              .filter((profile) => profile.archivedAt === null)
              .map((profile) => (
                <Pressable
                  key={profile.id}
                  layout={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12 }}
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
            layout={{ gap: 12, padding: 12 }}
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
            layout={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12 }}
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
          <Pressable layout={{ gap: 12, padding: 12 }} onPress={refresh}>
            <Text>{m(msg("Refresh"))}</Text>
          </Pressable>
        </>
      ) : null}
      {error ? <Text>{m(msg("Room request failed. Refresh and retry."))}</Text> : null}
      {rooms._tag === "Success" ? (
        <>
          {rooms.value.rooms.length === 0 ? <Text>{m(msg("No rooms yet."))}</Text> : null}
          {rooms.value.rooms.slice(0, navigationOnly ? 5 : undefined).map((room) => (
            <Pressable
              key={room.id}
              layout={{ gap: 12, padding: 12 }}
              onPress={() => {
                setSelected(room.id);
                setCreating(false);
                onOpen?.(false);
              }}
            >
              <Text>
                {selected === room.id ? "› " : ""}# {room.title}
                {room.archivedAt ? ` · ${m(msg("Archived"))}` : ""}
              </Text>
            </Pressable>
          ))}
          {navigationOnly && rooms.value.rooms.length > 5 ? (
            <Pressable
              layout={{ minHeight: 44, padding: 12 }}
              onPress={() => {
                controller.open(null);
                onOpen?.(false);
              }}
            >
              <Text>{m(msg("View all rooms"))}</Text>
            </Pressable>
          ) : null}
          {after ? (
            <Pressable layout={{ gap: 12, padding: 12 }} onPress={() => setAfter(null)}>
              <Text>{m(msg("First page"))}</Text>
            </Pressable>
          ) : null}
          {rooms.value.next ? (
            <Pressable layout={{ gap: 12, padding: 12 }} onPress={() => setAfter(rooms.value.next)}>
              <Text>{m(msg("Next rooms"))}</Text>
            </Pressable>
          ) : null}
        </>
      ) : (
        <Text>
          {rooms._tag === "Failure"
            ? m(msg("Rooms unavailable. Refresh to retry."))
            : m(msg("Loading rooms…"))}
        </Text>
      )}
    </View>
  );
  return navigationOnly ? (
    content
  ) : (
    <>
      <NavigationBar title={{ text: m(msg("Rooms")) }} />
      <ScrollPage lazy paddingHorizontal={16}>
        {content}
      </ScrollPage>
    </>
  );
}
function RoomConversation({
  environmentId,
  roomId,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly roomId: string;
  readonly onClose: () => void;
}) {
  const [showDetails, setShowDetails] = useState(false);
  const [expandedActivity, setExpandedActivity] = useState<string | null>(null);
  const theme = useTheme();
  const m = useMessages();
  const registry = appAtomRegistry;
  const controller = serverEnvironment.roomController(registry, environmentId, randomUUID);
  const {
    messageAfter: after,
    text,
    parentId,
    busy,
    error,
    generation,
    detail,
    history,
    profiles,
  } = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const permitted = useAtomValue(serverEnvironment.roomsPost.permissionAtom(environmentId));
  const canChangeMember = useAtomValue(
    serverEnvironment.roomsSetMember.permissionAtom(environmentId),
  );
  const openThread = useOpenWorkflowThread();
  const composer = useRef<TextInputRef>(null);
  const candidates = permitted ? controller.mentionCandidates() : [];
  const suggestion = permitted ? controller.offeredSuggestion() : null;
  const syncComposer = () => {
    const draft = controller.getSnapshot();
    composer.current?.setText(draft.text);
    composer.current?.focus();
    setFocusedTextSelection(draft.caret);
  };
  const setText = (value: string) => controller.setText(value);
  const setParentId = (value: string | null) => controller.setParent(value);
  const setAfter = (value: number) => controller.messages(value);
  const refresh = () => void controller.refresh();
  return (
    <KeyboardInset layout={{ flex: 1 }} anchorsToEnd>
      <NavigationBar
        title={{ text: detail._tag === "Success" ? detail.value.room.title : m(msg("Rooms")) }}
        actions={{
          items: [
            {
              id: "details",
              title: showDetails ? m(msg("Conversation")) : m(msg("Members")),
              systemImage: "person.2",
            },
            { id: "refresh", title: m(msg("Refresh")), systemImage: "arrow.clockwise" },
            { id: "close", title: m(msg("Close room")), systemImage: "xmark" },
          ],
          onSelect: (id) => {
            if (id === "details") setShowDetails(!showDetails);
            else if (id === "refresh") refresh();
            else if (id === "close") onClose();
          },
        }}
      />
      {error ? <Text>{m(msg("Room request failed. Refresh and retry."))}</Text> : null}
      {detail._tag === "Success" ? (
        <>
          {showDetails ? (
            <ScrollPage keyboardInset={false} lazy paddingHorizontal={16} gap={12}>
              <RoomAgentSetup
                key={controller.getSnapshot().authorityGeneration}
                controller={controller}
                environmentId={environmentId}
                roomId={roomId}
              />
              <AgentAssignmentsPanel
                environmentId={environmentId}
                roomId={roomId}
                memberIds={detail.value.memberIds}
                archived={detail.value.room.archivedAt !== null}
              />
              <Pressable
                layout={{ gap: 12, padding: 12 }}
                disabled={busy || !permitted}
                onPress={() => void controller.archive()}
              >
                <Text>
                  {detail.value.room.archivedAt ? m(msg("Reopen room")) : m(msg("Archive room"))}
                </Text>
              </Pressable>
              <Text>{m(msg("Members"))}</Text>
              {profiles._tag === "Success" ? (
                profiles.value
                  .filter((profile) => detail.value.memberIds.includes(profile.id))
                  .map((profile) => {
                    const present = detail.value.memberIds.includes(profile.id);
                    return (
                      <View key={profile.id} layout={{ gap: 12 }}>
                        <Text>{profile.name}</Text>
                        <Pressable
                          layout={{ gap: 12, padding: 12 }}
                          disabled={!canChangeMember || !controller.canChangeMember(profile)}
                          onPress={() => void controller.member(profile)}
                        >
                          <Text>{present ? m(msg("Remove member")) : m(msg("Add member"))}</Text>
                        </Pressable>
                      </View>
                    );
                  })
              ) : (
                <Text>{m(msg("Agents unavailable. Refresh to retry."))}</Text>
              )}
            </ScrollPage>
          ) : null}
          {!showDetails ? (
            <ScrollPage keyboardInset={false} lazy paddingHorizontal={16} gap={8}>
              {history._tag === "Success" ? (
                <>
                  {history.value.messages.length === 0 ? (
                    <Text>
                      {controller.getSnapshot().mentionsEnabled
                        ? m(msg("Send a message to all agents, or @mention specific agents."))
                        : m(msg("Private text rooms. Messages do not run agents."))}
                    </Text>
                  ) : null}
                  {history.value.messages.map((message) => (
                    <View layout={{ gap: 8, paddingTop: 12, paddingBottom: 12 }} key={message.id}>
                      {message.agentReply || message.assignment ? (
                        <Text fontSize={14} fontWeight="medium" color={theme.muted}>
                          {message.agentReply?.profileName ?? message.assignment?.profileName}
                        </Text>
                      ) : null}
                      {message.agentRequest || message.assignment ? (
                        <Pressable
                          layout={{
                            minHeight: 36,
                            flexDirection: "row",
                            gap: 6,
                            alignItems: "center",
                          }}
                          onPress={() =>
                            setExpandedActivity(expandedActivity === message.id ? null : message.id)
                          }
                        >
                          <Icon
                            name={
                              expandedActivity === message.id ? "chevron.down" : "chevron.right"
                            }
                            size={12}
                            color={theme.muted}
                          />
                          <Text fontSize={12} color={theme.muted}>
                            {m(msg("Agent conversation"))} ·{" "}
                            {message.agentRequest?.status ??
                              message.assignment?.verdict ??
                              message.assignment?.status ??
                              ""}
                          </Text>
                        </Pressable>
                      ) : null}
                      {expandedActivity === message.id &&
                        message.agentRequest?.recipients.map((recipient) => (
                          <View key={recipient.profileId} layout={{ gap: 8 }}>
                            <AssignmentRow
                              environmentId={environmentId}
                              receipt={{
                                workflowRunId: message.agentRequest!.workflowRunId,
                                profile: { name: recipient.profileName },
                                task: { outcome: m(msg("Agent conversation")) },
                              }}
                              status={message.agentRequest!.status}
                            />
                            {recipient.threadId ? (
                              <Pressable
                                layout={{ minHeight: 44, padding: 12 }}
                                onPress={() =>
                                  openThread(
                                    recipient.environmentId
                                      ? {
                                          kind: "linked",
                                          viaEnvironmentId: environmentId,
                                          label: recipient.profileName,
                                          ref: {
                                            environmentId: EnvironmentId.make(
                                              recipient.environmentId,
                                            ),
                                            threadId: ThreadId.make(recipient.threadId!),
                                          },
                                        }
                                      : {
                                          kind: "direct",
                                          ref: {
                                            environmentId,
                                            threadId: ThreadId.make(recipient.threadId!),
                                          },
                                        },
                                    recipient.profileName,
                                  )
                                }
                              >
                                <Text>{m(msg("Open agent thread"))}</Text>
                              </Pressable>
                            ) : null}
                          </View>
                        ))}
                      {message.parentId ? (
                        <Text>{roomReplyPreview(history.value.messages, message.parentId)}</Text>
                      ) : null}
                      {message.assignment && expandedActivity === message.id ? (
                        <AssignmentRow
                          environmentId={environmentId}
                          receipt={{
                            workflowRunId: message.assignment.workflowRunId,
                            profile: { name: message.assignment.profileName },
                            task: { outcome: message.text },
                          }}
                          status={message.assignment.verdict ?? message.assignment.status}
                        />
                      ) : null}
                      <View
                        layout={
                          message.agentReply || message.assignment
                            ? {}
                            : {
                                alignSelf: "flex-end",
                                maxWidth: "85%",
                                paddingHorizontal: 14,
                                paddingVertical: 10,
                              }
                        }
                        style={
                          message.agentReply || message.assignment
                            ? undefined
                            : { background: theme.userBubble, cornerRadius: 20 }
                        }
                      >
                        <Markdown
                          text={message.text}
                          variant={
                            message.agentReply || message.assignment ? undefined : "userBubble"
                          }
                        />
                      </View>
                      <View
                        layout={{
                          height: 44,
                          width: 44,
                          alignSelf: "flex-end",
                          alignItems: "center",
                          justifyContent: "center",
                        }}
                      >
                        <Icon name="arrow.uturn.backward" size={15} color={theme.muted} />
                        {!busy && permitted && detail.value.room.archivedAt === null ? (
                          <MenuOverlay
                            accessibilityTitle={m(msg("Reply"))}
                            items={[
                              { id: "reply", title: m(msg("Reply")), on: false, group: "message" },
                            ]}
                            onPress={() => setParentId(message.id)}
                            onSelect={() => setParentId(message.id)}
                          />
                        ) : null}
                      </View>
                    </View>
                  ))}
                  {(history.value.hasPrevious ?? after > 0) ? (
                    <Pressable layout={{ gap: 12, padding: 12 }} onPress={() => setAfter(0)}>
                      <Text>{m(msg("First messages"))}</Text>
                    </Pressable>
                  ) : null}
                  {history.value.hasMore ? (
                    <Pressable
                      layout={{ gap: 12, padding: 12 }}
                      onPress={() => setAfter(history.value.next)}
                    >
                      <Text>{m(msg("Next messages"))}</Text>
                    </Pressable>
                  ) : null}
                </>
              ) : (
                <Text>{m(msg("History unavailable. Refresh to retry."))}</Text>
              )}
            </ScrollPage>
          ) : null}
          <View layout={{ gap: 8, padding: 12 }}>
            {controller.mentionShortcuts().length > 0 ? (
              <ChipRow inset={0}>
                {controller.mentionShortcuts().map((profile) => (
                  <Pressable
                    key={profile.id}
                    layout={{ minHeight: 44, paddingHorizontal: 12, justifyContent: "center" }}
                    disabled={busy || !permitted || detail.value.room.archivedAt !== null}
                    onPress={() => {
                      controller.insertMention(profile.id);
                      syncComposer();
                    }}
                  >
                    <Text>@{profile.name}</Text>
                  </Pressable>
                ))}
              </ChipRow>
            ) : null}
            {parentId ? (
              <View>
                <Text>
                  {m(msg("Replying to"))}:{" "}
                  {history._tag === "Success"
                    ? roomReplyPreview(history.value.messages, parentId)
                    : parentId}
                </Text>
                <Pressable
                  layout={{ gap: 12, padding: 12 }}
                  disabled={busy}
                  onPress={() => setParentId(null)}
                >
                  <Text>{m(msg("Cancel reply"))}</Text>
                </Pressable>
              </View>
            ) : null}
            {candidates.length > 0 ? (
              <ScrollView layout={{ height: Math.min(candidates.length * 44, 132) }}>
                <ScrollViewContent>
                  {candidates.map((profile) => (
                    <Pressable
                      key={profile.id}
                      layout={{ minHeight: 44, padding: 12 }}
                      disabled={!permitted}
                      onPress={() => {
                        controller.selectMention(profile.id);
                        syncComposer();
                      }}
                    >
                      <Text>@{profile.name}</Text>
                    </Pressable>
                  ))}
                </ScrollViewContent>
              </ScrollView>
            ) : null}
            <ComposerSurface radius={27}>
              <View
                layout={{
                  flexDirection: "row",
                  alignItems: "flex-end",
                  paddingHorizontal: 8,
                  paddingVertical: 2,
                }}
              >
                <TextInput
                  ref={composer}
                  key={generation}
                  multiline
                  placeholder={suggestion ?? m(msg("Message"))}
                  onBeforeTextChange={(edit) =>
                    roomTextEdit(
                      edit.text,
                      edit.proposedText,
                      busy || !permitted || detail.value.room.archivedAt !== null,
                      16000,
                    )
                  }
                  defaultValue={text}
                  onTextChanged={(e) => {
                    setText(e.text);
                    if (e.selectedTextRange && !e.markedTextRange)
                      controller.setCaret(e.selectedTextRange.start);
                  }}
                  onSelectionChanged={(e) => {
                    if (e.selectedTextRange && !e.markedTextRange)
                      controller.setCaret(e.selectedTextRange.start);
                  }}
                  layout={{ flex: 1, minHeight: 44, maxHeight: 140, paddingHorizontal: 8 }}
                />
                <RoundButton
                  icon="arrow.up"
                  title={m(msg("Send"))}
                  filled
                  enabled={
                    !busy && permitted && detail.value.room.archivedAt === null && !!text.trim()
                  }
                  onPress={() => void controller.post()}
                />
              </View>
            </ComposerSurface>
            {suggestion !== null ? (
              <Pressable
                layout={{ minHeight: 44, padding: 12 }}
                disabled={!permitted}
                onPress={() => {
                  controller.acceptSuggestion();
                  syncComposer();
                }}
              >
                <Text>
                  {m(msg("Use suggested prompt"))}: {suggestion}
                </Text>
              </Pressable>
            ) : null}
          </View>
        </>
      ) : (
        <Text>{m(msg("Room unavailable. Refresh to retry."))}</Text>
      )}
    </KeyboardInset>
  );
}
