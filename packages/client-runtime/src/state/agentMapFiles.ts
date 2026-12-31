import type { EnvironmentId, ThreadId } from "@linecamp/contracts/baseSchemas";
import type {
  OrchestrationV2AgentFileChange,
  OrchestrationV2AgentFileChanges,
  OrchestrationV2FileOperation,
} from "@linecamp/contracts/orchestrationV2";
import { msg } from "gt-i18n";

import type { AgentMapNode } from "./agentMap.ts";

export const FILE_OPERATION_LABELS: Record<OrchestrationV2FileOperation | "changed", string> = {
  create: msg("Created"),
  edit: msg("Edited"),
  delete: msg("Deleted"),
  move: msg("Moved"),
  changed: msg("Changed"),
};

/**
 * The threads to ask for a box's changed files. A server answers for a thread and everything
 * below it, so only helpers that run on another machine need a question of their own.
 */
export function agentMapFileTargets(
  node: AgentMapNode,
): ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly threadId: ThreadId }> {
  const targets = [{ environmentId: node.thread.environmentId, threadId: node.thread.id }];
  const visit = (parent: AgentMapNode) => {
    for (const child of parent.children) {
      const { environmentId, id: threadId } = child.thread;
      if (environmentId !== parent.thread.environmentId) targets.push({ environmentId, threadId });
      visit(child);
    }
  };
  visit(node);
  return targets;
}

/** The agents that changed each file, for files more than one of them changed. */
export function filesChangedByMany(
  agents: ReadonlyArray<OrchestrationV2AgentFileChanges>,
): ReadonlyMap<string, ReadonlyArray<OrchestrationV2AgentFileChanges>> {
  const byPath = new Map<string, OrchestrationV2AgentFileChanges[]>();
  for (const agent of agents) {
    for (const file of agent.files) {
      const others = byPath.get(file.path);
      if (others) others.push(agent);
      else byPath.set(file.path, [agent]);
    }
  }
  return new Map([...byPath].filter(([, changedBy]) => changedBy.length > 1));
}

/** The path from the agent's folder, or the whole path for a file outside it. */
export function filePathFromFolder(path: string, folder: string | null): string {
  if (folder === null || !path.startsWith(folder)) return path;
  const rest = path.slice(folder.length);
  if (/[\\/]$/u.test(folder)) return rest;
  return /^[\\/]./u.test(rest) ? rest.slice(1) : path;
}

export interface AgentFileGroup {
  /** The folder the files share, or "" for files at the top. */
  readonly folder: string;
  readonly files: ReadonlyArray<{
    readonly file: OrchestrationV2AgentFileChange;
    /** The path below `folder`. */
    readonly name: string;
  }>;
}

/** More folders than this and a list is as hard to read as the files were. */
const FOLDERS_SHOWN = 12;
/** An agent with more files than this starts with its folders closed. */
export const OPEN_FILES_LIMIT = 20;

/**
 * An agent's files by folder. Names folders as deep as they go while there are few of them, and
 * less deep when that would make a long list.
 */
export function groupFilesByFolder(
  files: ReadonlyArray<OrchestrationV2AgentFileChange>,
  folder: string | null,
): ReadonlyArray<AgentFileGroup> {
  const split = files.map((file) => {
    const path = filePathFromFolder(file.path, folder);
    // The root or drive a whole path starts with stays with its first folder.
    const root = /^(?:[A-Za-z]:)?[\\/]+/u.exec(path)?.[0] ?? "";
    const parts = path.slice(root.length).split(/[\\/]/u);
    const name = parts.pop()!;
    if (root !== "" && parts.length > 0) parts[0] = root + parts[0]!;
    return { file, folders: parts, name: root !== "" && parts.length === 0 ? root + name : name };
  });
  const groupAt = (depth: number) => {
    const groups = new Map<string, Array<AgentFileGroup["files"][number]>>();
    for (const { file, folders, name } of split) {
      const key = folders.slice(0, depth).join("/");
      const entry = { file, name: [...folders.slice(depth), name].join("/") };
      const group = groups.get(key);
      if (group) group.push(entry);
      else groups.set(key, [entry]);
    }
    return groups;
  };
  let depth = Math.max(1, ...split.map(({ folders }) => folders.length));
  let groups = groupAt(depth);
  while (groups.size > FOLDERS_SHOWN && depth > 1) groups = groupAt((depth -= 1));
  return [...groups]
    .map(([name, grouped]) => ({ folder: name, files: grouped }))
    .sort((left, right) => (left.folder < right.folder ? -1 : 1));
}

const OPERATION_ORDER = ["create", "edit", "changed", "move", "delete"] as const;

/** How many files an agent created, edited and so on, leaving out what it did not do. */
export function countFileOperations(files: ReadonlyArray<OrchestrationV2AgentFileChange>) {
  return OPERATION_ORDER.map((operation) => ({
    operation,
    count: files.filter((file) => (file.operation ?? "changed") === operation).length,
  })).filter(({ count }) => count > 0);
}
