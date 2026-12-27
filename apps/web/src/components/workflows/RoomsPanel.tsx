import { useMediaQuery } from "../../hooks/useMediaQuery";
import { useClientSettings, useEnvironmentSettings } from "../../hooks/useSettings";
import {
  useHasSoftwareKeyboard,
  useSoftwareKeyboardOpen,
} from "../../hooks/useSoftwareKeyboardOpen";
import { composerSubmissionIntentForKey } from "../../composer-logic";
import { OwnerClaimPrompt } from "./OwnerAccessPanel";
import { AgentThreadButton } from "./AgentThreadButton";
import { LiveAgentControls, LiveAgentLine } from "./LiveAgentLine";
import { RoomAgentSetup } from "./RoomAgentSetup";
import { RoomHandoffLimit, RoomHandoffLine } from "./RoomHandoffs";
import { RoomTaskCard, RoomTaskProject, RoomThreadLink } from "./RoomTasks";
import { Link } from "@tanstack/react-router";
import { AgentAssignmentsPanel, AssignmentRow } from "./AgentAssignmentsPanel";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import { liveDeliveryLabel } from "@linecamp/client-runtime/live-agents";
import { roomReplyPreview } from "@linecamp/client-runtime/rooms";
import { msg, useMessages } from "gt-react";
import { serverEnvironment } from "../../state/server";
import { cn, randomUUID } from "../../lib/utils";
import { Button } from "../ui/button";
import { ReplyIcon, MessageSquareIcon, Settings2Icon, XIcon } from "lucide-react";
import ChatMarkdown from "../ChatMarkdown";
import { assignmentStatusLabel } from "@linecamp/client-runtime/verified-tasks";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { isElectron } from "../../env";
import {
  MESSAGE_HEADING_LEVEL,
  USER_MESSAGE_MARKDOWN,
  USER_MESSAGE_MARKDOWN_CLASS_NAME,
  MessageAuthorHeading,
  USER_MESSAGE_BUBBLE_CLASS_NAME,
  MESSAGE_ACTIONS_REVEAL_CLASS_NAME,
  TimelineRowTimestamp,
} from "../chat/TimelineRowParts";
import { ComposerPrimaryActions } from "../chat/ComposerPrimaryActions";
import {
  COMPOSER_PROMPT_TYPOGRAPHY_CLASS_NAME,
  COMPOSER_COLLAPSED_ROW_CLASS_NAME,
  COMPOSER_COLLAPSED_PROMPT_CLASS_NAME,
  COMPOSER_COLLAPSED_SEND_CLASS_NAME,
  composerMainSurfaceClassName,
  ComposerSurface,
} from "../chat/ComposerSurface";

