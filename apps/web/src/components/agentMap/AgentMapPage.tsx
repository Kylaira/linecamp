import {
  buildAgentMap,
  layoutAgentMap,
  AGENT_MAP_TONE_LABELS,
  type AgentMapLayoutOptions,
  type AgentMapTone,
} from "@linecamp/client-runtime/state/agent-map";
import { projectKey } from "@linecamp/client-runtime/state/entities";
import * as Schema from "effect/Schema";
import { T, useGT, useMessages, Var } from "gt-react";

import { isElectron } from "../../env";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { cn } from "../../lib/utils";
import { useAgentMapThreadShells, useProjects } from "../../state/entities";
import { useEnvironmentProvidersIgnoringCheckedAt } from "../../state/environments";
import { SidebarInset } from "../ui/sidebar";
import { Switch } from "../ui/switch";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { AgentMapBox } from "./AgentMapBox";
import { AgentMapLimits } from "./AgentMapLimits";
import { AGENT_MAP_TONE_STYLES } from "./agentMapToneStyles";

const COLUMNS: AgentMapLayoutOptions = {
  mode: "columns",
  width: 0,
  nodeWidth: 288,
  nodeHeight: 84,
  columnGap: 96,
  rowGap: 12,
  familyGap: 0,
  indent: 0,
};
const OUTLINE: AgentMapLayoutOptions = {
  ...COLUMNS,
  mode: "outline",
  rowGap: 8,
  indent: 20,
};
const LEGEND: readonly AgentMapTone[] = ["working", "attention", "review", "failed", "idle"];

function EdgeSample({ tone }: { tone: AgentMapTone }) {
  return (
    <svg aria-hidden className="h-2 w-7 shrink-0" viewBox="0 0 28 8">
      <path
        d="M1 6C10 6 18 2 27 2"
        fill="none"
        strokeWidth={2}
        strokeLinecap="round"
        strokeDasharray={tone === "attention" ? "2 5" : undefined}
        className={AGENT_MAP_TONE_STYLES[tone].edge}
      />
    </svg>
  );
}

export function AgentMapPage() {
  const gt = useGT();
  const m = useMessages();
  const threads = useAgentMapThreadShells();
  const projects = useProjects();
  const providers = useEnvironmentProvidersIgnoringCheckedAt();
  const wide = useMediaQuery("lg");
  const [showIdle, setShowIdle] = useLocalStorage(
    "linecamp.agentMap.showIdle",
    false,
    Schema.Boolean,
  );
  const map = buildAgentMap(threads, { showIdle });
  const projectTitles = new Map(
    projects.map((project) => [
      projectKey({ environmentId: project.environmentId, projectId: project.id }),
      project.title,
    ]),
  );
  const { counts, hiddenIdleCount } = map;
  const shownProjects = new Set<string>();
  const collectProjects = (node: (typeof map.roots)[number]) => {
    shownProjects.add(node.thread.projectId);
    node.children.forEach(collectProjects);
  };
  map.roots.forEach(collectProjects);
  const families = map.roots.map((root) => ({
    root,
    layout: layoutAgentMap([root], wide ? COLUMNS : OUTLINE),
  }));

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden">
      <WorkspacePageHeader electron={isElectron} className="border-b">
        <h1 className="text-sm font-medium">{gt`Agent map`}</h1>
      </WorkspacePageHeader>
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 px-(--workspace-gutter-start) py-3 text-sm text-muted-foreground">
          <span>
            <T>
              <span
                className={cn("font-semibold tabular-nums", AGENT_MAP_TONE_STYLES.attention.text)}
              >
                <Var>{counts.attention}</Var>
              </span>{" "}
              waiting for you
            </T>
          </span>
          <span>
            <T>
              <span className={cn("font-semibold tabular-nums", AGENT_MAP_TONE_STYLES.review.text)}>
                <Var>{counts.review}</Var>
              </span>{" "}
              to review
            </T>
          </span>
          <span>
            <T>
              <span
                className={cn("font-semibold tabular-nums", AGENT_MAP_TONE_STYLES.working.text)}
              >
                <Var>{counts.working}</Var>
              </span>{" "}
              working
            </T>
          </span>
          <label className="ms-auto flex cursor-pointer items-center gap-2 text-xs">
            {hiddenIdleCount > 0 ? (
              <span className="tabular-nums">
                <T>
                  Show idle (<Var>{hiddenIdleCount}</Var>)
                </T>
              </span>
            ) : (
              <span>
                <T>Show idle</T>
              </span>
            )}
            <Switch size="sm" checked={showIdle} onCheckedChange={setShowIdle} />
          </label>
        </div>
        <div className="min-h-0 flex-1 overflow-auto px-(--workspace-gutter-start) pt-2 pb-8">
          {map.roots.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center gap-1 text-center">
              <p className="text-sm font-medium">
                <T>No agents are working right now.</T>
              </p>
              <p className="max-w-sm text-sm text-muted-foreground">
                <T>
                  Threads that are working, waiting for you or done show up here, under the thread
                  that started them.
                </T>
              </p>
            </div>
          ) : (
            <div
              role="tree"
              aria-label={gt`Agent map`}
              className="flex flex-wrap items-start gap-x-4 gap-y-4"
            >
              {families.map(({ root, layout }) => (
                <div
                  key={root.key}
                  role="group"
                  // A family with children takes a row of its own; lone threads sit side by side.
                  className={cn("relative", (!wide || root.children.length > 0) && "basis-full")}
                  style={{ height: layout.height, ...(wide ? { width: layout.width } : {}) }}
                >
                  <svg
                    aria-hidden
                    className="pointer-events-none absolute top-0 left-0 overflow-visible"
                    width={wide ? layout.width : "100%"}
                    height={layout.height}
                  >
                    {layout.edges.map((edge) => (
                      <path
                        key={edge.key}
                        d={edge.path}
                        fill="none"
                        strokeWidth={2}
                        strokeLinecap="round"
                        strokeDasharray={edge.tone === "attention" ? "2 6" : undefined}
                        className={AGENT_MAP_TONE_STYLES[edge.tone].edge}
                      />
                    ))}
                  </svg>
                  {layout.boxes.map((box) => {
                    const { thread } = box.node;
                    const parent = layout.boxes.find((candidate) =>
                      candidate.node.children.includes(box.node),
                    );
                    const showProject =
                      shownProjects.size > 1 &&
                      (parent === undefined || parent.node.thread.projectId !== thread.projectId);
                    return (
                      <AgentMapBox
                        key={box.node.key}
                        box={box}
                        wide={wide}
                        projectTitle={
                          showProject
                            ? (projectTitles.get(
                                projectKey({
                                  environmentId: thread.environmentId,
                                  projectId: thread.projectId,
                                }),
                              ) ?? null)
                            : null
                        }
                        provider={
                          providers
                            .get(thread.environmentId)
                            ?.find(
                              (candidate) =>
                                candidate.instanceId ===
                                (thread.runtime?.providerInstanceId ?? thread.providerInstanceId),
                            ) ?? null
                        }
                      />
                    );
                  })}
                </div>
              ))}
            </div>
          )}
        </div>
        <footer className="flex flex-wrap items-end justify-between gap-x-10 gap-y-3 border-t px-(--workspace-gutter-start) py-3">
          <ul className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-muted-foreground max-lg:hidden">
            {LEGEND.map((tone) => (
              <li key={tone} className="flex items-center gap-2">
                <EdgeSample tone={tone} />
                {m(AGENT_MAP_TONE_LABELS[tone])}
              </li>
            ))}
          </ul>
          <AgentMapLimits />
        </footer>
      </div>
    </SidebarInset>
  );
}
