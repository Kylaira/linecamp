import { scopeThreadRef } from "@linecamp/client-runtime/environment";
import {
  leadFor,
  nextShownOrder,
  type EnvironmentThreadSearchMatch,
  type ShownOrder,
} from "@linecamp/client-runtime/state/thread-search";
import {
  hasThreadSearchFilters,
  matchInSearchScope,
  threadInSearchScope,
  threadSearchFilterScope,
  threadTitleInSearchScope,
  type ThreadSearchFilterChoice,
  type ThreadSearchFilterSources,
} from "@linecamp/client-runtime/state/thread-search-filters";
import {
  presentThreadShell,
  type EnvironmentThreadShell,
} from "@linecamp/client-runtime/state/shell";
import {
  foldSearchQuery,
  isMessageWordMatch,
  PALETTE_MESSAGE_LIMIT,
  pickedQuery,
  rankMessageMatches,
} from "@linecamp/shared/paletteSearch";
import type { EnvironmentId, ThreadId } from "@linecamp/contracts/baseSchemas";
import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import * as Atom from "effect/reactivity/Atom";
import { ArchiveIcon, MessageSquareIcon } from "lucide-react";
import { createContext, use, useState } from "react";
import { useGT, useMessages } from "gt-react";

import {
  applyProviderInstanceSettings,
  deriveProviderInstanceEntries,
  type ProviderInstanceEntry,
} from "../providerInstances";
import { readThreadShell, usePaletteThreadShells, useProjects } from "../state/entities";
import { useEnvironments } from "../state/environments";
import { environmentPresentations } from "../state/presentation";
import { primaryEnvironmentIdAtom } from "../state/primaryEnvironment";
import { useThreadSearch } from "../state/queries";
import { primaryServerProvidersAtom } from "../state/server";
import { threadEnvironment } from "../state/threads";
import { useStableCallback } from "../hooks/useStableCallback";
import { useThreadActions } from "../hooks/useThreadActions";
import { useArchivedThreadSnapshots } from "../lib/archivedThreadsState";
import { openSearchMatch } from "../lib/openSearchMatch";
import { useAtomCommand } from "../state/use-atom-command";
import { buildThreadRouteParams } from "../threadRoutes";
import { formatRelativeTimeLabel } from "@linecamp/client-runtime/relative-time";
import type { SidebarThreadSummary } from "../types";
import { buildThreadActionItems, ITEM_ICON_CLASS } from "./CommandPalette.logic";
import { toastManager } from "./ui/toast";
import { useEnvironmentLookups, useProjectLookups } from "./CommandPaletteLookups";
import { ThreadCommandSubtitle } from "./ThreadCommandSubtitle";
import {
  ThreadRowLeadingStatus,
  ThreadRowTrailingStatus,
  ThreadSearchPullRequestNumber,
} from "./ThreadStatusIndicators";
import { threadOpens } from "~/state/threadOpens";

// Nothing else is listed then, so there is room for every match a server sends.
const FILTERED_MESSAGE_LIMIT = 50;

type PaletteProviderEntry = Pick<
  ProviderInstanceEntry,
  "driverKind" | "displayName" | "acpRegistryAgentId" | "acpRegistryIconUrl"
> & { readonly inUse: boolean };

function sameProviderEntries(
  left: ReadonlyMap<string, PaletteProviderEntry>,
  right: ReadonlyMap<string, PaletteProviderEntry>,
): boolean {
  if (left.size !== right.size) return false;
  for (const [key, entry] of left) {
    const other = right.get(key);
    if (
      other === undefined ||
      other.driverKind !== entry.driverKind ||
      other.inUse !== entry.inUse ||
      other.displayName !== entry.displayName ||
      other.acpRegistryAgentId !== entry.acpRegistryAgentId ||
      other.acpRegistryIconUrl !== entry.acpRegistryIconUrl
    ) {
      return false;
    }
  }
  return true;
}

