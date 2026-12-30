import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import { msg, useMessages } from "gt-react-native";
import { useRef, useState } from "react";
import {
  View,
  type NativeScrollEvent,
  type ScrollViewInstance,
  type TextInputInstance,
} from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";

import { COMPOSER_BOTTOM_GUTTER, useComposerBottomInset } from "../../components/ComposerSurface";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppBar } from "../../components/ui/AppBar";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { useBarOverlap } from "../../components/ui/useBarInset";
import { serverEnvironment } from "../../state/server";
import { useMarkdownStyles } from "../threads/ThreadFeed";
import { useMessageTimeFormatter } from "../threads/useMessageTimeFormatter";
import { RoomComposer } from "./RoomComposer";
import { RoomDetails } from "./RoomDetails";
import { RoomMessageRow } from "./RoomMessageRow";
import { usePullToRefresh, useRooms } from "./useRooms";

/** How close to the end still counts as reading the newest message. */
const FOLLOW_DISTANCE = 80;

export function RoomConversation({
  environmentId,
  roomId,
  backToRooms,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly roomId: string;
  readonly backToRooms: boolean;
  readonly onClose: () => void;
}) {
  const m = useMessages();
  const markdownStyles = useMarkdownStyles();
  const formatTime = useMessageTimeFormatter();
  const barOverlap = useBarOverlap();
  const bottomInset = useComposerBottomInset();
  const { controller, view, refresh } = useRooms(environmentId);
  const pull = usePullToRefresh(refresh);
  const [showDetails, setShowDetails] = useState(false);
  const feed = useRef<ScrollViewInstance>(null);
  const following = useRef(true);
  const input = useRef<TextInputInstance>(null);
  const { messageAfter, busy, error, detail, history, profiles } = view;
  const permitted = useAtomValue(serverEnvironment.roomsPost.permissionAtom(environmentId));
  if (showDetails && detail._tag === "Success")
    return (
      <RoomDetails
        environmentId={environmentId}
        roomId={roomId}
        onClose={() => setShowDetails(false)}
      />
    );
  const room = detail._tag === "Success" ? detail.value.room : null;
  const members =
    detail._tag === "Success" && profiles._tag === "Success"
      ? profiles.value.filter((profile) => detail.value.memberIds.includes(profile.id))
      : [];
  const messages = history._tag === "Success" ? history.value.messages : [];
  const hasPrevious = history._tag === "Success" && (history.value.hasPrevious ?? messageAfter > 0);
  const loading =
    (detail._tag === "Initial" || history._tag === "Initial") && detail._tag !== "Failure";
  const trackEnd = ({ contentOffset, contentSize, layoutMeasurement }: NativeScrollEvent) => {
    following.current =
      contentSize.height - contentOffset.y - layoutMeasurement.height < FOLLOW_DISTANCE;
  };
  return (
    <>
      <AppBar
        title={room?.title ?? m(msg("Rooms"))}
        subtitle={members.map((profile) => profile.name).join(", ") || null}
        guardBack={backToRooms}
        {...(backToRooms ? { onBack: onClose } : { onBackToList: onClose })}
        actions={[
          {
            accessibilityLabel: m(msg("Room details")),
            icon: "person.2",
            disabled: room === null,
            onPress: () => setShowDetails(true),
          },
        ]}
        refresh={{ accessibilityLabel: m(msg("Refresh")), onPress: pull.onRefresh }}
      />
      <ScreenContent surface="screen">
        <KeyboardAvoidingView
          automaticOffset
          behavior="padding"
          keyboardVerticalOffset={-bottomInset}
          className="flex-1"
        >
          <ScreenScrollView
            ref={feed}
            className="flex-1"
            // scrollToEnd ignores the native bar inset, so the content clears the bar itself.
            contentInsetAdjustmentBehavior="never"
            scrollIndicatorInsets={{ top: barOverlap }}
            contentContainerClassName="grow px-4"
            contentContainerStyle={{ paddingTop: barOverlap + 16 }}
            keyboardDismissMode="interactive"
            keyboardShouldPersistTaps="handled"
            // Layout scrolls the feed too, so only the reader's own scrolling changes this.
            onScrollBeginDrag={() => {
              following.current = false;
            }}
            onScrollEndDrag={({ nativeEvent }) => trackEnd(nativeEvent)}
            onMomentumScrollEnd={({ nativeEvent }) => trackEnd(nativeEvent)}
            onScrollToTop={() => {
              following.current = false;
            }}
            onContentSizeChange={() => {
              if (following.current) feed.current?.scrollToEnd({ animated: false });
            }}
            onLayout={() => {
              if (following.current) feed.current?.scrollToEnd({ animated: false });
            }}
            refreshControl={
              <RefreshControl
                refreshing={pull.refreshing}
                onRefresh={pull.onRefresh}
                progressViewOffset={barOverlap}
              />
            }
          >
            {loading ? (
              <View className="grow items-center justify-center">
                <AppActivityIndicator colorClassName="accent-icon" />
              </View>
            ) : detail._tag === "Failure" || history._tag === "Failure" ? (
              <View className="grow justify-center">
                <EmptyState
                  variant="plain"
                  title={m(msg("Rooms"))}
                  detail={
                    detail._tag === "Failure"
                      ? m(msg("Room unavailable. Refresh to retry."))
                      : m(msg("History unavailable. Refresh to retry."))
                  }
                  actionLabel={m(msg("Refresh"))}
                  onAction={pull.onRefresh}
                />
              </View>
            ) : messages.length === 0 ? (
              <View className="grow justify-center">
                <EmptyState
                  variant="plain"
                  title={room?.title ?? m(msg("Rooms"))}
                  detail={
                    view.mentionsEnabled
                      ? m(msg("Send a message to all agents, or @mention specific agents."))
                      : m(msg("Private text rooms. Messages do not run agents."))
                  }
                />
              </View>
            ) : (
              <>
                {hasPrevious ? (
                  <View className="items-center pb-4">
                    <Button
                      tone="text"
                      size="compact"
                      label={m(msg("First messages"))}
                      onPress={() => {
                        following.current = false;
                        controller.messages(0);
                        feed.current?.scrollTo({ y: 0, animated: false });
                      }}
                    />
                  </View>
                ) : null}
                {messages.map((message, index) => (
                  <RoomMessageRow
                    key={message.id}
                    environmentId={environmentId}
                    controller={controller}
                    message={message}
                    messages={messages}
                    previousId={messages[index - 1]?.id}
                    markdownStyles={markdownStyles}
                    time={formatTime(message.createdAt)}
                    canReply={permitted && !busy && room?.archivedAt === null}
                    onReply={() => {
                      controller.setParent(message.id);
                      input.current?.focus();
                    }}
                  />
                ))}
                {history._tag === "Success" && history.value.hasMore ? (
                  <View className="items-center pb-4">
                    <Button
                      tone="text"
                      size="compact"
                      label={m(msg("Next messages"))}
                      onPress={() => {
                        following.current = false;
                        controller.messages(history.value.next);
                        feed.current?.scrollTo({ y: 0, animated: false });
                      }}
                    />
                  </View>
                ) : null}
              </>
            )}
          </ScreenScrollView>
          {error ? (
            <View className="px-4 pt-2">
              <ErrorBanner message={m(msg("Room request failed. Refresh and retry."))} />
            </View>
          ) : null}
          {room?.archivedAt ? (
            <View
              className="px-4 pt-2"
              style={{ paddingBottom: bottomInset + COMPOSER_BOTTOM_GUTTER }}
            >
              <Button
                fullWidth
                label={m(msg("Reopen room"))}
                disabled={busy || !permitted}
                onPress={() => void controller.archive()}
              />
            </View>
          ) : (
            <RoomComposer environmentId={environmentId} input={input} />
          )}
        </KeyboardAvoidingView>
      </ScreenContent>
    </>
  );
}
