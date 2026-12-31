import type { AgentMapNode } from "@linecamp/client-runtime/state/agent-map";
import {
  agentMapFileTargets,
  FILE_OPERATION_LABELS,
  filePathFromFolder,
  filesChangedByMany,
} from "@linecamp/client-runtime/state/agent-map-files";
import type { EnvironmentId, ThreadId } from "@linecamp/contracts/baseSchemas";
import type {
  OrchestrationV2AgentFileChanges,
  OrchestrationV2ThreadFileChanges,
} from "@linecamp/contracts/orchestrationV2";
import { part, plural, T, useGT, useMessages } from "gt-react-native";
import { ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { Sheet } from "../../components/ui/Sheet";
import { useServerConfigs } from "../../state/entities";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";

/** The files a box's agent and its helpers changed. Mount only while open. */
export function AgentMapFilesSheet(props: {
  readonly node: AgentMapNode;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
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
        {agentMapFileTargets(props.node).map((target) => (
          <ThreadFiles key={`${target.environmentId}:${target.threadId}`} {...target} />
        ))}
      </ScrollView>
    </Sheet>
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
    <View className="gap-5">
      {shared.size > 0 ? (
        <Text className="font-lc-medium text-sm text-adaptive-amber-700-300">
          {gt`${plural({ count: shared.size }, { one: part`${{ count: shared.size }} file was changed by more than one agent.`, other: part`${{ count: shared.size }} files were changed by more than one agent.` })}`}
        </Text>
      ) : null}
      {data.agents.map((agent) => (
        <AgentFiles key={agent.threadId} agent={agent} shared={shared} />
      ))}
      {data.folderFiles.length > 0 ? (
        <View className="gap-2 border-t border-border pt-4">
          <Text className="font-lc-bold text-sm text-foreground">
            <T>Also changed in the folder</T>
          </Text>
          <Text className="font-sans text-xs text-foreground-secondary">
            <T>
              Git saw these change while the agents worked. A script one of them ran may have
              written them, or someone else in the same folder.
            </T>
          </Text>
          {data.folderFiles.map((file) => (
            <View key={`${file.folder}:${file.path}`}>
              <Text selectable className="font-mono text-xs text-foreground">
                {file.path}
              </Text>
              <Text className="font-sans text-xs text-foreground-secondary">
                {gt`While working: ${{ during: file.duringThreadIds.flatMap((id) => titles.get(id) ?? []).join(", ") }}`}
              </Text>
            </View>
          ))}
          <HiddenFiles count={data.folderFileCount - data.folderFiles.length} />
        </View>
      ) : null}
      <Text className="font-sans text-xs text-foreground-secondary">
        <T>A file that a script wrote can be missing from an agent’s list.</T>
      </Text>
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

function AgentFiles(props: {
  readonly agent: OrchestrationV2AgentFileChanges;
  readonly shared: ReadonlyMap<string, ReadonlyArray<OrchestrationV2AgentFileChanges>>;
}) {
  const gt = useGT();
  const m = useMessages();
  const { agent } = props;
  const count = agent.fileCount;
  return (
    <View className="gap-1.5" style={{ marginStart: Math.min(agent.depth, 4) * 12 }}>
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
      {agent.files.length > 0 ? (
        <View className="gap-2 border-l border-border ps-3">
          {agent.files.map((file) => {
            const others = (props.shared.get(file.path) ?? [])
              .filter((other) => other.threadId !== agent.threadId)
              .map((other) => other.title)
              .join(", ");
            return (
              <View key={file.path}>
                <Text selectable className="font-mono text-xs text-foreground">
                  {filePathFromFolder(file.path, agent.folder)}
                </Text>
                <Text className="font-sans text-xs text-foreground-secondary">
                  {m(FILE_OPERATION_LABELS[file.operation ?? "changed"])}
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
      <HiddenFiles count={count - agent.files.length} />
    </View>
  );
}