// Only what a thread row shows of its provider, so a status push that leaves those alone
// does not rebuild every row.
const providerEntryByEnvironmentAndInstanceIdAtom = Atom.make((get) => {
  const primaryEnvironmentId = get(primaryEnvironmentIdAtom);
  const providersByEnvironment = get(environmentPresentations.providersByEnvironmentAtom);
  const entries = new Map<string, PaletteProviderEntry>();
  for (const [environmentId, presentation] of get(environmentPresentations.presentationsAtom)) {
    const derived = deriveProviderInstanceEntries(
      providersByEnvironment.get(environmentId) ??
        (environmentId === primaryEnvironmentId ? get(primaryServerProvidersAtom) : []),
    );
    const serverConfig = presentation.serverConfig;
    for (const entry of serverConfig
      ? applyProviderInstanceSettings(derived, serverConfig.settings, null)
      : derived) {
      entries.set(`${environmentId}:${entry.instanceId}`, {
        driverKind: entry.driverKind,
        inUse: entry.enabled && entry.installed,
        displayName: entry.displayName,
        acpRegistryAgentId: entry.acpRegistryAgentId,
        acpRegistryIconUrl: entry.acpRegistryIconUrl,
      });
    }
  }
  return entries;
}).pipe(Atom.withEquality(sameProviderEntries), Atom.withLabel("command-palette:provider-entries"));

/** The drivers of the agents that are set up, on any environment. */
export function useSetUpDrivers(): ReadonlyArray<string> {
  const entries = useAtomValue(providerEntryByEnvironmentAndInstanceIdAtom);
  return [...entries.values()].flatMap((entry) => (entry.inUse ? [entry.driverKind] : []));
}

/** The driver of each provider instance, by `environmentId:instanceId`. */
export function useDriverByProviderInstance(): ReadonlyMap<string, string> {
  const entries = useAtomValue(providerEntryByEnvironmentAndInstanceIdAtom);
  return new Map([...entries].map(([key, entry]) => [key, entry.driverKind]));
}

/**
 * The query thread rows match a pull request number against. A context, so typing re-renders
 * only the number, not every thread row.
 */
export const CommandPaletteThreadQueryContext = createContext("");

function PaletteThreadPullRequestNumber({ thread }: { thread: SidebarThreadSummary }) {
  return (
    <ThreadSearchPullRequestNumber
      thread={thread}
      query={use(CommandPaletteThreadQueryContext)}
      settled={thread.settledOverride === "settled"}
    />
  );
}

function useConnectedThreadSearch(
  query: string,
  filters: ThreadSearchFilterChoice,
  sources: ThreadSearchFilterSources,
) {
  const { environments } = useEnvironments();
  const { projectEnvironmentLocationById } = useEnvironmentLookups();
  const environmentIds: ReadonlyArray<EnvironmentId> = environments
    .filter((environment) => environment.connection.phase === "connected")
    .map((environment) => environment.environmentId);
  // The palette matches environment names when there are several; older rows must match the same.
  const environmentLabels =
    environments.length > 1
      ? Object.fromEntries(
          environmentIds.flatMap((environmentId) => {
            const label = projectEnvironmentLocationById.get(environmentId)?.label;
            return label === undefined || label === null ? [] : [[environmentId, label]];
          }),
        )
      : undefined;
  return useThreadSearch(environmentIds, query, {
    ...threadSearchFilterScope(filters, sources, environmentIds),
    ...(environmentLabels === undefined ? {} : { environmentLabels }),
  });
}

const NO_ENVIRONMENTS: ReadonlyArray<EnvironmentId> = [];

/** Archived threads, read only while a search includes them. */
function useArchivedPaletteThreads(included: boolean): ReadonlyArray<EnvironmentThreadShell> {
  const { environments } = useEnvironments();
  const { snapshots } = useArchivedThreadSnapshots(
    included
      ? environments
          .filter((environment) => environment.connection.phase === "connected")
          .map((environment) => environment.environmentId)
      : NO_ENVIRONMENTS,
  );
  return snapshots.flatMap(({ environmentId, snapshot }) =>
    snapshot.threads.map((thread) => presentThreadShell(environmentId, thread)),
  );
}

type PaletteActiveThread = {
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
};

/**
 * Every visible thread as a palette item. Its own hook, so the rows are cached on the
 * threads alone and keep their identity while the query changes.
 */
