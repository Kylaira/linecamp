import {
  AGENT_MAP_STATUS_LABELS,
  agentMapThreadState,
  type AgentMapNode,
} from "@linecamp/client-runtime/state/agent-map";
import {
  agentMapFileTargets,
  countFileOperations,
  FILE_OPERATION_LABELS,
  filesChangedByMany,
  groupFilesByFolder,
  OPEN_FILES_LIMIT,
  type AgentFileGroup,
} from "@linecamp/client-runtime/state/agent-map-files";
import type { EnvironmentThreadShell } from "@linecamp/client-runtime/state/shell";
import { resolveSubagentMetadata } from "@linecamp/client-runtime/state/subagent-display";
import type { EnvironmentId, ThreadId } from "@linecamp/contracts/baseSchemas";
import type {
  OrchestrationV2AgentFileChanges,
  OrchestrationV2ThreadFileChanges,
} from "@linecamp/contracts/orchestrationV2";
import { Link } from "@tanstack/react-router";
import { plural, part, T, useGT, useMessages } from "gt-react";
import {
  BotIcon,
  ChevronRightIcon,
  CrownIcon,
  FilePenIcon,
  FolderIcon,
  TerminalIcon,
  UsersIcon,
} from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import { useServerConfigs, useThreadShell } from "../../state/entities";
import { useEnvironmentProvidersIgnoringCheckedAt } from "../../state/environments";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import { buildThreadRouteParams } from "../../threadRoutes";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { RelativeTime } from "../RelativeTime";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { MiddleTruncate } from "../ui/middle-truncate";
import { AGENT_MAP_TONE_STYLES } from "./agentMapToneStyles";

/** Opens the files a box's agent and its helpers changed. Loads only while open. */
export function AgentMapFilesButton({ node }: { node: AgentMapNode<EnvironmentThreadShell> }) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const { environmentId, title } = node.thread;
  const supported =
    useServerConfigs().get(environmentId)?.environment.capabilities.threadFileChanges === true;
  if (!supported) return null;
  const label = gt`Files changed`;
  const targets = open ? agentMapFileTargets(node) : [];
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button
        size="icon-xs"
        variant="ghost-muted"
        aria-label={gt`Files changed by ${{ title }}`}
        title={label}
        onClick={() => setOpen(true)}
      >
        <FilePenIcon />
      </Button>
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{label}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          {open
            ? targets.map((target) => (
                <ThreadFiles
                  key={`${target.environmentId}:${target.threadId}`}
                  {...target}
                  alone={targets.length === 1}
                />
              ))
            : null}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

