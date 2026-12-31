import type { EnvironmentId, ThreadId } from "@linecamp/contracts/baseSchemas";
import type {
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
