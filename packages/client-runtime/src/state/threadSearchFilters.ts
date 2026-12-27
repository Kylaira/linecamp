import type { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import type { ThreadSearchFilters } from "@linecamp/contracts/threadSearch";
import * as DateTime from "effect/DateTime";

import type { EnvironmentThreadShell } from "./models.ts";
import {
  groupProjectIdsByEnvironment,
  type EnvironmentThreadSearchMatch,
  type ThreadSearchScope,
} from "./threadSearch.ts";
import { getThreadSortTimestamp } from "./threadSort.ts";

export const THREAD_SEARCH_DAYS = [1, 7, 30, 90] as const;

/** What a search is narrowed to; null means everything. */
export interface ThreadSearchFilterChoice {
  readonly kind: NonNullable<ThreadSearchFilters["kind"]> | null;
  /** A provider's driver, which can run as several instances. */
  readonly driver: string | null;
  readonly days: (typeof THREAD_SEARCH_DAYS)[number] | null;
  /** By title, so a project on several machines is one choice. */
  readonly project: string | null;
  readonly archived: boolean;
}

export const NO_THREAD_SEARCH_FILTERS: ThreadSearchFilterChoice = {
  kind: null,
  driver: null,
  days: null,
  project: null,
  archived: false,
};

export const hasThreadSearchFilters = (choice: ThreadSearchFilterChoice): boolean =>
  choice.kind !== null ||
  choice.driver !== null ||
  choice.days !== null ||
  choice.project !== null ||
  choice.archived;

export interface ThreadSearchFilterSources {
  /** The driver of each provider instance, by `environmentId:instanceId`. */
  readonly driverByInstance: ReadonlyMap<string, string>;
  readonly projects: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly id: EnvironmentThreadShell["projectId"];
    readonly title: string;
  }>;
  /** When the search box opened, so results do not shift while it is in use. */
  readonly now: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const cutoff = (choice: ThreadSearchFilterChoice, now: number) =>
  choice.days === null ? null : now - choice.days * DAY_MS;

export const threadDriver = (
  thread: Pick<EnvironmentThreadShell, "environmentId" | "modelSelection">,
  driverByInstance: ReadonlyMap<string, string>,
): string =>
  driverByInstance.get(`${thread.environmentId}:${thread.modelSelection.instanceId}`) ??
  thread.modelSelection.instanceId;

/** Whether a thread itself is in scope: its agent and its project. */
export function threadInSearchScope(
  thread: EnvironmentThreadShell,
  choice: ThreadSearchFilterChoice,
  sources: ThreadSearchFilterSources,
): boolean {
  if (choice.driver !== null && threadDriver(thread, sources.driverByInstance) !== choice.driver)
    return false;
  return (
    choice.project === null ||
    sources.projects.some(
      (project) =>
        project.title === choice.project &&
        project.environmentId === thread.environmentId &&
        project.id === thread.projectId,
    )
  );
}

/** Whether a thread may be listed for its title: only when titles are searched, and used since. */
export function threadTitleInSearchScope(
  thread: EnvironmentThreadShell,
  choice: ThreadSearchFilterChoice,
  sources: ThreadSearchFilterSources,
): boolean {
  const since = cutoff(choice, sources.now);
  return (
    choice.kind === null &&
    threadInSearchScope(thread, choice, sources) &&
    (since === null || getThreadSortTimestamp(thread, "updated_at") >= since)
  );
}

/** Servers from before filters return everything, so the client checks what it can see too. */
export function matchInSearchScope(
  match: Pick<EnvironmentThreadSearchMatch, "action" | "messageCreatedAt">,
  choice: ThreadSearchFilterChoice,
  now: number,
): boolean {
  const since = cutoff(choice, now);
  if (since !== null && Date.parse(match.messageCreatedAt ?? "") < since) return false;
  if (choice.kind === null) return true;
  const kind =
    match.action === undefined ? "messages" : match.action.kind === "file" ? "files" : "commands";
  return kind === choice.kind;
}

/** The search scope that asks servers for the same. */
export function threadSearchFilterScope(
  choice: ThreadSearchFilterChoice,
  sources: ThreadSearchFilterSources,
  environmentIds: ReadonlyArray<EnvironmentId>,
): ThreadSearchScope {
  const since = cutoff(choice, sources.now);
  const filters: ThreadSearchFilters = {
    ...(choice.kind === null ? {} : { kind: choice.kind }),
    ...(since === null ? {} : { after: DateTime.formatIso(DateTime.makeUnsafe(since)) }),
    ...(choice.archived ? { archived: true } : {}),
  };
  return {
    actions: true,
    ...(Object.keys(filters).length === 0 ? {} : { filters }),
    ...(choice.driver === null
      ? {}
      : {
          providerInstanceIdsByEnvironment: Object.fromEntries(
            environmentIds.map((environmentId) => [
              environmentId,
              [...sources.driverByInstance]
                .filter(
                  ([key, driver]) =>
                    driver === choice.driver && key.startsWith(`${environmentId}:`),
                )
                .map(([key]) => key.slice(environmentId.length + 1)),
            ]),
          ),
        }),
    ...(choice.project === null
      ? {}
      : {
          projectIdsByEnvironment: groupProjectIdsByEnvironment(
            sources.projects
              .filter((project) => project.title === choice.project)
              .map((project) => ({ environmentId: project.environmentId, projectId: project.id })),
          ),
        }),
  };
}
