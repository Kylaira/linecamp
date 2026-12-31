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
import { resolveSubagentMetadata } from "@linecamp/client-runtime/state/subagent-display";
import type { EnvironmentId, ThreadId } from "@linecamp/contracts/baseSchemas";
import type {
  OrchestrationV2AgentFileChanges,
  OrchestrationV2ThreadFileChanges,
} from "@linecamp/contracts/orchestrationV2";
import { part, plural, T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ProviderIcon } from "../../components/ProviderIcon";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Sheet } from "../../components/ui/Sheet";
import { cn } from "../../lib/cn";
import { useServerConfigs, useThreadShell } from "../../state/entities";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";

/** The files a box's agent and its helpers changed. Mount only while open. */
export function AgentMapFilesSheet(props: {
  readonly node: AgentMapNode;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const targets = agentMapFileTargets(props.node);
  return (
    <Sheet title={gt`Files changed`} onClose={props.onClose}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{
          gap: 20,
          paddingHorizontal: 20,
          paddingTop: 12,
          paddingBottom: Math.max(20, insets.bottom),
        }}
      >
        {targets.map((target) => (
          <ThreadFiles
            key={`${target.environmentId}:${target.threadId}`}
            {...target}
            alone={targets.length === 1}
          />
        ))}
      </ScrollView>
    </Sheet>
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
      <Text className="font-sans text-sm text-foreground-secondary">
        <T>This helper’s computer needs a newer LineCamp to list changed files.</T>
      </Text>
    );
  }
  const { data } = query;
  if (data === null) {
    return query.error === null ? (
      <Text className="font-sans text-sm text-foreground-secondary">
        <T>Loading…</T>
      </Text>
    ) : (
      <Text selectable className="font-sans text-sm text-danger-foreground">
        {query.error}
      </Text>
    );
  }
  const shared = filesChangedByMany(data.agents);
  const titles = new Map(data.agents.map((agent) => [agent.threadId, agent.title]));
  return (
    <View className="gap-3">
      {shared.size > 0 ? (
        <Text className="font-lc-medium text-sm text-adaptive-amber-700-300">
          {gt`${plural({ count: shared.size }, { one: part`${{ count: shared.size }} file was changed by more than one agent.`, other: part`${{ count: shared.size }} files were changed by more than one agent.` })}`}
        </Text>
      ) : null}
      {data.agents.map((agent) => (
        <AgentFiles
          key={agent.threadId}
          environmentId={props.environmentId}
          agent={agent}
          shared={shared}
        />
      ))}
      {props.alone && data.agents.length === 1 ? <NoHelpers /> : null}
      {data.folderFiles.length > 0 ? <FolderFiles data={data} titles={titles} /> : null}
      <Text className="font-sans text-xs text-foreground-secondary">
        <T>A file that a script wrote can be missing from an agent’s list.</T>
      </Text>
    </View>
  );
}

