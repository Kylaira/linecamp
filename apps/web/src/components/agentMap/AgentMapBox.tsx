import { useAtomValue } from "@effect/atom-react";
import {
  AGENT_MAP_STATUS_LABELS,
  type AgentMapBox as AgentMapBoxLayout,
  type AgentMapTone,
} from "@linecamp/client-runtime/state/agent-map";
import type { EnvironmentThreadShell } from "@linecamp/client-runtime/state/shell";
import { resolveSubagentMetadata } from "@linecamp/client-runtime/state/subagent-display";
import { formatModelSelectionEffort } from "@linecamp/client-runtime/state/thread-execution";
import { canMarkThreadUnread } from "@linecamp/client-runtime/state/thread-selection";
import type { EnvironmentId, ThreadId } from "@linecamp/contracts/baseSchemas";
import type { ServerProvider } from "@linecamp/contracts/server";
import { Link, useNavigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import {
  CheckIcon,
  CircleAlertIcon,
  CircleDashedIcon,
  PlayIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useState } from "react";

import { useMarkThreadVisited, useThreadActions } from "../../hooks/useThreadActions";
import { cn } from "../../lib/utils";
import { childThreadApprovalsAtom, environmentThreadDetails } from "../../state/threads";
import { buildThreadRouteParams } from "../../threadRoutes";
import { ChildApproval } from "../chat/ChildThreadApprovals";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { RelativeTime } from "../RelativeTime";
import { WorkingDuration } from "../sidebar/SidebarThreadRow";
import { Button, InlineButton } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { AgentMapFilesButton } from "./AgentMapFiles";

export const AGENT_MAP_TONE_STYLES: Record<
  AgentMapTone,
  { readonly box: string; readonly text: string; readonly edge: string }
> = {
  working: {
    box: "border-sky-500/45 bg-sky-500/6",
    text: "text-sky-600 dark:text-sky-300/90",
    edge: "stroke-sky-500/55",
  },
  attention: {
    box: "border-amber-500/60 bg-amber-500/8",
    text: "text-amber-600 dark:text-amber-300/90",
    edge: "stroke-amber-500/80",
  },
  review: {
    box: "border-emerald-500/50 bg-emerald-500/7",
    text: "text-emerald-600 dark:text-emerald-300/90",
    edge: "stroke-emerald-500/65",
  },
  failed: {
    box: "border-red-500/55 bg-red-500/7",
    text: "text-red-600 dark:text-red-300/90",
    edge: "stroke-red-500/65",
  },
  idle: {
    box: "border-border bg-card",
    text: "text-muted-foreground",
    edge: "stroke-muted-foreground/35",
  },
};

const TONE_ICONS = {
  working: PlayIcon,
  attention: CircleAlertIcon,
  review: CheckIcon,
  failed: TriangleAlertIcon,
  idle: CircleDashedIcon,
};

function ApprovalList({ thread }: { thread: EnvironmentThreadShell }) {
  const gt = useGT();
  const navigate = useNavigate();
  const ref = { environmentId: thread.environmentId, threadId: thread.id };
  const own = useAtomValue(environmentThreadDetails.pendingRequestsAtom(ref))?.approvals ?? [];
  const fromChildren = useAtomValue(childThreadApprovalsAtom(ref));
  const entries = [
    ...own.map((approval) => ({ thread: ref, title: thread.title, approval })),
    ...fromChildren,
  ];
  const open = (threadId: ThreadId, environmentId?: EnvironmentId) =>
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams({
        environmentId: environmentId ?? thread.environmentId,
        threadId,
      }),
    });
  if (entries.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        {gt`Loading the request…`}{" "}
        <InlineButton onClick={() => open(thread.id)}>{gt`Open thread`}</InlineButton>
      </p>
    );
  }
  return (
    <div className="flex max-h-96 flex-col gap-2 overflow-auto">
      {entries.map((entry) => (
        <ChildApproval
          key={`${entry.thread.threadId}:${entry.approval.requestId}`}
          entry={entry}
          onOpenThread={open}
        />
      ))}
    </div>
  );
}