function useThreadActionItems(input: {
  readonly archivedThreads: ReadonlyArray<EnvironmentThreadShell>;
  readonly activeThread: PaletteActiveThread | null;
  readonly runThread: (thread: SidebarThreadSummary) => Promise<void>;
}) {
  const { activeThread, runThread } = input;
  const messages = useMessages();
  const gt = useGT();
  const liveThreads = usePaletteThreadShells();
  const { archivedThreads } = input;
  const threads = archivedThreads.length === 0 ? liveThreads : [...liveThreads, ...archivedThreads];
  const { projectEnvironmentLocationById } = useEnvironmentLookups();
  const providerEntryByEnvironmentAndInstanceId = useAtomValue(
    providerEntryByEnvironmentAndInstanceIdAtom,
  );
  const { projectByKey, projectIconFallbacksByKey } = useProjectLookups();
  return buildThreadActionItems(
    {
      threads,
      includeArchived: archivedThreads.length > 0,
      ...(projectEnvironmentLocationById.size > 1
        ? {
            environmentLabelOf: (thread: (typeof threads)[number]) =>
              projectEnvironmentLocationById.get(thread.environmentId)?.label ?? null,
          }
        : {}),
      ...(activeThread ? { activeThread } : {}),
      projectByKey,
      icon: <MessageSquareIcon className={ITEM_ICON_CLASS} />,
      renderLeadingContent: (thread) => <ThreadRowLeadingStatus thread={thread} />,
      renderTrailingContent: (thread) => (
        <>
          <PaletteThreadPullRequestNumber thread={thread} />
          <ThreadRowTrailingStatus thread={thread} />
          {thread.archivedAt === null ? null : (
            <ArchiveIcon
              aria-label={gt`Archived`}
              className="size-3.5 shrink-0 text-muted-foreground/70"
            />
          )}
        </>
      ),
      renderDescription: (thread, { projectTitle }) => {
        const projectKey = `${thread.environmentId}:${thread.projectId}`;
        const modelInstanceId =
          thread.runtime?.providerInstanceId ?? thread.modelSelection.instanceId;
        const providerEntry =
          providerEntryByEnvironmentAndInstanceId.get(
            `${thread.environmentId}:${modelInstanceId}`,
          ) ?? null;
        return (
          <ThreadCommandSubtitle
            project={projectByKey.get(projectKey) ?? null}
            projectIconFallbacks={projectIconFallbacksByKey.get(projectKey) ?? []}
            projectTitle={projectTitle ?? null}
            environmentLabel={
              projectEnvironmentLocationById.get(thread.environmentId)?.label ??
              gt({ context: "machine location" })`Remote`
            }
            branch={thread.branch}
            worktreePath={thread.worktreePath}
            isCurrent={
              thread.id === activeThread?.id && thread.environmentId === activeThread.environmentId
            }
            driverKind={providerEntry?.driverKind ?? null}
            providerDisplayName={
              thread.runtime?.providerName ?? providerEntry?.displayName ?? modelInstanceId
            }
            acpRegistryAgentId={providerEntry?.acpRegistryAgentId}
            acpRegistryIconUrl={providerEntry?.acpRegistryIconUrl}
          />
        );
      },
      runThread,
    },
    messages,
  );
}

/**
 * Every visible thread as a palette item, plus, for a non-empty
 * `threadSearchQuery`, the threads whose messages match, best first.
 */
