import * as DateTime from "effect/DateTime";
import { msg, type Msg } from "gt-i18n";

import { threadKey } from "./entities.ts";
import { resolveThreadWorkingStartedAt, type EnvironmentThreadShell } from "./models.ts";
import { hasUnseenPermissionDenial, hasUnseenRunFailure } from "./threadSettled.ts";
import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
  type ThreadListRowStatusInput,
  type ThreadListStatus,
} from "./threadStatus.ts";

/** What a box on the map asks of the user, from most to least urgent. */
export type AgentMapTone = "attention" | "failed" | "review" | "working" | "idle";

export type AgentMapStatus =
  | Exclude<ThreadListStatus, "ready">
  | "plan"
  | "review"
  | "done"
  | "idle";

export type AgentMapThread = ThreadListRowStatusInput &
  Pick<
    EnvironmentThreadShell,
    | "environmentId"
    | "id"
    | "lineage"
    | "archivedAt"
    | "deletedAt"
    | "createdAt"
    | "settledOverride"
    | "settledAt"
    | "hasActionableProposedPlan"
    | "interactionMode"
  > & {
    readonly delegatedFrom?: EnvironmentThreadShell["delegatedFrom"] | undefined;
    readonly pendingUserInputAt?: string | null | undefined;
  };

export interface AgentMapNode<T extends AgentMapThread = AgentMapThread> {
  readonly key: string;
  readonly thread: T;
  readonly status: AgentMapStatus;
  readonly tone: AgentMapTone;
  /** When the current state began, for "working for 12 min" and "done 26 min ago". */
  readonly since: string | null;
  /** Marking the thread seen would change this box. */
  readonly canMarkSeen: boolean;
  readonly depth: number;
  readonly children: ReadonlyArray<AgentMapNode<T>>;
}

export interface AgentMap<T extends AgentMapThread = AgentMapThread> {
  readonly roots: ReadonlyArray<AgentMapNode<T>>;
  readonly counts: {
    readonly attention: number;
    readonly review: number;
    readonly working: number;
  };
  /** Threads with nothing going on in their whole family, left out unless `showIdle`. */
  readonly hiddenIdleCount: number;
}

export const AGENT_MAP_STATUS_LABELS: Record<AgentMapStatus, string | Msg> = {
  approval: msg("Needs approval"),
  input: msg("Has a question"),
  action: msg("Needs you"),
  request: msg("Guest request"),
  plan: msg("Plan ready"),
  failed: msg("Failed"),
  limited: msg("Hit a usage limit"),
  preparing: msg("Starting"),
  working: msg("Working"),
  waiting: msg("Waiting"),
  connecting: msg("Connecting"),
  reconnecting: msg("Reconnecting"),
  offline: msg("Offline"),
  review: msg({ context: "an agent finished its work" })`Done`,
  done: msg({ context: "an agent finished its work" })`Done`,
  idle: msg({ context: "an agent has nothing to do" })`Idle`,
};

export const AGENT_MAP_TONE_LABELS: Record<AgentMapTone, string | Msg> = {
  working: msg("Working"),
  attention: msg("Waiting for you"),
  failed: msg("Failed"),
  review: msg("Done, to review"),
  idle: msg({ context: "an agent has nothing to do" })`Idle`,
};

const TONE_BY_STATUS: Record<AgentMapStatus, AgentMapTone> = {
  approval: "attention",
  input: "attention",
  action: "attention",
  request: "attention",
  plan: "attention",
  failed: "failed",
  limited: "failed",
  preparing: "working",
  working: "working",
  waiting: "working",
  connecting: "idle",
  reconnecting: "idle",
  offline: "idle",
  review: "review",
  done: "idle",
  idle: "idle",
};

/** Families the user has to act on come first, then finished work, then work under way. */
const TONE_RANK: Record<AgentMapTone, number> = {
  attention: 0,
  failed: 0,
  review: 1,
  working: 2,
  idle: 3,
};

const isSettled = (thread: AgentMapThread) =>
  thread.settledOverride === "settled" ||
  (thread.settledOverride === null && thread.settledAt !== null);

function resolveAgentMapStatus(thread: AgentMapThread): AgentMapStatus {
  const status = resolveThreadListRowStatus(thread);
  if (status !== "ready") return status;
  if (thread.interactionMode === "plan" && thread.hasActionableProposedPlan) return "plan";
  // Settling a thread puts its result away, so it no longer waits for a review.
  if (hasUnseenCompletion(thread) && !isSettled(thread)) return "review";
  return thread.latestRun?.status === "completed" ? "done" : "idle";
}

