import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import { useMarkdownStyles } from "../threads/ThreadFeed";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppBar } from "../../components/ui/AppBar";
import { ComposerSurface, useComposerChrome } from "../../components/ComposerSurface";
import { ComposerActionButton } from "../../components/ComposerToolbar";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { RoomAgentSetup } from "./RoomAgentSetup";
import { StackActions, useNavigation } from "@react-navigation/native";
import { AgentAssignmentsPanel, AssignmentRow } from "./AgentAssignmentsPanel";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { useContext, useRef, useState, useSyncExternalStore, type ComponentRef } from "react";
import { ThreadId, type EnvironmentId } from "@linecamp/contracts";
import { roomReplyPreview } from "@linecamp/client-runtime/rooms";
import { msg, useMessages } from "gt-react-native";
import { serverEnvironment } from "../../state/server";
import { uuidv4 as randomUUID } from "../../lib/uuid";
import { View, TextInput, Pressable, ScrollView } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";

export function RoomConversation({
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
  const markdownStyles = useMarkdownStyles();
  const chrome = useComposerChrome();
  const m = useMessages();
  const registry = useContext(RegistryContext);
  const controller = serverEnvironment.roomController(registry, environmentId, randomUUID);
  const {
    messageAfter: after,
    text,
    parentId,
    busy,
    error,
    detail,
    history,
    profiles,
  } = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const permitted = useAtomValue(serverEnvironment.roomsPost.permissionAtom(environmentId));
  const canChangeMember = useAtomValue(
    serverEnvironment.roomsSetMember.permissionAtom(environmentId),
  );
  const navigation = useNavigation();
  const composer = useRef<ComponentRef<typeof TextInput>>(null);
  const candidates = permitted ? controller.mentionCandidates() : [];
  const suggestion = permitted ? controller.offeredSuggestion() : null;
  const syncComposer = () => {
    const draft = controller.getSnapshot();
    composer.current?.focus();
    requestAnimationFrame(() =>
      composer.current?.setNativeProps({ selection: { start: draft.caret, end: draft.caret } }),
    );
  };
  const setText = (value: string) => controller.setText(value);
  const setParentId = (value: string | null) => controller.setParent(value);
  const setAfter = (value: number) => controller.messages(value);
  const refresh = () => void controller.refresh();
  return (
    <KeyboardAvoidingView automaticOffset behavior="height" className="flex-1">
      <AppBar
        title={detail._tag === "Success" ? detail.value.room.title : m(msg("Rooms"))}
        onBackToList={onClose}
        actions={[
          {
            accessibilityLabel: showDetails ? m(msg("Conversation")) : m(msg("Members")),
            icon: "person.2",
            onPress: () => setShowDetails(!showDetails),
          },
          { accessibilityLabel: m(msg("Refresh")), icon: "arrow.clockwise", onPress: refresh },
        ]}
      />
      {error ? (
        <Text accessibilityRole="alert">{m(msg("Room request failed. Refresh and retry."))}</Text>
      ) : null}
      {detail._tag === "Success" ? (
        <>
          {showDetails ? (
            <ScreenScrollView
              contentContainerClassName="gap-3 p-4"
              keyboardShouldPersistTaps="handled"
            >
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
                className="min-h-11 justify-center rounded border border-border-subtle px-3"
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
                      <View key={profile.id} className="gap-3">
                        <Text>{profile.name}</Text>
                        <Pressable
                          className="min-h-11 justify-center rounded border border-border-subtle px-3"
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
            </ScreenScrollView>
          ) : null}
          {!showDetails ? (
            <ScreenScrollView
              className="flex-1"
              contentContainerClassName="gap-6 p-4"
              keyboardShouldPersistTaps="handled"
            >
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
                    <View className="gap-2" key={message.id}>
                      {message.agentReply || message.assignment ? (
                        <Text className="font-lc-medium text-sm text-foreground-muted">
                          {message.agentReply?.profileName ?? message.assignment?.profileName}
                        </Text>
                      ) : null}
                      {message.agentRequest || message.assignment ? (
                        <Pressable
                          className="min-h-9 flex-row items-center gap-1.5"
                          onPress={() =>
                            setExpandedActivity(expandedActivity === message.id ? null : message.id)
                          }
                        >
                          <SymbolView
                            name={
                              expandedActivity === message.id ? "chevron.down" : "chevron.right"
                            }
                            size={12}
                            tintColorClassName="accent-foreground-muted"
                          />
                          <Text className="text-xs text-foreground-muted">
                            {m(msg("Agent conversation"))} ·{" "}
                            {message.agentRequest?.status ??
                              message.assignment?.verdict ??
                              message.assignment?.status}
                          </Text>
                        </Pressable>
                      ) : null}
                      {expandedActivity === message.id &&
                        message.agentRequest?.recipients.map((recipient) => (
                          <View key={recipient.profileId} className="gap-2">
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
                                className="min-h-11 justify-center px-3"
                                onPress={() =>
                                  navigation.dispatch(
                                    recipient.environmentId
                                      ? StackActions.push("LinkedThread", {
                                          viaEnvironmentId: environmentId,
                                          environmentId: recipient.environmentId,
                                          threadId: ThreadId.make(recipient.threadId!),
                                          label: recipient.profileName,
                                          title: recipient.profileName,
                                        })
                                      : StackActions.push("Thread", {
                                          environmentId,
                                          threadId: ThreadId.make(recipient.threadId!),
                                        }),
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
                        className={
                          message.agentReply || message.assignment
                            ? "min-w-0"
                            : "max-w-[85%] self-end rounded-[20px] bg-user-bubble px-3.5 py-2.5"
                        }
                      >
                        <SelectableMarkdownText
                          markdown={message.text}
                          userMessage={!message.agentReply && !message.assignment}
                          preserveSoftBreaks
                          textStyle={
                            (message.agentReply || message.assignment
                              ? markdownStyles.assistant
                              : markdownStyles.user
                            ).nativeTextStyle
                          }
                        />
                      </View>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={m(msg("Reply"))}
                        className="min-h-11 min-w-11 self-end items-center justify-center"
                        disabled={busy || !permitted || detail.value.room.archivedAt !== null}
                        onPress={() => setParentId(message.id)}
                      >
                        <SymbolView
                          name="arrow.uturn.backward"
                          size={15}
                          tintColorClassName="accent-foreground-muted"
                        />
                      </Pressable>
                    </View>
                  ))}
                  {(history.value.hasPrevious ?? after > 0) ? (
                    <Pressable
                      className="min-h-11 justify-center rounded border border-border-subtle px-3"
                      onPress={() => setAfter(0)}
                    >
                      <Text>{m(msg("First messages"))}</Text>
                    </Pressable>
                  ) : null}
                  {history.value.hasMore ? (
                    <Pressable
                      className="min-h-11 justify-center rounded border border-border-subtle px-3"
                      onPress={() => setAfter(history.value.next)}
                    >
                      <Text>{m(msg("Next messages"))}</Text>
                    </Pressable>
                  ) : null}
                </>
              ) : (
                <Text>{m(msg("History unavailable. Refresh to retry."))}</Text>
              )}
            </ScreenScrollView>
          ) : null}
          <View className="gap-2 bg-screen px-3 pb-3 pt-2">
            {controller.mentionShortcuts().length > 0 ? (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                keyboardShouldPersistTaps="handled"
                style={{ flexGrow: 0 }}
              >
                <View className="flex-row gap-2">
                  {controller.mentionShortcuts().map((profile) => (
                    <Pressable
                      key={profile.id}
                      accessibilityRole="button"
                      className="min-h-11 justify-center rounded-full bg-surface px-3"
                      disabled={busy || !permitted || detail.value.room.archivedAt !== null}
                      onPress={() => {
                        controller.insertMention(profile.id);
                        syncComposer();
                      }}
                    >
                      <Text>@{profile.name}</Text>
                    </Pressable>
                  ))}
                </View>
              </ScrollView>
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
                  className="min-h-11 justify-center rounded border border-border-subtle px-3"
                  disabled={busy}
                  onPress={() => setParentId(null)}
                >
                  <Text>{m(msg("Cancel reply"))}</Text>
                </Pressable>
              </View>
            ) : null}
            {candidates.length > 0 ? (
              <ScrollView style={{ maxHeight: 132 }} keyboardShouldPersistTaps="handled">
                {candidates.map((profile) => (
                  <Pressable
                    key={profile.id}
                    className="min-h-11 justify-center rounded border border-border-subtle px-3"
                    disabled={!permitted}
                    onPress={() => {
                      controller.selectMention(profile.id);
                      syncComposer();
                    }}
                  >
                    <Text>@{profile.name}</Text>
                  </Pressable>
                ))}
              </ScrollView>
            ) : null}
            <ComposerSurface
              style={{
                borderRadius: chrome.borderRadius,
                paddingHorizontal: 8,
                paddingVertical: chrome.paddingVertical,
              }}
            >
              <View className="flex-row items-end gap-2">
                <TextInput
                  ref={composer}
                  multiline
                  placeholder={suggestion ?? m(msg("Message"))}
                  onSelectionChange={(event) =>
                    controller.setCaret(event.nativeEvent.selection.start)
                  }
                  accessibilityLabel={m(msg("Message"))}
                  value={text}
                  maxLength={16000}
                  editable={!busy && permitted && detail.value.room.archivedAt === null}
                  onChangeText={setText}
                  className="min-h-11 max-h-36 flex-1 px-2 py-3 text-base text-foreground"
                />
                <ComposerActionButton
                  accessibilityLabel={m(msg("Post message"))}
                  icon="arrow.up"
                  variant="primary"
                  size={chrome.controlSize}
                  disabled={
                    busy || !permitted || detail.value.room.archivedAt !== null || !text.trim()
                  }
                  onPress={() => void controller.post()}
                />
              </View>
            </ComposerSurface>
            {suggestion !== null ? (
              <Pressable
                className="min-h-11 justify-center rounded border border-border-subtle px-3"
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
    </KeyboardAvoidingView>
  );
}
