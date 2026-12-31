import { toServerClock } from "@linecamp/client-runtime/clock";
import { errorDisplayMessage } from "@linecamp/client-runtime/errors";
import { formatRelativeTimeLabel } from "@linecamp/client-runtime/relative-time";
import {
  AGENT_MAP_STATUS_LABELS,
  type AgentMapBox as AgentMapBoxPlacement,
  type AgentMapNode,
} from "@linecamp/client-runtime/state/agent-map";
import { squashAtomCommandFailure } from "@linecamp/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@linecamp/client-runtime/state/shell";
import { resolveSubagentMetadata } from "@linecamp/client-runtime/state/subagent-display";
import { formatModelSelectionEffort } from "@linecamp/client-runtime/state/thread-execution";
import { canMarkThreadUnread } from "@linecamp/client-runtime/state/thread-selection";
import { scopeThreadRef } from "@linecamp/client-runtime/environment";
import type { ServerProvider } from "@linecamp/contracts/server";
import { StackActions, useNavigation } from "@react-navigation/native";
import { msg, useGT, useMessages } from "gt-react-native";
import { memo, useState } from "react";
import { Pressable, View } from "react-native";

import { ProviderIcon } from "../../components/ProviderIcon";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { Menu } from "../../components/ui/Menu";
import { cn } from "../../lib/cn";
import { readThreadShell, useServerConfigs } from "../../state/entities";
import { startOpeningEnvironmentThread, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { ThreadRowStatus, threadRowStatusLabel } from "../threads/thread-list-items";
import { AgentMapFilesSheet } from "./AgentMapFilesSheet";

export const AGENT_MAP_BOX_PADDING = 10;
export const AGENT_MAP_BOX_TITLE_GAP = 2;
export const AGENT_MAP_BOX_STATUS_GAP = 4;
/** The Mark seen pill's vertical padding, both sides together. */
export const AGENT_MAP_BOX_ACTION_PADDING = 8;

const IDLE_LOOK = {
  icon: "circle",
  className: "text-foreground-muted",
  iconTintClassName: "accent-foreground-muted",
} as const;
const SEEN_LOOK = { ...IDLE_LOOK, icon: "checkmark.circle" } as const;
const PLAN_LOOK = {
  icon: "list.bullet.indent",
  className: "text-adaptive-indigo-600-300",
  iconTintClassName: "accent-adaptive-indigo-600-300",
} as const;

function statusLook(status: AgentMapNode["status"]) {
  if (status === "plan") return PLAN_LOOK;
  if (status === "idle") return IDLE_LOOK;
  if (status === "done") return SEEN_LOOK;
  return (
    (status === "review"
      ? threadRowStatusLabel("ready", { goalActive: false, unread: true })
      : threadRowStatusLabel(status, { goalActive: false, unread: false })) ?? IDLE_LOOK
  );
}

export const AgentMapBox = memo(function AgentMapBox(props: {
  readonly box: AgentMapBoxPlacement<EnvironmentThreadShell>;
  readonly provider: ServerProvider | undefined;
  /** Shown when the thread works in another project than the thread that started it. */
  readonly projectTitle: string | null;
  /** The phone's clock to the minute; the box corrects it to its host's. */
  readonly nowMs: number;
}) {
  const { box, provider } = props;
  const { node } = box;
  const { thread, status, tone } = node;
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const visitThread = useAtomCommand(threadEnvironment.visit, { reportFailure: false });
  const markThreadUnread = useAtomCommand(threadEnvironment.markUnread, { reportFailure: false });

  const { modelLabel } = resolveSubagentMetadata(
    { model: null, modelSelection: thread.modelSelection, provider },
    m,
  );
  const effort = formatModelSelectionEffort(thread.modelSelection, provider?.models);
  const meta = [modelLabel, effort, props.projectTitle].filter(Boolean).join(" · ");
  const statusLabel = m(AGENT_MAP_STATUS_LABELS[status]);
  const ago =
    tone === "working" || node.since === null
      ? ""
      : formatRelativeTimeLabel(node.since, m, toServerClock(thread.environmentId, props.nowMs));
  const listsFiles =
    useServerConfigs().get(thread.environmentId)?.environment.capabilities.threadFileChanges ===
    true;
  const [showingFiles, setShowingFiles] = useState(false);
  const canMarkUnread = !node.canMarkSeen && canMarkThreadUnread(thread);

  const open = () => {
    startOpeningEnvironmentThread(thread.environmentId, thread.id);
    navigation.dispatch(
      StackActions.push("Thread", {
        environmentId: String(thread.environmentId),
        threadId: String(thread.id),
      }),
    );
  };
  const markSeen = () => {
    // The held row's time stops while a run streams; the host's latest is what was seen.
    const live = readThreadShell(scopeThreadRef(thread.environmentId, thread.id)) ?? thread;
    void visitThread({
      environmentId: thread.environmentId,
      input: { threadId: thread.id, visitedAt: live.updatedAt },
    });
  };
  const markUnread = () => {
    void markThreadUnread({
      environmentId: thread.environmentId,
      input: { threadId: thread.id },
    }).then((result) => {
      if (result._tag === "Success") return;
      const error = squashAtomCommandFailure(result);
      Dialog.alert(
        m(msg("Could not mark thread unread")),
        (error instanceof Error ? errorDisplayMessage(error, m) : null) ??
          m(msg("The thread could not be marked unread.")),
      );
    });
  };

  const accessibilityLabel = [thread.title, statusLabel, ago, meta].filter(Boolean).join(", ");
  const menuActions = [
    ...(listsFiles ? [{ id: "files", title: gt`Files changed`, image: "doc.text" }] : []),
    ...(node.canMarkSeen ? [{ id: "mark-seen", title: gt`Mark seen`, image: "checkmark" }] : []),
    ...(canMarkUnread
      ? [{ id: "mark-unread", title: gt`Mark unread`, image: "envelope.badge" }]
      : []),
  ];
  const runAction = (id: string) => {
    if (id === "files") setShowingFiles(true);
    if (id === "mark-seen") markSeen();
    if (id === "mark-unread") markUnread();
  };
  const card = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      // VoiceOver cannot focus the button inside the accessible box.
      accessibilityActions={menuActions.map((action) => ({
        name: action.id,
        label: action.title,
      }))}
      onAccessibilityAction={({ nativeEvent }) => runAction(nativeEvent.actionName)}
      className={cn(
        "flex-1 overflow-hidden rounded-2xl border border-border active:opacity-70",
        node.depth === 0 ? "bg-grouped-card" : "bg-card",
      )}
      style={{ padding: AGENT_MAP_BOX_PADDING }}
      onPress={open}
    >
      <Text
        textRole="footnote"
        className={cn("text-foreground", node.depth === 0 ? "font-lc-bold" : "font-lc-medium")}
        numberOfLines={1}
      >
        {thread.title}
      </Text>
      <View
        className="flex-row items-center gap-1.5"
        style={{ marginTop: AGENT_MAP_BOX_TITLE_GAP }}
      >
        {provider ? (
          <ProviderIcon provider={provider.driver} iconUrl={provider.iconUrl} size={12} />
        ) : null}
        <Text textRole="label" className="min-w-0 flex-1 text-foreground-muted" numberOfLines={1}>
          {meta}
        </Text>
      </View>
      <View
        className="flex-1 flex-row items-center gap-2"
        style={{ marginTop: AGENT_MAP_BOX_STATUS_GAP }}
      >
        <View className="min-w-0 flex-1 flex-row items-center gap-1 overflow-hidden">
          <ThreadRowStatus
            environmentId={thread.environmentId}
            selected={false}
            value={{
              kind: "run",
              label: { ...statusLook(status), label: AGENT_MAP_STATUS_LABELS[status] },
              timerStartedAt: tone === "working" ? node.since : null,
            }}
          />
          {ago ? (
            <Text textRole="label" className="shrink text-foreground-muted" numberOfLines={1}>
              {`· ${ago}`}
            </Text>
          ) : null}
        </View>
        {listsFiles ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Files changed`}
            className="active:opacity-60"
            hitSlop={10}
            onPress={() => setShowingFiles(true)}
          >
            <SymbolView
              name="doc.text"
              size={14}
              tintColorClassName="accent-foreground-muted"
              type="monochrome"
            />
          </Pressable>
        ) : null}
        {node.canMarkSeen ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Mark seen`}
            className="flex-row items-center gap-1 rounded-full border border-border bg-subtle-strong px-2.5 active:opacity-60"
            style={{ paddingVertical: AGENT_MAP_BOX_ACTION_PADDING / 2 }}
            hitSlop={10}
            onPress={markSeen}
          >
            <SymbolView
              name="checkmark"
              size={11}
              tintColorClassName="accent-foreground-muted"
              type="monochrome"
              weight="semibold"
            />
            <Text textRole="caption" className="font-lc-medium text-foreground-muted">
              {gt`Mark seen`}
            </Text>
          </Pressable>
        ) : null}
      </View>
    </Pressable>
  );

  return (
    <View
      style={{
        position: "absolute",
        left: box.x,
        top: box.y,
        width: box.width,
        height: box.height,
      }}
    >
      {menuActions.length === 0 ? (
        card
      ) : (
        <Menu
          accessibilityLabel={accessibilityLabel}
          actions={menuActions}
          style={{ flex: 1 }}
          shouldOpenOnLongPress
          onPressAction={({ nativeEvent }) => runAction(nativeEvent.event)}
        >
          {card}
        </Menu>
      )}
      {showingFiles ? (
        <AgentMapFilesSheet node={node} onClose={() => setShowingFiles(false)} />
      ) : null}
    </View>
  );
});