/** What the map says about one thread, for places that show it outside the map. */
export function agentMapThreadState(thread: AgentMapThread): {
  readonly status: AgentMapStatus;
  readonly tone: AgentMapTone;
} {
  const status = resolveAgentMapStatus(thread);
  return { status, tone: TONE_BY_STATUS[status] };
}

function resolveSince(thread: AgentMapThread, status: AgentMapStatus): string | null {
  switch (TONE_BY_STATUS[status]) {
    case "working":
      return status === "waiting" ? null : resolveThreadWorkingStartedAt(thread);
    case "attention": {
      const asked = thread.source?.pendingRuntimeRequest?.createdAt;
      return (
        thread.pendingUserInputAt ??
        (asked ? DateTime.formatIso(asked) : null) ??
        thread.latestRun?.completedAt ??
        null
      );
    }
    default:
      return thread.latestRun?.completedAt ?? null;
  }
}

/**
 * The thread that started this one: a subagent's or side chat's parent, or the thread in a
 * linked environment that delegated it. A fork is its own conversation, so it has none.
 */
function parentKey(thread: AgentMapThread): string | null {
  const { lineage } = thread;
  if (lineage.parentThreadId !== null && lineage.relationshipToParent !== "fork") {
    return threadKey({ environmentId: thread.environmentId, threadId: lineage.parentThreadId });
  }
  return thread.delegatedFrom ? threadKey(thread.delegatedFrom) : null;
}

/**
 * Groups threads under the thread that started them. The shell stream omits some rows, so a
 * thread whose parent is absent or archived becomes a root rather than disappearing.
 */
export function buildAgentMap<T extends AgentMapThread>(
  threads: ReadonlyArray<T>,
  options: { readonly showIdle: boolean },
): AgentMap<T> {
  const byKey = new Map<string, T>();
  for (const thread of threads) {
    if (thread.archivedAt !== null || thread.deletedAt !== null) continue;
    byKey.set(threadKey({ environmentId: thread.environmentId, threadId: thread.id }), thread);
  }

  const childKeys = new Map<string, string[]>();
  const rootKeys: string[] = [];
  for (const [key, thread] of byKey) {
    let parent = parentKey(thread);
    // A cycle in stored lineage would leave its members unreachable from any root.
    const seen = new Set([key]);
    for (let up = parent; up !== null && byKey.has(up); up = parentKey(byKey.get(up)!)) {
      if (seen.has(up)) {
        parent = null;
        break;
      }
      seen.add(up);
    }
    if (parent === null || !byKey.has(parent)) {
      rootKeys.push(key);
      continue;
    }
    const siblings = childKeys.get(parent);
    if (siblings) siblings.push(key);
    else childKeys.set(parent, [key]);
  }

  // Creation order keeps a family's boxes in place while their states change.
  const byCreation = (left: string, right: string) => {
    const a = byKey.get(left)!;
    const b = byKey.get(right)!;
    return a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : left < right ? -1 : 1;
  };

  const counts = { attention: 0, review: 0, working: 0 };
  const build = (key: string, depth: number): { node: AgentMapNode<T>; rank: number } => {
    const thread = byKey.get(key)!;
    const status = resolveAgentMapStatus(thread);
    const tone = TONE_BY_STATUS[status];
    // Finished helpers stay while their parent works, as its progress, and go once it stops.
    const built = (childKeys.get(key) ?? [])
      .sort(byCreation)
      .map((child) => build(child, depth + 1))
      .filter((child) => child.rank < TONE_RANK.idle || tone === "working" || options.showIdle);
    return {
      node: {
        key,
        thread,
        status,
        tone,
        since: resolveSince(thread, status),
        canMarkSeen:
          status === "review" || hasUnseenRunFailure(thread) || hasUnseenPermissionDenial(thread),
        depth,
        children: built.map((child) => child.node),
      },
      rank: Math.min(TONE_RANK[tone], ...built.map((child) => child.rank)),
    };
  };
  const count = (node: AgentMapNode<T>) => {
    if (node.tone === "attention" || node.tone === "failed") counts.attention += 1;
    else if (node.tone === "review") counts.review += 1;
    else if (node.tone === "working") counts.working += 1;
    node.children.forEach(count);
  };

  const families: Array<{ node: AgentMapNode<T>; rank: number }> = [];
  let hiddenIdleCount = 0;
  // Newest first within a rank, so a family moves only when what it asks of the user changes.
  for (const key of rootKeys.sort(byCreation).reverse()) {
    const family = build(key, 0);
    if (family.rank < TONE_RANK.idle) {
      families.push(family);
      count(family.node);
    } else if (isSettled(family.node.thread)) {
      continue;
    } else if (options.showIdle) {
      families.push(family);
    } else {
      hiddenIdleCount += 1;
    }
  }
  const roots = families.sort((left, right) => left.rank - right.rank).map(({ node }) => node);
  return { roots, counts, hiddenIdleCount };
}

