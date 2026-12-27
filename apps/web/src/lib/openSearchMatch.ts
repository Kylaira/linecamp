import { scopedThreadKey, scopeThreadRef } from "@linecamp/client-runtime/environment";
import type { EnvironmentThreadSearchMatch } from "@linecamp/client-runtime/state/thread-search";
import type { useNavigate } from "@tanstack/react-router";

import { findForMessageMatch, openThreadFindOnQuery } from "../components/chat/threadFindStore";
import { openAssistantCitation } from "./assistantCitationNavigation";

/**
 * Shows what a search found in a thread that is already opening: a message with find on the word,
 * or, for something the agent did, the reply just before it. Find does not read tool calls.
 */
export function openSearchMatch(
  navigate: ReturnType<typeof useNavigate>,
  match: EnvironmentThreadSearchMatch,
  query: string,
): void {
  if (match.action === undefined) {
    openThreadFindOnQuery(
      scopedThreadKey(scopeThreadRef(match.environmentId, match.threadId)),
      findForMessageMatch(match, query),
    );
    return;
  }
  const { near } = match.action;
  if (near === undefined) return;
  // The thread's own navigation is in history already; this one only adds where to look.
  const reveal = ((options) =>
    navigate({ ...options, replace: true } as Parameters<typeof navigate>[0])) as typeof navigate;
  openAssistantCitation(
    reveal,
    {
      version: 1,
      environmentId: match.environmentId,
      threadId: match.threadId,
      messageId: near.messageId,
      text: near.text,
      start: 0,
      end: near.text.length,
      prefix: "",
      suffix: "",
    },
    null,
  );
}