function FolderFiles({
  data,
  titles,
}: {
  readonly data: OrchestrationV2ThreadFileChanges;
  readonly titles: ReadonlyMap<ThreadId, string>;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(data.folderFiles.length <= OPEN_FILES_LIMIT);
  return (
    <View className="gap-2 rounded-2xl border border-border bg-card p-3.5">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        className="flex-row items-center gap-2 active:opacity-60"
        hitSlop={6}
        onPress={() => setOpen(!open)}
      >
        <SymbolView
          name={open ? "chevron.down" : "chevron.right"}
          size={11}
          tintColorClassName="accent-foreground-muted"
          type="monochrome"
        />
        <Text className="min-w-0 flex-1 font-lc-bold text-sm text-foreground">
          <T>Also changed in the folder</T>
        </Text>
        <Text className="font-sans text-xs text-foreground-secondary">{data.folderFileCount}</Text>
      </Pressable>
      <Text className="font-sans text-xs text-foreground-secondary">
        <T>
          Git saw these change while the agents worked. A script one of them ran may have written
          them, or someone else in the same folder.
        </T>
      </Text>
      {open ? (
        <>
          {data.folderFiles.map((file) => (
            <View key={`${file.folder}:${file.path}`}>
              <Text selectable className="font-mono text-xs text-foreground">
                {file.path}
              </Text>
              {data.agents.length > 1 ? (
                <Text className="font-sans text-xs text-foreground-secondary">
                  {gt`While working: ${{ during: file.duringThreadIds.flatMap((id) => titles.get(id) ?? []).join(", ") }}`}
                </Text>
              ) : null}
            </View>
          ))}
          <HiddenFiles count={data.folderFileCount - data.folderFiles.length} />
        </>
      ) : null}
    </View>
  );
}

function HiddenFiles({ count }: { readonly count: number }) {
  const gt = useGT();
  if (count <= 0) return null;
  return (
    <Text className="font-sans text-xs text-foreground-secondary">
      {gt`${plural({ count }, { one: part`${{ count }} older file is not shown.`, other: part`${{ count }} older files are not shown.` })}`}
    </Text>
  );
}

const OPERATION_LOOKS: Record<keyof typeof FILE_OPERATION_LABELS, string> = {
  create: "text-adaptive-emerald-600-400",
  edit: "text-adaptive-sky-600-400",
  changed: "text-adaptive-violet-600-400",
  move: "text-adaptive-fuchsia-600-300",
  delete: "text-adaptive-rose-600-400",
};

function AgentFiles(props: {
  readonly environmentId: EnvironmentId;
  readonly agent: OrchestrationV2AgentFileChanges;
  readonly shared: ReadonlyMap<string, ReadonlyArray<OrchestrationV2AgentFileChanges>>;
}) {
  const gt = useGT();
  const m = useMessages();
  const { agent } = props;
  const count = agent.fileCount;
  const groups = groupFilesByFolder(agent.files, agent.folder);
  return (
    <View
      className="gap-2.5 rounded-2xl border border-border bg-card p-3.5"
      style={{ marginStart: Math.min(agent.depth, 4) * 12 }}
    >
      <View className="gap-1">
        <View className="flex-row items-baseline gap-3">
          <Text className="min-w-0 flex-1 font-lc-bold text-sm text-foreground" numberOfLines={2}>
            {agent.title}
          </Text>
          <Text className="font-sans text-xs text-foreground-secondary">
            {count === 0
              ? gt`None found`
              : gt`${plural({ count }, { one: part`${{ count }} file`, other: part`${{ count }} files` })}`}
          </Text>
        </View>
        <AgentIdentity environmentId={props.environmentId} agent={agent} />
      </View>
      {agent.files.length > 0 ? (
        <>
          <View className="flex-row flex-wrap gap-x-3 gap-y-1">
            {countFileOperations(agent.files).map(({ operation, count: changed }) => (
              <Text
                key={operation}
                className={cn("font-lc-bold text-xs", OPERATION_LOOKS[operation])}
              >
                {`${m(FILE_OPERATION_LABELS[operation])} ${changed}`}
              </Text>
            ))}
          </View>
          {groups.map((group) => (
            <FileGroup
              key={group.folder}
              group={group}
              threadId={agent.threadId}
              shared={props.shared}
              startsOpen={agent.files.length <= OPEN_FILES_LIMIT || groups.length === 1}
            />
          ))}
        </>
      ) : null}
      <HiddenFiles count={count - agent.files.length} />
    </View>
  );
}

/** Whether this is the main agent or a helper, its model, and what it is doing. */
function AgentIdentity(props: {
  readonly environmentId: EnvironmentId;
  readonly agent: OrchestrationV2AgentFileChanges;
}) {
  const gt = useGT();
  const m = useMessages();
  const { agent } = props;
  const thread = useThreadShell({ environmentId: props.environmentId, threadId: agent.threadId });
  const providers = useServerConfigs().get(props.environmentId)?.providers;
  const isHelper = agent.depth > 0 || thread?.lineage.relationshipToParent === "subagent";
  const modelSelection = thread?.modelSelection ?? agent.modelSelection;
  const provider = providers?.find(
    (candidate) =>
      candidate.instanceId ===
      (thread?.runtime?.providerInstanceId ??
        thread?.providerInstanceId ??
        modelSelection?.instanceId),
  );
  const details = [
    modelSelection
      ? resolveSubagentMetadata({ model: null, modelSelection, provider }, m).modelLabel
      : null,
    thread ? m(AGENT_MAP_STATUS_LABELS[agentMapThreadState(thread).status]) : null,
  ].filter(Boolean);
  return (
    <View className="flex-row items-center gap-1.5">
      <Text
        className={cn(
          "font-lc-bold text-xs",
          isHelper ? "text-adaptive-violet-600-400" : "text-adaptive-sky-600-400",
        )}
      >
        {isHelper ? gt`Helper` : gt`Main agent`}
      </Text>
      {provider ? (
        <ProviderIcon provider={provider.driver} iconUrl={provider.iconUrl} size={12} />
      ) : null}
      <Text
        className="min-w-0 flex-1 font-sans text-xs text-foreground-secondary"
        numberOfLines={1}
      >
        {details.join(" · ")}
      </Text>
    </View>
  );
}

function FileGroup(props: {
  readonly group: AgentFileGroup;
  readonly threadId: ThreadId;
  readonly shared: ReadonlyMap<string, ReadonlyArray<OrchestrationV2AgentFileChanges>>;
  readonly startsOpen: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const { group } = props;
  const [open, setOpen] = useState(props.startsOpen);
  const hasShared = group.files.some(({ file }) => props.shared.has(file.path));
  return (
    <View className="gap-2">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        className="flex-row items-center gap-2 active:opacity-60"
        hitSlop={6}
        onPress={() => setOpen(!open)}
      >
        <SymbolView
          name={open ? "chevron.down" : "chevron.right"}
          size={11}
          tintColorClassName="accent-foreground-muted"
          type="monochrome"
        />
        <Text className="min-w-0 flex-1 font-lc-medium text-xs text-foreground">
          {group.folder === "" ? gt`Top folder` : group.folder}
        </Text>
        <Text
          className={cn(
            "font-sans text-xs",
            hasShared ? "text-adaptive-amber-700-300" : "text-foreground-secondary",
          )}
        >
          {group.files.length}
        </Text>
      </Pressable>
      {open ? (
        <View className="ms-1.5 gap-2 border-l border-border ps-3">
          {group.files.map(({ file, name }) => {
            const operation = file.operation ?? "changed";
            const others = (props.shared.get(file.path) ?? [])
              .filter((other) => other.threadId !== props.threadId)
              .map((other) => other.title)
              .join(", ");
            return (
              <View key={file.path}>
                <Text selectable className="font-mono text-xs text-foreground">
                  {name}
                </Text>
                <Text className="font-sans text-xs text-foreground-secondary">
                  <Text className={cn("font-lc-medium text-xs", OPERATION_LOOKS[operation])}>
                    {m(FILE_OPERATION_LABELS[operation])}
                  </Text>
                  {file.byCommand ? " · " + gt`by command` : ""}
                  {file.edits > 1 ? ` ×${file.edits}` : ""}
                </Text>
                {others ? (
                  <Text className="font-sans text-xs text-adaptive-amber-700-300">
                    {gt`Also changed by ${{ others }}`}
                  </Text>
                ) : null}
              </View>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}

/** Stands where helpers would be, so a lone agent's sheet explains itself. */
function NoHelpers() {
  return (
    <View className="ms-3 gap-0.5 rounded-2xl border border-dashed border-border p-3.5">
      <Text className="font-lc-bold text-sm text-adaptive-violet-600-400">
        <T>No helpers</T>
      </Text>
      <Text className="font-sans text-xs text-foreground-secondary">
        <T>
          This agent did all the work itself. If it starts helpers, each one is listed here with its
          own files.
        </T>
      </Text>
    </View>
  );
}
