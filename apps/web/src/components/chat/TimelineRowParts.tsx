import type { MarkdownExtensions } from "~/markdown/wordsHast";
import { useMessages } from "gt-react";
import { createContext, type ReactNode } from "react";
import { cn } from "~/lib/utils";
import { type TimestampFormat } from "@linecamp/contracts/settings";
import { formatChatTimestampTooltip, formatDayAwareTimestamp } from "../../timestampFormat";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export const MESSAGE_HEADING_LEVEL = 3;

export const USER_MESSAGE_MARKDOWN: MarkdownExtensions = {
  userMessage: true,
  leadingWhitespace: true,
};
export const USER_MESSAGE_MARKDOWN_CLASS_NAME = "text-message-foreground user-message-markdown";

export const USER_MESSAGE_BUBBLE_CLASS_NAME =
  "relative min-w-0 max-w-[80%] rounded-2xl text-message-foreground";
// An open tooltip sets aria-describedby on its trigger; hovering its portaled popup ends group-hover.
export const MESSAGE_ACTIONS_REVEAL_CLASS_NAME =
  "items-center text-xs tabular-nums opacity-0 transition-opacity duration-200 pointer-coarse:opacity-100 focus-within:opacity-100 group-hover:opacity-100 has-[[aria-describedby]]:opacity-100";

/** How headings name the thread owner's messages. Unset, the reader is the owner: "You". */
export const OwnerMessageAuthorContext = createContext<string | undefined>(undefined);

/** True where the timeline shows a captain, whose sent messages are its replies and act like them. */
export const CaptainTimelineContext = createContext(false);

export function MessageAuthorHeading({ children }: { children: string }) {
  return <h3 className="sr-only select-none">{children}</h3>;
}

export function TimelineRowTimestamp({
  createdAt,
  timestampFormat,
  className,
  alwaysVisible = false,
}: {
  createdAt: string;
  timestampFormat: TimestampFormat;
  className?: string;
  alwaysVisible?: boolean;
}) {
  const m = useMessages();
  return (
    <SharedTooltipTrigger
      holdPositionOnExit={!alwaysVisible}
      render={
        <span
          className={cn(
            "pointer-events-none absolute me-1 shrink-0 whitespace-nowrap rounded-md text-muted-foreground text-xs tabular-nums opacity-0 group-hover/timeline-row:pointer-events-auto group-hover/timeline-row:static group-hover/timeline-row:opacity-100 group-focus-within/timeline-row:pointer-events-auto group-focus-within/timeline-row:static group-focus-within/timeline-row:opacity-100",
            alwaysVisible && "pointer-events-auto static opacity-100",
            className,
          )}
        />
      }
      label={formatChatTimestampTooltip(createdAt, timestampFormat, m)}
    >
      {formatDayAwareTimestamp(createdAt, timestampFormat, undefined, undefined, m)}
    </SharedTooltipTrigger>
  );
}

export function ActivityShimmerOverlay({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      aria-hidden
      className="live-activity-focus pointer-events-none absolute inset-y-0 select-none"
    >
      <span className="live-activity-focus-counter block">
        <span className={cn("live-activity-focus-aligned block text-foreground", className)}>
          {children}
        </span>
      </span>
    </span>
  );
}
