import { liveDeliveryLabel } from "@linecamp/client-runtime/live-agents";
import { roomReplyPreview } from "@linecamp/client-runtime/rooms";
import { assignmentStatusLabel } from "@linecamp/client-runtime/verified-tasks";
import type { RoomController } from "@linecamp/client-runtime/room-controller";
import type { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import type { RoomMessage } from "@linecamp/contracts/room";
import { msg, useMessages } from "gt-react-native";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import { cn } from "../../lib/cn";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import { CopyTextButton } from "../threads/CopyTextButton";
import type { useMarkdownStyles } from "../threads/ThreadFeed";
import { AssignmentRow } from "./AgentAssignmentsPanel";
import { RoomHandoffLine } from "./RoomHandoffs";
import { RoomTaskCard } from "./RoomTaskCard";
import { useOpenRoomThread, useOpenWorkflowRun } from "./useRooms";

/** One message with what the agents it names are doing about it. */
export function RoomMessageRow({
  environmentId,
  controller,
  message,
  messages,
  previousId,
  markdownStyles,
  time,
  canReply,
  onReply,
}: {
  readonly environmentId: EnvironmentId;
  readonly controller: RoomController;
  readonly message: RoomMessage;
  readonly messages: ReadonlyArray<RoomMessage>;
  readonly previousId: string | undefined;
  readonly markdownStyles: ReturnType<typeof useMarkdownStyles>;
  readonly time: string;
  readonly canReply: boolean;
  readonly onReply: () => void;
}) {
  const m = useMessages();
  const { smallIconSize } = useAndroidControlSizing();
  const openThread = useOpenRoomThread(environmentId);
  const openRun = useOpenWorkflowRun(environmentId);
  const { agentReply, assignment, agentRequest } = message;
  const author = agentReply?.profileName ?? assignment?.profileName;
  const fromAgent = author !== undefined;
  const replyThreadId = agentReply?.threadId ?? null;
  // The link to the task, or the message right above, already says what this answers.
  const quotes =
    message.parentId !== null && !agentReply?.taskTitle && previousId !== message.parentId;
  const requestLabel = agentRequest ? assignmentStatusLabel(agentRequest.status, m) : "";
  const requestBlocked = agentRequest?.status === "waiting" || agentRequest?.status === "paused";
  return (
    <View className="gap-2 pb-5">
      <View className={cn("gap-1", fromAgent ? "px-1" : "items-end")}>
        {fromAgent ? (
          <View className="flex-row flex-wrap items-center gap-x-1.5">
            <Text className="text-sm font-lc-bold text-foreground">{author}</Text>
            {agentReply?.taskTitle && replyThreadId !== null ? (
              <Pressable
                accessibilityRole="button"
                className="min-w-0 shrink active:opacity-60"
                hitSlop={8}
                onPress={() =>
                  openThread({
                    threadId: replyThreadId,
                    environmentId: agentReply.environmentId,
                    agentName: agentReply.profileName,
                    title: agentReply.taskTitle ?? undefined,
                  })
                }
              >
                <Text className="text-sm text-primary-text" numberOfLines={1}>
                  {agentReply.taskTitle}
                </Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}
        <View
          className={
            fromAgent ? "min-w-0" : "max-w-[85%] rounded-[20px] bg-user-bubble px-3.5 py-2.5"
          }
        >
          {quotes && message.parentId ? (
            <Text
              className={cn(
                "mb-1.5 border-l-2 pl-2.5 text-sm",
                fromAgent
                  ? "border-border text-foreground-muted"
                  : "border-user-bubble-foreground/30 text-user-bubble-foreground-muted",
              )}
              numberOfLines={2}
            >
              {roomReplyPreview(messages, message.parentId)}
            </Text>
          ) : null}
          {assignment ? (
            <AssignmentRow
              environmentId={environmentId}
              receipt={{
                workflowRunId: assignment.workflowRunId,
                profile: { name: assignment.profileName },
                task: { outcome: message.text },
              }}
              status={assignment.verdict ?? assignment.status}
            />
          ) : (
            <SelectableMarkdownText
              markdown={message.text}
              userMessage={!fromAgent}
              preserveSoftBreaks
              textStyle={
                (fromAgent ? markdownStyles.assistant : markdownStyles.user).nativeTextStyle
              }
            />
          )}
        </View>
        <View className="flex-row items-center gap-1">
          <CopyTextButton
            accessibilityLabel={m(msg("Copy message"))}
            text={message.text}
            tintColorClassName="accent-icon-subtle"
            buttonSize={28}
            iconSize={smallIconSize}
          />
          {canReply ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={m(msg("Reply"))}
              className="size-7 items-center justify-center active:opacity-60"
              hitSlop={8}
              onPress={onReply}
            >
              <SymbolView
                name="arrowshape.turn.up.left"
                size={smallIconSize}
                tintColorClassName="accent-icon-subtle"
                type="monochrome"
              />
            </Pressable>
          ) : null}
          <Text className="font-lc-medium text-xs tabular-nums text-foreground-secondary">
            {time}
          </Text>
        </View>
      </View>
      {agentRequest?.recipients.map((recipient) => {
        if (recipient.task)
          return (
            <RoomTaskCard
              key={recipient.profileId}
              environmentId={environmentId}
              agentName={recipient.profileName}
              task={recipient.task}
            />
          );
        // The answer is in the room, and it links to its thread.
        if (agentRequest.status === "completed") return null;
        const threadId = requestBlocked ? null : recipient.threadId;
        return (
          <AgentStatusLine
            key={recipient.profileId}
            label={`${recipient.profileName} · ${requestLabel}`}
            onPress={() =>
              threadId === null
                ? openRun(agentRequest.workflowRunId)
                : openThread({
                    threadId,
                    environmentId: recipient.environmentId,
                    agentName: recipient.profileName,
                  })
            }
          />
        );
      })}
      {message.liveRequests?.map((request) => {
        if (request.task)
          return (
            <RoomTaskCard
              key={request.profileId}
              environmentId={environmentId}
              agentName={request.profileName}
              liveProfileId={request.profileId}
              task={request.task}
            />
          );
        const label = liveDeliveryLabel(request.status, m);
        return label === null ? null : (
          <AgentStatusLine key={request.profileId} label={`${request.profileName} · ${label}`} />
        );
      })}
      <RoomHandoffLine controller={controller} message={message} disabled={!canReply} />
    </View>
  );
}

function AgentStatusLine({
  label,
  onPress,
}: {
  readonly label: string;
  readonly onPress?: () => void;
}) {
  return (
    <Pressable
      accessibilityRole={onPress ? "button" : undefined}
      disabled={!onPress}
      className="min-h-8 flex-row items-center gap-1.5 self-start px-1 active:opacity-60"
      hitSlop={6}
      onPress={onPress}
    >
      <Text className="shrink text-sm text-foreground-muted">{label}</Text>
      {onPress ? (
        <SymbolView
          name="chevron.right"
          size={11}
          tintColorClassName="accent-foreground-muted"
          type="monochrome"
        />
      ) : null}
    </Pressable>
  );
}