function ApprovalButton({ thread }: { thread: EnvironmentThreadShell }) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<Button size="compact" variant="outline" />}>
        {gt`Review request`}
      </PopoverTrigger>
      <PopoverPopup align="end" width="lg" padding="compact">
        {open ? <ApprovalList thread={thread} /> : null}
      </PopoverPopup>
    </Popover>
  );
}

export function AgentMapBox({
  box,
  wide,
  projectTitle,
  provider,
}: {
  box: AgentMapBoxLayout<EnvironmentThreadShell>;
  wide: boolean;
  projectTitle: string | null;
  provider: ServerProvider | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const markVisited = useMarkThreadVisited();
  const { markThreadUnread } = useThreadActions();
  const { node } = box;
  const { thread, tone, status } = node;
  const ref = { environmentId: thread.environmentId, threadId: thread.id };
  const styles = AGENT_MAP_TONE_STYLES[tone];
  const Icon = status === "done" ? CheckIcon : TONE_ICONS[tone];
  // The request's own card says what is asked; the button needs the room.
  const since = status === "approval" ? null : node.since;
  const { modelLabel } = resolveSubagentMetadata(
    { model: null, modelSelection: thread.modelSelection, provider },
    m,
  );
  const effort = provider
    ? formatModelSelectionEffort(thread.modelSelection, provider.models)
    : null;

  return (
    <article
      role="treeitem"
      aria-level={node.depth + 1}
      aria-selected={false}
      className={cn(
        "group absolute flex flex-col justify-center gap-0.5 rounded-xl border px-3.5",
        styles.box,
        node.depth === 0 && "border-2",
      )}
      style={{
        left: box.x,
        top: box.y,
        height: box.height,
        ...(wide ? { width: box.width } : { right: 0 }),
      }}
    >
      <Link
        to="/$environmentId/$threadId"
        params={buildThreadRouteParams(ref)}
        className={cn(
          "truncate text-sm font-medium outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset",
          node.depth === 0 && "font-semibold",
        )}
      >
        {thread.title}
      </Link>
      <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        {provider ? (
          <ProviderInstanceIcon
            driverKind={provider.driver}
            displayName={provider.displayName ?? provider.driver}
            accentColor={provider.accentColor}
            size="compact"
            badgeContent="none"
          />
        ) : null}
        <span className="truncate">
          {modelLabel}
          {effort ? ` · ${effort}` : ""}
        </span>
        {projectTitle ? <span className="ms-auto max-w-[45%] truncate">{projectTitle}</span> : null}
      </div>
      <div className={cn("flex h-7 min-w-0 items-center gap-1.5 text-xs", styles.text)}>
        <Icon aria-hidden className={cn("size-3 shrink-0", tone === "working" && "fill-current")} />
        <span className="truncate">
          {m(AGENT_MAP_STATUS_LABELS[status])}
          {since ? " · " : ""}
          {since === null ? null : tone === "working" ? (
            <WorkingDuration environmentId={thread.environmentId} startedAt={since} />
          ) : (
            <RelativeTime timestamp={since} />
          )}
        </span>
        <span className="relative z-10 ms-auto flex shrink-0 items-center gap-1">
          {status === "approval" ? (
            <ApprovalButton thread={thread} />
          ) : node.canMarkSeen ? (
            <Button
              size="compact"
              variant="outline"
              onClick={() => markVisited(ref, thread.updatedAt)}
            >
              {gt`Mark seen`}
            </Button>
          ) : tone === "idle" && canMarkThreadUnread(thread) ? (
            <span className="opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100">
              <InlineButton onClick={() => markThreadUnread(ref)}>{gt`Mark unread`}</InlineButton>
            </span>
          ) : null}
          <AgentMapFilesButton node={node} />
        </span>
      </div>
    </article>
  );
}