function ThreadFiles(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  /** No other machine runs a helper of this agent. */
  readonly alone: boolean;
}) {
  const gt = useGT();
  const supported =
    useServerConfigs().get(props.environmentId)?.environment.capabilities.threadFileChanges ===
    true;
  const query = useEnvironmentQuery<OrchestrationV2ThreadFileChanges, unknown>(
    supported
      ? orchestrationEnvironment.threadFileChanges({
          environmentId: props.environmentId,
          input: { threadId: props.threadId },
        })
      : null,
  );
  if (!supported) {
    return (
      <p className="text-sm text-muted-foreground">
        <T>This helper’s computer needs a newer LineCamp to list changed files.</T>
      </p>
    );
  }
  const { data } = query;
  if (data === null) {
    return query.error === null ? (
      <p className="text-sm text-muted-foreground">
        <T>Loading…</T>
      </p>
    ) : (
      <p className="text-sm text-destructive-foreground">{query.error}</p>
    );
  }
  const shared = filesChangedByMany(data.agents);
  const titles = new Map(data.agents.map((agent) => [agent.threadId, agent.title]));
  const hiddenFolderFiles = data.folderFileCount - data.folderFiles.length;
  return (
    <div className="flex flex-col gap-3">
      {shared.size > 0 ? (
        <p className="rounded-lg border border-warning/32 bg-warning-surface px-3 py-2 text-sm text-warning-foreground">
          {gt`${plural({ count: shared.size }, { one: part`${{ count: shared.size }} file was changed by more than one agent.`, other: part`${{ count: shared.size }} files were changed by more than one agent.` })}`}
        </p>
      ) : null}
      {data.agents.map((agent, index) => (
        <AgentFiles
          key={agent.threadId}
          environmentId={props.environmentId}
          agent={agent}
          index={index}
          shared={shared}
        />
      ))}
      {props.alone && data.agents.length === 1 ? <NoHelpers /> : null}
      {data.folderFiles.length > 0 ? (
        <Collapsible
          defaultOpen={data.folderFiles.length <= OPEN_FILES_LIMIT}
          render={<section className="rounded-xl border bg-card px-3.5 py-3" />}
        >
          <CollapsibleTrigger className="group/folder flex w-full min-w-0 items-center gap-1.5 rounded-md text-start outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
            <ChevronRightIcon
              aria-hidden
              className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-panel-open/folder:rotate-90 motion-reduce:transition-none"
            />
            <h3 className="min-w-0 flex-1 text-sm font-medium">
              <T>Also changed in the folder</T>
            </h3>
            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
              {data.folderFileCount}
            </span>
          </CollapsibleTrigger>
          <p className="ms-5 mt-1 text-xs text-muted-foreground">
            <T>
              Git saw these change while the agents worked. A script one of them ran may have
              written them, or someone else in the same folder.
            </T>
          </p>
          <CollapsiblePanel>
            <ul className="ms-5 flex flex-col gap-1 pt-2">
              {data.folderFiles.map((file) => {
                const during = file.duringThreadIds
                  .flatMap((id) => titles.get(id) ?? [])
                  .join(", ");
                return (
                  <li key={`${file.folder}:${file.path}`} className="flex min-w-0 flex-col text-xs">
                    <span className="flex min-w-0 items-baseline gap-3">
                      <span className="flex min-w-0 flex-1 font-mono">
                        <MiddleTruncate value={file.path} />
                      </span>
                      <span className="shrink-0 text-muted-foreground">
                        <RelativeTime timestamp={file.changedAt} />
                      </span>
                    </span>
                    {data.agents.length > 1 ? (
                      <span className="truncate text-muted-foreground">{gt`While working: ${{ during }}`}</span>
                    ) : null}
                  </li>
                );
              })}
            </ul>
            <HiddenFiles count={hiddenFolderFiles} />
          </CollapsiblePanel>
        </Collapsible>
      ) : null}
      <p className="text-xs text-muted-foreground">
        <T>A file that a script wrote can be missing from an agent’s list.</T>
      </p>
    </div>
  );
}

function HiddenFiles({ count }: { count: number }) {
  const gt = useGT();
  if (count <= 0) return null;
  return (
    <p className="text-xs text-muted-foreground">
      {gt`${plural({ count }, { one: part`${{ count }} older file is not shown.`, other: part`${{ count }} older files are not shown.` })}`}
    </p>
  );
}

const OPERATION_STYLES: Record<keyof typeof FILE_OPERATION_LABELS, string> = {
  create: "bg-success/12 text-success-foreground",
  edit: "bg-info/12 text-info-foreground",
  changed: "bg-guest/12 text-guest-foreground",
  move: "bg-accent text-foreground",
  delete: "bg-destructive/12 text-destructive-foreground",
};

const HELPER_STYLES = {
  tag: "bg-guest/12 text-guest-foreground",
  empty: "border-guest/40 bg-guest/5",
  icon: "text-guest-foreground",
};

/** Tells neighbouring agents apart. Amber is left out: here it means more than one agent. */
const AGENT_COLORS = [
  "border-s-sky-500",
  "border-s-violet-500",
  "border-s-emerald-500",
  "border-s-fuchsia-500",
  "border-s-teal-500",
  "border-s-rose-500",
];