export interface AgentMapLayoutOptions {
  /** `columns` runs left to right, one column per generation; `outline` is an indented list. */
  readonly mode: "columns" | "outline";
  /** Outline only: the width boxes are indented within. */
  readonly width: number;
  readonly nodeWidth: number;
  readonly nodeHeight: number;
  readonly columnGap: number;
  readonly rowGap: number;
  /** Extra space between one root's family and the next. */
  readonly familyGap: number;
  readonly indent: number;
  /** Columns only: roots without children sit side by side within this width, one per column. */
  readonly wrapWidth?: number;
  /** Columns only: a parent is centered on this many of its first children. Five when left out. */
  readonly centerOnChildren?: number;
}

export interface AgentMapBox<T extends AgentMapThread = AgentMapThread> {
  readonly node: AgentMapNode<T>;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface AgentMapEdge {
  readonly key: string;
  readonly tone: AgentMapTone;
  /** An SVG path from the parent's box to the child's. */
  readonly path: string;
}

export interface AgentMapLayout<T extends AgentMapThread = AgentMapThread> {
  readonly width: number;
  readonly height: number;
  readonly boxes: ReadonlyArray<AgentMapBox<T>>;
  readonly edges: ReadonlyArray<AgentMapEdge>;
}

export function layoutAgentMap<T extends AgentMapThread>(
  roots: ReadonlyArray<AgentMapNode<T>>,
  options: AgentMapLayoutOptions,
): AgentMapLayout<T> {
  const boxes: AgentMapBox<T>[] = [];
  const edges: AgentMapEdge[] = [];
  const { nodeWidth, nodeHeight, columnGap, rowGap, familyGap, indent } = options;
  const centerOn = Math.max(1, options.centerOnChildren ?? 5);
  let cursor = 0;
  let width = 0;

  const placeColumn = (node: AgentMapNode<T>): AgentMapBox<T> => {
    const x = node.depth * (nodeWidth + columnGap);
    const children = node.children.map(placeColumn);
    let y = cursor;
    if (children.length === 0) cursor += nodeHeight + rowGap;
    // Centered on its first few children, so a long family's parent stays near the top.
    else y = (children[0]!.y + children[Math.min(children.length, centerOn) - 1]!.y) / 2;
    const box = { node, x, y, width: nodeWidth, height: nodeHeight };
    boxes.push(box);
    width = Math.max(width, x + nodeWidth);
    const startX = x + nodeWidth;
    const startY = y + nodeHeight / 2;
    for (const child of children) {
      const endY = child.y + nodeHeight / 2;
      const midX = startX + columnGap / 2;
      edges.push({
        key: child.node.key,
        tone: child.node.tone,
        path: `M${startX} ${startY}C${midX} ${startY} ${midX} ${endY} ${child.x} ${endY}`,
      });
    }
    return box;
  };

  const placeRow = (node: AgentMapNode<T>): AgentMapBox<T> => {
    const x = node.depth * indent;
    const box = {
      node,
      x,
      y: cursor,
      width: Math.max(options.width - x, indent),
      height: nodeHeight,
    };
    boxes.push(box);
    cursor += nodeHeight + rowGap;
    const railX = x + indent / 2;
    const radius = Math.min(8, indent / 2);
    for (const child of node.children) {
      const placed = placeRow(child);
      const endY = placed.y + nodeHeight / 2;
      edges.push({
        key: child.key,
        tone: child.tone,
        path: `M${railX} ${box.y + nodeHeight}V${endY - radius}Q${railX} ${endY} ${railX + radius} ${endY}H${placed.x}`,
      });
    }
    return box;
  };

  // Where a root without children fits beside the one before it; null once a row is closed.
  let beside: { readonly x: number; readonly y: number } | null = null;
  for (const root of roots) {
    if (options.mode === "outline") {
      placeRow(root);
      cursor += familyGap;
      continue;
    }
    const lone = root.children.length === 0;
    if (lone && beside !== null && beside.x + nodeWidth <= (options.wrapWidth ?? 0)) {
      boxes.push({ node: root, x: beside.x, y: beside.y, width: nodeWidth, height: nodeHeight });
      width = Math.max(width, beside.x + nodeWidth);
      beside = { x: beside.x + nodeWidth + columnGap, y: beside.y };
      continue;
    }
    const box = placeColumn(root);
    cursor += familyGap;
    beside = lone ? { x: nodeWidth + columnGap, y: box.y } : null;
  }
  const height = Math.max(0, cursor - rowGap - familyGap);
  return {
    width: options.mode === "columns" ? width : options.width,
    height,
    boxes,
    edges,
  };
}