export function RoomsPanel({
  environmentId,
  roomId = null,
  creationOpen = false,
  onCreate,
  onClose,
  offerOwnerSetup = false,
}: {
  readonly environmentId: EnvironmentId;
  /** Off where the page already shows the owner setup. */
  readonly offerOwnerSetup?: boolean;
  readonly roomId?: string | null;
  readonly creationOpen?: boolean;
  readonly onCreate?: () => void;
  readonly onClose?: () => void;
}) {
  const m = useMessages();
  const registry = useContext(RegistryContext);
  const controller = serverEnvironment.roomController(registry, environmentId, randomUUID);
  const { selected, busy, access } = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
  );
  const permitted = useAtomValue(serverEnvironment.roomsCreate.permissionAtom(environmentId));
  // oxlint-disable-next-line linecamp/no-unreasoned-state-sync -- The URL selects the room in the shared external controller.
  useEffect(() => {
    if (!creationOpen && access === "allowed" && !busy && selected !== roomId)
      controller.open(roomId);
  }, [controller, roomId, selected, access, busy, creationOpen]);
  const refresh = () => {
    serverEnvironment.refreshRoomAccess(registry, environmentId);
    void controller.refresh();
  };
  if (access !== "allowed") {
    const waiting = (
      <>
        <p>
          {access === "denied"
            ? m(
                msg(
                  "This device needs workspace access. Ask an owner to grant Controller or Viewer access.",
                ),
              )
            : m(msg("Checking workspace access…"))}
        </p>
        <Button variant="outline" onClick={refresh}>
          {m(msg("Refresh"))}
        </Button>
      </>
    );
    return (
      <div className="flex h-full min-h-0 flex-col">
        {roomId ? (
          <WorkspacePageHeader electron={isElectron} className="border-b">
            <h1 className="text-sm font-medium">{m(msg("Rooms"))}</h1>
          </WorkspacePageHeader>
        ) : null}
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-sm text-muted-foreground">
          {access === "denied" && offerOwnerSetup ? (
            <OwnerClaimPrompt environmentId={environmentId} onClaimed={refresh}>
              {waiting}
            </OwnerClaimPrompt>
          ) : (
            waiting
          )}
        </div>
      </div>
    );
  }
  if (roomId && selected === roomId)
    return (
      <RoomConversation
        key={roomId}
        environmentId={environmentId}
        roomId={roomId}
        onClose={onClose}
      />
    );
  return (
    <div className="flex h-full min-h-0 flex-col">
      {roomId ? (
        <WorkspacePageHeader electron={isElectron} className="border-b">
          <h1 className="text-sm font-medium">{m(msg("Rooms"))}</h1>
        </WorkspacePageHeader>
      ) : null}
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 px-6 text-center">
        <MessageSquareIcon className="size-8 text-muted-foreground" />
        <h2 className="text-lg font-medium">{m(msg("Rooms"))}</h2>
        <p className="max-w-sm text-sm text-muted-foreground">
          {roomId
            ? m(msg("Loading room…"))
            : m(
                msg("Choose a room from the sidebar, or create one to bring your agents together."),
              )}
        </p>
        {!roomId && onCreate ? (
          <Button disabled={!permitted || busy} onClick={onCreate}>
            {m(msg("Create room"))}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
function RoomConversation({
  environmentId,
  roomId,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly roomId: string;
  readonly onClose?: (() => void) | undefined;
}) {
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
  const settings = useEnvironmentSettings(environmentId);
  const sendShortcut = useClientSettings((client) => client.sendShortcut);
  const isSoftwareKeyboardOpen = useSoftwareKeyboardOpen();
  const hasSoftwareKeyboard = useHasSoftwareKeyboard();
  const permitted = useAtomValue(serverEnvironment.roomsPost.permissionAtom(environmentId));
  const canChangeMember = useAtomValue(
    serverEnvironment.roomsSetMember.permissionAtom(environmentId),
  );
  const [detailsOpen, setDetailsOpen] = useState(false);
  const historyViewport = useRef<HTMLDivElement>(null);
  const followHistory = useRef(true);
  const lastMessageId = history._tag === "Success" ? history.value.messages.at(-1)?.id : undefined;
  // oxlint-disable-next-line linecamp/no-unreasoned-state-sync -- Keep the conversation viewport following new messages until the reader scrolls away.
  useEffect(() => {
    const viewport = historyViewport.current;
    if (lastMessageId && viewport && followHistory.current)
      viewport.scrollTop = viewport.scrollHeight;
  }, [lastMessageId]);
  const composer = useRef<HTMLTextAreaElement>(null);
  const isMobileViewport = useMediaQuery("max-sm");
  const [composerFocused, setComposerFocused] = useState(false);
  const composerCollapsed =
    isMobileViewport && !composerFocused && !text.includes("\n") && parentId === null;
  const expandComposer = () => {
    setComposerFocused(true);
    requestAnimationFrame(() => composer.current?.focus());
  };
  const candidates = permitted ? controller.mentionCandidates() : [];
  const suggestion = permitted ? controller.offeredSuggestion() : null;
  const syncCaret = () => {
    requestAnimationFrame(() => {
      composer.current?.focus();
      const caret = controller.getSnapshot().caret;
      composer.current?.setSelectionRange(caret, caret);
    });
  };
  const send = async () => {
    // The field is disabled while the message is on its way, which takes the focus away.
    const focused = document.activeElement === composer.current;
    await controller.post();
    if (focused) syncCaret();
  };
  const setText = (value: string) => controller.setText(value);
  const setParentId = (value: string | null) => controller.setParent(value);
  const setAfter = (value: number) => controller.messages(value);
  const refresh = () => void controller.refresh();
  const members =
    detail._tag === "Success" && profiles._tag === "Success"
      ? profiles.value.filter((profile) => detail.value.memberIds.includes(profile.id))
      : [];
  const onlyLiveAgents = members.length > 0 && members.every((profile) => profile.live);
  const blockers =
    history._tag === "Success"
      ? history.value.messages.flatMap((message) => {
          const assignment = message.agentRequest ?? message.assignment;
          return assignment && (assignment.status === "waiting" || assignment.status === "paused")
            ? [assignment]
            : [];
        })
      : [];
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-background">
      <WorkspacePageHeader electron={isElectron} className="bg-background">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <MessageSquareIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <h1 className="truncate text-sm font-medium">
            {detail._tag === "Success" ? detail.value.room.title : m(msg("Loading room…"))}
          </h1>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={m(msg("Details"))}
            aria-expanded={detailsOpen}
            onClick={() => setDetailsOpen(!detailsOpen)}
          >
            <Settings2Icon className="size-4" />
          </Button>
          {onClose ? (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={m(msg("Close room"))}
              onClick={onClose}
            >
              <XIcon className="size-4" />
            </Button>
          ) : null}
        </div>
      </WorkspacePageHeader>
      {error ? (
        <p className="shrink-0 px-4 py-2 text-sm text-destructive" role="alert">
          {m(msg("Room request failed. Refresh and retry."))}
          <Button variant="ghost" size="sm" onClick={refresh}>
            {m(msg("Refresh"))}
          </Button>
        </p>
      ) : null}
      {detail._tag === "Success" ? (
        <>
          {!settings.workflowsEnabled && !onlyLiveAgents ? (
            <p role="status" className="shrink-0 border-b border-border/50 px-4 py-2 text-sm">
              {m(msg("Agents can't answer here while Workflows is off in Settings → Labs."))}
            </p>
          ) : null}
          {blockers.length > 0 ? (
            <div
              role="status"
              className="max-h-24 shrink-0 overflow-y-auto border-b border-border/50 px-4 py-2 text-sm"
            >
              {blockers.map((blocker) => (
                <Link
                  key={blocker.workflowRunId}
                  className="block text-primary underline underline-offset-4"
                  to="/workflows"
                  search={{ env: environmentId, run: blocker.workflowRunId }}
                >
                  {assignmentStatusLabel(blocker.status, m)} ·{" "}
                  {m(msg("Open task to review, resume or cancel"))}
                </Link>
              ))}
            </div>
          ) : null}
          {detailsOpen ? (
            <section
              aria-label={m(msg("Room details"))}
              className="max-h-[40%] shrink-0 space-y-4 overflow-y-auto border-b border-border/50 bg-muted/20 p-4 text-sm"
            >
              <Button variant="outline" size="sm" onClick={refresh}>
                {m(msg("Refresh"))}
              </Button>
              <RoomAgentSetup
                key={controller.getSnapshot().authorityGeneration}
                controller={controller}
                environmentId={environmentId}
                roomId={roomId}
              />
              <RoomTaskProject
                controller={controller}
                environmentId={environmentId}
                room={detail.value.room}
              />
              <RoomHandoffLimit
                controller={controller}
                environmentId={environmentId}
                room={detail.value.room}
              />
              <AgentAssignmentsPanel
                environmentId={environmentId}
                roomId={roomId}
                memberIds={detail.value.memberIds}
                archived={detail.value.room.archivedAt !== null}
              />
              <Button disabled={busy || !permitted} onClick={() => void controller.archive()}>
                {detail.value.room.archivedAt ? m(msg("Reopen room")) : m(msg("Archive room"))}
              </Button>
              <h4>{m(msg("Members"))}</h4>
              {profiles._tag === "Success" ? (
                profiles.value
                  .filter((profile) => detail.value.memberIds.includes(profile.id))
                  .map((profile) => {
                    const present = detail.value.memberIds.includes(profile.id);
                    return (
                      <div key={profile.id} className="flex flex-wrap items-center gap-3">
                        <span>{profile.name}</span>
                        {profile.live ? (
                          <LiveAgentLine environmentId={environmentId} profileId={profile.id} />
                        ) : null}
                        <AgentThreadButton environmentId={environmentId} profile={profile} />
                        {profile.live ? (
                          <LiveAgentControls
                            controller={controller}
                            environmentId={environmentId}
                            profileId={profile.id}
                          />
                        ) : null}
                        <Button
                          variant="outline"
                          disabled={!canChangeMember || !controller.canChangeMember(profile)}
                          onClick={() => void controller.member(profile)}
                        >
                          {present ? m(msg("Remove member")) : m(msg("Add member"))}
                        </Button>
                      </div>
                    );
                  })
              ) : (
                <p>{m(msg("Agents unavailable. Refresh to retry."))}</p>
              )}
            </section>
          ) : null}
          {detail.value.room.archivedAt ? (
            <p className="shrink-0 px-4 py-2 text-sm text-muted-foreground">
              {m(msg("Archived"))}
              <Button
                variant="ghost"
                size="sm"
                disabled={busy || !permitted}
                onClick={() => void controller.archive()}
              >
                {m(msg("Reopen room"))}
              </Button>
            </p>
          ) : null}
          <div
            ref={historyViewport}
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
            onScroll={(event) => {
              const node = event.currentTarget;
              followHistory.current = node.scrollHeight - node.scrollTop - node.clientHeight < 80;
            }}
          >
            <div className="chat-composer-lane py-6">
              <div className="chat-content-lane">
                {history._tag === "Success" ? (
                  <>
                    {history.value.messages.length === 0 ? (
                      <div className="py-12 text-center text-sm text-muted-foreground">
                        {m(msg("Send a message to all agents, or @mention specific agents."))}
                      </div>
                    ) : null}
                    {history.value.messages.map((message) => (
                      <article className="group group/timeline-row min-w-0 pb-4" key={message.id}>
                        <div
                          className={
                            message.agentReply || message.assignment
                              ? "min-w-0 px-1 py-0.5"
                              : "flex flex-col items-end gap-1"
                          }
                        >
                          <div
                            className={
                              message.agentReply || message.assignment
                                ? "min-w-0 space-y-2"
                                : cn(USER_MESSAGE_BUBBLE_CLASS_NAME, "bg-message p-3")
                            }
                            data-user-message-bubble={
                              message.agentReply || message.assignment ? undefined : ""
                            }
                          >
                            <MessageAuthorHeading>
                              {message.agentReply?.profileName ??
                                message.assignment?.profileName ??
                                m(msg("Owner"))}
                            </MessageAuthorHeading>
                            {message.agentReply || message.assignment ? (
                              <p className="text-xs text-muted-foreground">
                                {message.agentReply?.profileName ?? message.assignment?.profileName}
                                {message.agentReply?.taskTitle && message.agentReply.threadId ? (
                                  <>
                                    {" · "}
                                    <RoomThreadLink
                                      environmentId={environmentId}
                                      linkedEnvironmentId={message.agentReply.environmentId}
                                      threadId={message.agentReply.threadId}
                                      className="text-primary underline-offset-4 hover:underline"
                                    >
                                      {message.agentReply.taskTitle}
                                    </RoomThreadLink>
                                  </>
                                ) : null}
                              </p>
                            ) : null}
                            {message.parentId ? (
                              <blockquote className="mb-2 line-clamp-2 border-l-2 border-primary/40 pl-3 text-sm text-muted-foreground">
                                {roomReplyPreview(history.value.messages, message.parentId)}
                              </blockquote>
                            ) : null}
                            {message.assignment ? (
                              <details className="min-w-0 text-sm text-muted-foreground">
                                <summary className="cursor-pointer py-1">
                                  {assignmentStatusLabel(
                                    message.assignment.verdict ?? message.assignment.status,
                                    m,
                                  )}
                                </summary>
                                <div className="py-2">
                                  <AssignmentRow
                                    environmentId={environmentId}
                                    receipt={{
                                      workflowRunId: message.assignment.workflowRunId,
                                      profile: { name: message.assignment.profileName },
                                      task: { outcome: message.text },
                                    }}
                                    status={message.assignment.verdict ?? message.assignment.status}
                                  />
                                </div>
                              </details>
                            ) : (
                              <ChatMarkdown
                                {...(message.agentReply
                                  ? {}
                                  : {
                                      className: USER_MESSAGE_MARKDOWN_CLASS_NAME,
                                      extensions: USER_MESSAGE_MARKDOWN,
                                    })}
                                text={message.text}
                                cwd={undefined}
                                environmentId={environmentId}
                                lineBreaks
                                headingLevelOffset={MESSAGE_HEADING_LEVEL}
                                parseRawHtml={false}
                              />
                            )}
                          </div>
                          {message.agentRequest?.recipients.map((recipient) =>
                            recipient.task ? (
                              <RoomTaskCard
                                key={recipient.profileId}
                                environmentId={environmentId}
                                agentName={recipient.profileName}
                                task={recipient.task}
                              />
                            ) : (
                              <details
                                key={recipient.profileId}
                                className="w-full min-w-0 text-sm text-muted-foreground"
                              >
                                <summary className="cursor-pointer py-1">
                                  {recipient.profileName} ·{" "}
                                  {assignmentStatusLabel(message.agentRequest!.status, m)}
                                </summary>
                                <div className="space-y-2 py-2">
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
                                    <RoomThreadLink
                                      environmentId={environmentId}
                                      linkedEnvironmentId={recipient.environmentId}
                                      threadId={recipient.threadId}
                                    >
                                      {m(msg("Open agent thread"))}
                                    </RoomThreadLink>
                                  ) : null}
                                </div>
                              </details>
                            ),
                          )}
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
                              <p
                                key={request.profileId}
                                className="w-full py-1 text-sm text-muted-foreground"
                              >
                                {request.profileName} · {label}
                              </p>
                            );
                          })}
                          <RoomHandoffLine
                            controller={controller}
                            message={message}
                            disabled={busy || !permitted || detail.value.room.archivedAt !== null}
                          />
                          <div
                            className={cn(
                              "flex min-h-7 gap-1",
                              MESSAGE_ACTIONS_REVEAL_CLASS_NAME,
                              message.agentReply || message.assignment
                                ? "justify-start"
                                : "w-full max-w-[80%] justify-end pe-1",
                            )}
                          >
                            <TimelineRowTimestamp
                              createdAt={message.createdAt}
                              timestampFormat={settings.timestampFormat}
                            />
                            <Button
                              variant="ghost"
                              size="icon-xs"
                              aria-label={m(msg("Reply"))}
                              title={m(msg("Reply"))}
                              disabled={busy || !permitted || detail.value.room.archivedAt !== null}
                              onClick={() => {
                                setParentId(message.id);
                                expandComposer();
                              }}
                            >
                              <ReplyIcon className="size-3.5" />
                            </Button>
                          </div>
                        </div>
                      </article>
                    ))}
                    {(history.value.hasPrevious ?? after > 0) ? (
                      <Button variant="ghost" size="sm" onClick={() => setAfter(0)}>
                        {m(msg("First messages"))}
                      </Button>
                    ) : null}
                    {history.value.hasMore ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setAfter(history.value.next)}
                      >
                        {m(msg("Next messages"))}
                      </Button>
                    ) : null}
                  </>
                ) : (
                  <p>{m(msg("History unavailable. Refresh to retry."))}</p>
                )}
              </div>
            </div>
          </div>
          <div className="chat-composer-lane shrink-0 pt-1.5 pb-4 sm:pt-2">
            {controller.mentionShortcuts().length > 0 ? (
              <div
                className="mx-auto mb-2 flex w-full max-w-(--chat-content-max-width) gap-1.5 overflow-x-auto"
                aria-label={m(msg("Room members"))}
              >
                {controller.mentionShortcuts().map((profile) => (
                  <Button
                    key={profile.id}
                    variant="ghost"
                    size="sm"
                    className="shrink-0"
                    disabled={busy || !permitted || detail.value.room.archivedAt !== null}
                    onPointerDown={(event) => event.preventDefault()}
                    onClick={() => {
                      controller.insertMention(profile.id);
                      expandComposer();
                      syncCaret();
                    }}
                  >
                    @{profile.name}
                  </Button>
                ))}
              </div>
            ) : null}

            <ComposerSurface.Shell
              onFocusCapture={() => {
                if (!composerCollapsed) setComposerFocused(true);
              }}
              onBlurCapture={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget)) setComposerFocused(false);
              }}
            >
              <ComposerSurface.Host>
                <div
                  className={composerMainSurfaceClassName()}
                  data-chat-composer-mobile-collapsed={composerCollapsed ? "true" : "false"}
                >
                  {composerCollapsed ? (
                    <div className={COMPOSER_COLLAPSED_ROW_CLASS_NAME}>
                      <button
                        type="button"
                        className={cn(
                          COMPOSER_COLLAPSED_PROMPT_CLASS_NAME,
                          text.trim() ? "text-foreground" : "text-placeholder",
                        )}
                        aria-label={m(msg("Expand composer"))}
                        disabled={busy || !permitted || detail.value.room.archivedAt !== null}
                        onPointerDown={(event) => event.preventDefault()}
                        onClick={expandComposer}
                      >
                        {text.trim() || suggestion || m(msg("Message"))}
                      </button>
                      <button
                        type="button"
                        className={COMPOSER_COLLAPSED_SEND_CLASS_NAME}
                        aria-label={
                          text.trim() ? m(msg("Submit message")) : m(msg("Expand composer"))
                        }
                        disabled={busy || !permitted || detail.value.room.archivedAt !== null}
                        onPointerDown={(event) => event.preventDefault()}
                        onClick={() => {
                          if (text.trim()) void controller.post();
                          else expandComposer();
                        }}
                      >
                        <svg
                          width="16"
                          height="16"
                          viewBox="0 0 16 16"
                          fill="none"
                          aria-hidden="true"
                        >
                          <path
                            d="M8 3L8 13M8 3L4 7M8 3L12 7"
                            stroke="currentColor"
                            strokeWidth="2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </svg>
                      </button>
                    </div>
                  ) : null}
                  {parentId ? (
                    <div className="mb-2 flex items-center gap-2 rounded-lg bg-muted/50 px-3 py-2 text-xs">
                      <p className="line-clamp-2 min-w-0 flex-1">
                        {m(msg("Replying to"))}:{" "}
                        {history._tag === "Success"
                          ? roomReplyPreview(history.value.messages, parentId)
                          : parentId}
                      </p>
                      <Button
                        variant="ghost"
                        size="xs"
                        disabled={busy}
                        onClick={() => setParentId(null)}
                      >
                        {m(msg("Cancel reply"))}
                      </Button>
                    </div>
                  ) : null}
                  {candidates.length ? (
                    <div
                      className="absolute bottom-full left-0 z-20 mb-2 flex max-h-56 max-w-full flex-col overflow-auto rounded-xl border bg-popover p-2 shadow-lg"
                      role="listbox"
                      aria-label={m(msg("Room members"))}
                    >
                      {candidates.map((profile, index) => (
                        <Button
                          key={profile.id}
                          role="option"
                          aria-selected={index === controller.getSnapshot().mentionIndex}
                          variant={
                            index === controller.getSnapshot().mentionIndex ? "secondary" : "ghost"
                          }
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => {
                            controller.selectMention(profile.id);
                            syncCaret();
                          }}
                        >
                          @{profile.name}
                        </Button>
                      ))}
                    </div>
                  ) : null}
                  <div
                    className={cn(
                      "relative px-4 pt-3.5 pb-2 sm:pt-4",
                      composerCollapsed && "hidden",
                    )}
                  >
                    <textarea
                      rows={1}
                      className={cn(
                        "field-sizing-content block min-h-11 max-sm:pointer-coarse:min-h-13 max-h-64 w-full resize-none bg-transparent p-0 leading-6 text-foreground outline-none placeholder:text-placeholder",
                        COMPOSER_PROMPT_TYPOGRAPHY_CLASS_NAME,
                      )}
                      ref={composer}
                      placeholder={suggestion ?? m(msg("Message"))}
                      onSelect={(event) => controller.setCaret(event.currentTarget.selectionStart)}
                      onKeyDown={(event) => {
                        if (!permitted) return;
                        if (
                          controller.composerKey({
                            key: event.key,
                            shiftKey: event.shiftKey,
                            altKey: event.altKey,
                            metaKey: event.metaKey,
                            ctrlKey: event.ctrlKey,
                            isComposing: event.nativeEvent.isComposing,
                            keyCode: event.keyCode,
                          })
                        ) {
                          event.preventDefault();
                          if (event.key === "Tab" || event.key === "Enter") syncCaret();
                          return;
                        }
                        const intent = composerSubmissionIntentForKey({
                          event: {
                            type: event.type,
                            key: event.key,
                            code: event.code,
                            shiftKey: event.shiftKey,
                            altKey: event.altKey,
                            metaKey: event.metaKey,
                            ctrlKey: event.ctrlKey,
                            isComposing: event.nativeEvent.isComposing,
                            keyCode: event.keyCode,
                            repeat: event.repeat,
                          },
                          // A room has no turn to steer or thread to open, so only plain sending applies.
                          keybindings: [],
                          context: {},
                          isSoftwareKeyboardOpen,
                          hasSoftwareKeyboard,
                          isDraftThread: false,
                          sendShortcut,
                          prompt: text,
                        });
                        if (intent === null) return;
                        event.preventDefault();
                        if (text.trim()) void send();
                      }}
                      aria-label={m(msg("Message"))}
                      value={text}
                      maxLength={16000}
                      disabled={busy || !permitted || detail.value.room.archivedAt !== null}
                      onChange={(e) => setText(e.target.value)}
                    />
                  </div>
                  <div
                    className={cn(
                      "flex items-center justify-between gap-2 px-2 pb-2",
                      composerCollapsed ? "h-7.5" : "min-h-11",
                    )}
                  >
                    {composerCollapsed ? (
                      <button
                        type="button"
                        className="min-w-0 truncate text-sm text-muted-foreground hover:text-foreground"
                        onPointerDown={(event) => event.preventDefault()}
                        onClick={() => setDetailsOpen(!detailsOpen)}
                        aria-label={m(msg("Room members"))}
                      >
                        {profiles._tag === "Success"
                          ? profiles.value
                              .filter((profile) => detail.value.memberIds.includes(profile.id))
                              .map((profile) => profile.name)
                              .join(" · ") || m(msg("No agents yet"))
                          : m(msg("Details"))}
                      </button>
                    ) : (
                      <>
                        <div className="min-w-0 text-xs text-muted-foreground">
                          {suggestion !== null ? (
                            <Button
                              variant="ghost"
                              disabled={!permitted}
                              aria-label={m(msg("Use suggested prompt"))}
                              onClick={() => {
                                controller.acceptSuggestion();
                                syncCaret();
                              }}
                            >
                              <span className="truncate">{suggestion}</span>{" "}
                              <span className="pointer-coarse:hidden">{m(msg("Tab"))}</span>
                            </Button>
                          ) : null}
                        </div>
                        <ComposerPrimaryActions
                          compact={false}
                          canOperateThread={permitted && detail.value.room.archivedAt === null}
                          pendingAction={null}
                          isRunning={false}
                          canInterrupt={false}
                          isSendBusy={busy}
                          sendDisabledReason={null}
                          isEnvironmentUnavailable={false}
                          isPreparingWorktree={false}
                          hasSendableContent={Boolean(text.trim())}
                          preserveComposerFocusOnPointerDown
                          onSubmitMessage={(event) => {
                            event.preventDefault();
                            void send();
                          }}
                          onPreviousPendingQuestion={() => {}}
                          onInterrupt={() => {}}
                        />
                      </>
                    )}
                  </div>
                </div>
              </ComposerSurface.Host>
            </ComposerSurface.Shell>
          </div>
        </>
      ) : (
        <div className="p-6 text-sm text-muted-foreground">
          <p>
            {detail._tag === "Failure"
              ? m(msg("Room unavailable. Refresh to retry."))
              : m(msg("Loading room…"))}
          </p>
          <Button variant="outline" onClick={refresh}>
            {m(msg("Refresh"))}
          </Button>
        </div>
      )}
    </div>
  );
}