function AgentFiles({
  environmentId,
  agent,
  index,
  shared,
}: {
  environmentId: EnvironmentId;
  agent: OrchestrationV2AgentFileChanges;
  index: number;
  shared: ReadonlyMap<string, ReadonlyArray<OrchestrationV2AgentFileChanges>>;
}) {
  const gt = useGT();
  const m = useMessages();
  const count = agent.fileCount;
  const groups = groupFilesByFolder(agent.files, agent.folder);
  return (
    <section
      aria-label={agent.title}
      className={cn(
        "flex min-w-0 flex-col gap-2.5 rounded-xl border border-s-4 bg-card px-3.5 py-3",
        AGENT_COLORS[index % AGENT_COLORS.length],
      )}
      // Deep families would run out of room on a phone.
      style={{ marginInlineStart: Math.min(agent.depth, 4) * 16 }}
    >
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex min-w-0 items-baseline gap-3">
          <h3 className="min-w-0 flex-1 truncate text-sm font-semibold">
            <Link
              to="/$environmentId/$threadId"
              params={buildThreadRouteParams({ environmentId, threadId: agent.threadId })}
              className="hover:underline focus-visible:underline"
            >
              {agent.title}
            </Link>
          </h3>
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
            {count === 0
              ? gt`None found`
              : gt`${plural({ count }, { one: part`${{ count }} file`, other: part`${{ count }} files` })}`}
          </span>
        </div>
        <AgentIdentity environmentId={environmentId} agent={agent} />
      </div>
      {agent.files.length > 0 ? (
        <>
          <ul className="flex flex-wrap gap-1.5">
            {countFileOperations(agent.files).map(({ operation, count: changed }) => (
              <li
                key={operation}
                className={cn(
                  "rounded-md px-1.5 py-0.5 text-xs font-medium tabular-nums",
                  OPERATION_STYLES[operation],
                )}
              >
                {m(FILE_OPERATION_LABELS[operation])} {changed}
              </li>
            ))}
          </ul>
          <div className="flex flex-col gap-1">
            {groups.map((group) => (
              <FileGroup
                key={group.folder}
                group={group}
                threadId={agent.threadId}
                shared={shared}
                startsOpen={agent.files.length <= OPEN_FILES_LIMIT || groups.length === 1}
              />
            ))}
          </div>
        </>
      ) : null}
      <HiddenFiles count={count - agent.files.length} />
    </section>
  );
}

/** Whether this is the main agent or a helper, its model, and what it is doing. */
function AgentIdentity({
  environmentId,
  agent,
}: {
  environmentId: EnvironmentId;
  agent: OrchestrationV2AgentFileChanges;
}) {
  const gt = useGT();
  const m = useMessages();
  const thread = useThreadShell({ environmentId, threadId: agent.threadId });
  const providers = useEnvironmentProvidersIgnoringCheckedAt().get(environmentId);
  const isHelper = agent.depth > 0 || thread?.lineage.relationshipToParent === "subagent";
  const modelSelection = thread?.modelSelection ?? agent.modelSelection;
  const provider =
    providers?.find(
      (candidate) =>
        candidate.instanceId ===
        (thread?.runtime?.providerInstanceId ??
          thread?.providerInstanceId ??
          modelSelection?.instanceId),
    ) ?? null;
  const state = thread ? agentMapThreadState(thread) : null;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
      <span
        className={cn(
          "flex items-center gap-1 rounded-md px-1.5 py-0.5 font-medium",
          isHelper ? HELPER_STYLES.tag : "bg-info/12 text-info-foreground",
        )}
      >
        {isHelper ? (
          <BotIcon aria-hidden className="size-3" />
        ) : (
          <CrownIcon aria-hidden className="size-3" />
        )}
        {isHelper ? gt`Helper` : gt`Main agent`}
      </span>
      {modelSelection ? (
        <span className="flex min-w-0 items-center gap-1.5">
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
            {resolveSubagentMetadata({ model: null, modelSelection, provider }, m).modelLabel}
          </span>
        </span>
      ) : null}
      {state ? (
        <span className={AGENT_MAP_TONE_STYLES[state.tone].text}>
          {m(AGENT_MAP_STATUS_LABELS[state.status])}
        </span>
      ) : null}
    </div>
  );
}

