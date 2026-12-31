import type { AgentMapNode } from "@linecamp/client-runtime/state/agent-map";
import {
  agentMapFileTargets,
  FILE_OPERATION_LABELS,
  filePathFromFolder,
  filesChangedByMany,
} from "@linecamp/client-runtime/state/agent-map-files";
import type { EnvironmentThreadShell } from "@linecamp/client-runtime/state/shell";
import type { EnvironmentId, ThreadId } from "@linecamp/contracts/baseSchemas";
import type {
  OrchestrationV2AgentFileChanges,
  OrchestrationV2ThreadFileChanges,
} from "@linecamp/contracts/orchestrationV2";
import { Link } from "@tanstack/react-router";
import { plural, part, T, useGT, useMessages } from "gt-react";
import { FilePenIcon } from "lucide-react";
import { useState } from "react";

import { useServerConfigs } from "../../state/entities";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import { buildThreadRouteParams } from "../../threadRoutes";
import { RelativeTime } from "../RelativeTime";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { MiddleTruncate } from "../ui/middle-truncate";

/** Opens the files a box's agent and its helpers changed. Loads only while open. */
export function AgentMapFilesButton({ node }: { node: AgentMapNode<EnvironmentThreadShell> }) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const { environmentId, title } = node.thread;
  const supported =
    useServerConfigs().get(environmentId)?.environment.capabilities.threadFileChanges === true;
  if (!supported) return null;
  const label = gt`Files changed`;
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
            ? agentMapFileTargets(node).map((target) => (
                <ThreadFiles key={`${target.environmentId}:${target.threadId}`} {...target} />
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
    <div className="flex flex-col gap-5">
      {shared.size > 0 ? (
        <p className="rounded-lg border border-warning/32 bg-warning-surface px-3 py-2 text-sm text-warning-foreground">
          {gt`${plural({ count: shared.size }, { one: part`${{ count: shared.size }} file was changed by more than one agent.`, other: part`${{ count: shared.size }} files were changed by more than one agent.` })}`}
        </p>
      ) : null}
      {data.agents.map((agent) => (
        <AgentFiles
          key={agent.threadId}
          environmentId={props.environmentId}
          agent={agent}
          shared={shared}
        />
      ))}
      {data.folderFiles.length > 0 ? (
        <section className="flex flex-col gap-2 border-t pt-4">
          <h3 className="text-sm font-medium">
            <T>Also changed in the folder</T>
          </h3>
          <p className="text-xs text-muted-foreground">
            <T>
              Git saw these change while the agents worked. A script one of them ran may have
              written them, or someone else in the same folder.
            </T>
          </p>
          <ul className="flex flex-col gap-1">
            {data.folderFiles.map((file) => {
              const during = file.duringThreadIds.flatMap((id) => titles.get(id) ?? []).join(", ");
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
                  <span className="truncate text-muted-foreground">{gt`While working: ${{ during }}`}</span>
                </li>
              );
            })}
          </ul>
          <HiddenFiles count={hiddenFolderFiles} />
        </section>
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

function AgentFiles({
  environmentId,
  agent,
  shared,
}: {
  environmentId: EnvironmentId;
  agent: OrchestrationV2AgentFileChanges;
  shared: ReadonlyMap<string, ReadonlyArray<OrchestrationV2AgentFileChanges>>;
}) {
  const gt = useGT();
  const m = useMessages();
  const count = agent.fileCount;
  return (
    <section
      aria-label={agent.title}
      className="flex min-w-0 flex-col gap-1.5"
      // Deep families would run out of room on a phone.
      style={{ marginInlineStart: Math.min(agent.depth, 4) * 16 }}
    >
      <div className="flex min-w-0 items-baseline gap-3">
        <h3 className="min-w-0 flex-1 truncate text-sm font-medium">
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
      {agent.files.length > 0 ? (
        <ul className="flex flex-col gap-1 border-s ps-3">
          {agent.files.map((file) => {
            const others = (shared.get(file.path) ?? [])
              .filter((other) => other.threadId !== agent.threadId)
              .map((other) => other.title)
              .join(", ");
            return (
              <li key={file.path} className="flex min-w-0 flex-col text-xs">
                <span className="flex min-w-0 items-baseline gap-3">
                  <span className="flex min-w-0 flex-1 font-mono">
                    <MiddleTruncate value={filePathFromFolder(file.path, agent.folder)} />
                  </span>
                  <span className="shrink-0 text-muted-foreground tabular-nums">
                    {m(FILE_OPERATION_LABELS[file.operation ?? "changed"])}
                    {file.byCommand ? " · " + gt`by command` : ""}
                    {file.edits > 1 ? ` ×${file.edits}` : ""}
                    {" · "}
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
      ) : null}
      <HiddenFiles count={count - agent.files.length} />
    </section>
  );
}