export function useCommandPaletteThreadItems(input: {
  readonly activeThread: PaletteActiveThread | null;
  readonly threadSearchQuery: string;
  readonly hasInteractedWithResults?: boolean;
  readonly filters: ThreadSearchFilterChoice;
}) {
  const { activeThread, threadSearchQuery, hasInteractedWithResults = false, filters } = input;
  const messages = useMessages();
  const navigate = useNavigate();
  const gt = useGT();
  const { unarchiveThread } = useThreadActions();
  const visitThread = useAtomCommand(threadEnvironment.visit, { reportFailure: false });
  // Ranking is relative to when the palette opened, so rows do not reorder as time passes.
  const [now] = useState(() => Date.now());
  const driverByInstance = useDriverByProviderInstance();
  const projects = useProjects();
  const filterSources: ThreadSearchFilterSources = { driverByInstance, projects, now };
  const isFiltered = hasThreadSearchFilters(filters);
  const archivedThreads = useArchivedPaletteThreads(filters.archived);
  const messageSearch = useConnectedThreadSearch(threadSearchQuery, filters, filterSources);
  // Rows already shown keep their places when a slower environment answers.
  const [shownOrder, setShownOrder] = useState<ShownOrder | null>(null);
  // Reads the query when picked, so the rows need not be rebuilt on every keystroke.
  const runThread = useStableCallback(async (thread: SidebarThreadSummary) => {
    if (thread.archivedAt !== null) {
      // An archived thread has no page of its own, so opening it brings it back.
      const result = await unarchiveThread(scopeThreadRef(thread.environmentId, thread.id), {
        navigate: true,
      });
      toastManager.add(
        result._tag === "Failure"
          ? { type: "error", title: gt`Failed to unarchive thread` }
          : { type: "success", title: gt`Unarchived to open it` },
      );
      return;
    }
    // A pick sends its open with the query, always, so the server records
    // it; the thread view then skips its own open. The open thread is no pick.
    const isOpen =
      activeThread?.environmentId === thread.environmentId && activeThread.id === thread.id;
    if (threadSearchQuery.trim().length > 0 && !threadSearchQuery.startsWith(">") && !isOpen) {
      threadOpens.claim(thread.environmentId, thread.id, Date.now());
    }
    if (
      threadSearchQuery.trim().length > 0 &&
      !threadSearchQuery.startsWith(">") &&
      thread.lastVisitedAt !== undefined &&
      !isOpen
    ) {
      void visitThread({
        environmentId: thread.environmentId,
        input: {
          threadId: thread.id,
          // The palette's rows hold `updatedAt` through streaming ticks.
          visitedAt:
            readThreadShell(scopeThreadRef(thread.environmentId, thread.id))?.updatedAt ??
            thread.updatedAt,
          opened: true,
          searchQuery: pickedQuery(threadSearchQuery),
        },
      });
    }
    await navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(thread.environmentId, thread.id)),
    });
  });
  const everyThreadItem = useThreadActionItems({ archivedThreads, activeThread, runThread });

  const itemByValue = new Map(everyThreadItem.map((item) => [item.value, item]));
  const liveThreads = usePaletteThreadShells();
  const threadByValue = new Map(
    (isFiltered ? [...liveThreads, ...archivedThreads] : []).map((thread) => [
      `thread:${thread.environmentId}:${thread.id}`,
      thread,
    ]),
  );
  const threadItems = isFiltered
    ? everyThreadItem.filter((item) => {
        const thread = threadByValue.get(item.value);
        return thread !== undefined && threadTitleInSearchScope(thread, filters, filterSources);
      })
    : everyThreadItem;
  const itemForMatch = (match: EnvironmentThreadSearchMatch) => {
    const value = `thread:${match.environmentId}:${match.threadId}`;
    if (!isFiltered) return itemByValue.get(value);
    const thread = threadByValue.get(value);
    return thread !== undefined &&
      matchInSearchScope(match, filters, now) &&
      threadInSearchScope(thread, filters, filterSources)
      ? itemByValue.get(value)
      : undefined;
  };
  const rankedMessageItems = rankMessageMatches(
    messageSearch.matches,
    (match) => itemForMatch(match)?.threadSearch,
    foldSearchQuery(threadSearchQuery),
    now,
    // Titles are not listed when only messages, commands or files are.
    { withoutTitleMatches: filters.kind === null },
  ).flatMap((match) => {
    const item = itemForMatch(match);
    if (!item) return [];
    // The snippet replaces the project line, so a message row is as tall as a title row.
    const { description: _description, ...rest } = item;
    return [
      {
        ...rest,
        // When the matching message was written, not when the thread last moved.
        ...(match.messageCreatedAt
          ? { timestamp: formatRelativeTimeLabel(match.messageCreatedAt, messages) }
          : {}),
        threadContentMatch: {
          source: match.source,
          snippet: match.snippet,
          query: messageSearch.query,
          quality: match.quality,
          ...(match.action === undefined ? {} : { action: match.action.kind }),
        },
        run: async () => {
          await item.run();
          openSearchMatch(navigate, match, messageSearch.query);
        },
      },
    ];
  });

  const messageItemByValue = new Map(rankedMessageItems.map((item) => [item.value, item]));
  const order = nextShownOrder(
    shownOrder,
    messageSearch.query,
    rankedMessageItems.map((item) => item.value),
    isFiltered ? FILTERED_MESSAGE_LIMIT : PALETTE_MESSAGE_LIMIT,
    {
      locked: hasInteractedWithResults || messageSearch.isSettled,
      canLead: (value) => {
        const item = messageItemByValue.get(value);
        return !item?.secondary && isMessageWordMatch(item?.threadContentMatch.quality);
      },
    },
  );
  if (order !== shownOrder) setShownOrder(order);
  const threadMessageItems = order.keys
    .slice(0, order.shown)
    .flatMap((value) => messageItemByValue.get(value) ?? []);

  return {
    threadItems,
    threadMessageItems,
    leadingMessageValue: leadFor(order, threadSearchQuery),
    now,
    holdSearchOrder: messageSearch.holdOrder,
    isSearchPending: messageSearch.isPending,
    isSearchFailed: messageSearch.failed,
  };
}