function FileGroup({
  group,
  threadId,
  shared,
  startsOpen,
}: {
  group: AgentFileGroup;
  threadId: ThreadId;
  shared: ReadonlyMap<string, ReadonlyArray<OrchestrationV2AgentFileChanges>>;
  startsOpen: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const sharedCount = group.files.filter(({ file }) => shared.has(file.path)).length;
  return (
    <Collapsible defaultOpen={startsOpen}>
      <CollapsibleTrigger className="group/folder flex w-full min-w-0 items-center gap-1.5 rounded-md px-1 py-1 text-start text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
        <ChevronRightIcon
          aria-hidden
          className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-panel-open/folder:rotate-90 motion-reduce:transition-none"
        />
        <FolderIcon aria-hidden className="size-3.5 shrink-0 fill-info/20 text-info" />
        <span className="flex min-w-0 flex-1 font-medium">
          {group.folder === "" ? gt`Top folder` : <MiddleTruncate value={group.folder} />}
        </span>
        {sharedCount > 0 ? (
          <UsersIcon
            role="img"
            aria-label={gt`${plural({ count: sharedCount }, { one: part`${{ count: sharedCount }} file was changed by more than one agent.`, other: part`${{ count: sharedCount }} files were changed by more than one agent.` })}`}
            className="size-3.5 shrink-0 text-warning-foreground"
          />
        ) : null}
        <span className="shrink-0 text-muted-foreground tabular-nums">{group.files.length}</span>
      </CollapsibleTrigger>
      <CollapsiblePanel>
        <ul className="ms-2.5 flex flex-col gap-1 border-s py-1 ps-3.5">
          {group.files.map(({ file, name }) => {
            const operation = file.operation ?? "changed";
            const others = (shared.get(file.path) ?? [])
              .filter((other) => other.threadId !== threadId)
              .map((other) => other.title)
              .join(", ");
            return (
              <li key={file.path} className="flex min-w-0 flex-col text-xs">
                <span className="flex min-w-0 items-center gap-2">
                  <span className="flex min-w-0 flex-1 font-mono">
                    <MiddleTruncate value={name} />
                  </span>
                  {file.byCommand ? (
                    <TerminalIcon
                      role="img"
                      aria-label={gt`by command`}
                      className="size-3 shrink-0 text-muted-foreground"
                    />
                  ) : null}
                  <span
                    className={cn(
                      "shrink-0 rounded px-1.5 py-px font-medium tabular-nums",
                      OPERATION_STYLES[operation],
                    )}
                  >
                    {m(FILE_OPERATION_LABELS[operation])}
                    {file.edits > 1 ? ` ×${file.edits}` : ""}
                  </span>
                  <span className="min-w-14 shrink-0 text-end text-muted-foreground tabular-nums">
                    <RelativeTime timestamp={file.changedAt} />
                  </span>
                </span>
                {others ? (
                  <span className="text-warning-foreground">{gt`Also changed by ${{ others }}`}</span>
                ) : null}
              </li>
            );
          })}
        </ul>
      </CollapsiblePanel>
    </Collapsible>
  );
}

/** Stands where helpers would be, so a lone agent's window explains itself. */
function NoHelpers() {
  return (
    <section
      className={cn(
        "ms-4 flex items-start gap-2.5 rounded-xl border border-dashed px-3.5 py-3",
        HELPER_STYLES.empty,
      )}
    >
      <BotIcon aria-hidden className={cn("mt-0.5 size-4 shrink-0", HELPER_STYLES.icon)} />
      <div className="flex flex-col gap-0.5">
        <h3 className="text-sm font-medium">
          <T>No helpers</T>
        </h3>
        <p className="text-xs text-muted-foreground">
          <T>
            This agent did all the work itself. If it starts helpers, each one is listed here with
            its own files.
          </T>
        </p>
      </div>
    </section>
  );
}
