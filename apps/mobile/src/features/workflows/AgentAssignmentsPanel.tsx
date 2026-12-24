import { RegistryContext, useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { assignmentProgress, assignmentStatusLabel } from "@linecamp/client-runtime/verified-tasks";
import type { AgentAssignmentReceipt } from "@linecamp/contracts/agentAssignment";
import type { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, useMessages } from "gt-react-native";
import { useContext, useState, useSyncExternalStore } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListSection } from "../../components/ui/ListSection";
import { Menu } from "../../components/ui/Menu";
import { uuidv4 as randomUUID } from "../../lib/uuid";
import { serverEnvironment } from "../../state/server";
import { useOpenRoomThread, useOpenWorkflowRun } from "./useRooms";
import { VerifiedTaskForm } from "./VerifiedTaskForm";

export function AgentAssignmentsPanel(props: Parameters<typeof AssignmentContent>[0]) {
  const config = useAtomValue(serverEnvironment.configValueAtom(props.environmentId));
  return config?.environment.capabilities.agentAssignments === true ? (
    <AssignmentContent {...props} />
  ) : null;
}

function AssignmentContent({
  environmentId,
  roomId,
  memberIds,
  archived = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly roomId?: string;
  readonly memberIds?: ReadonlyArray<string>;
  readonly archived?: boolean;
}) {
  const m = useMessages();
  const registry = useContext(RegistryContext);
  const owner = serverEnvironment.roomController(registry, environmentId, randomUUID);
  const controller = serverEnvironment.assignmentController(
    registry,
    environmentId,
    randomUUID,
    owner,
    roomId,
  );
  const view = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const workflowUpdates = useAtomValue(
    serverEnvironment.workflowsLive({ environmentId, input: {} }),
  );
  const liveRuns = AsyncResult.getOrElse(workflowUpdates, () => null)?.runs;
  const [selected, setSelected] = useState<string | null>(null);
  const canAssign = useAtomValue(
    serverEnvironment.agentAssignmentsAccept.permissionAtom(environmentId),
  );
  const [after, setAfterState] = useState<string | null>(null);
  const setAfter = (value: string | null) => {
    setAfterState(value);
    void controller.refresh(roomId, value);
  };
  // An agent that runs in its own session takes work from room messages, not from this form.
  const candidates = view.profiles.filter(
    (profile) =>
      profile.archivedAt === null &&
      !profile.live &&
      (memberIds === undefined || memberIds.includes(profile.id)),
  );
  const profile = candidates.find((candidate) => candidate.id === selected);
  const refresh = () => {
    serverEnvironment.refreshRoomAccess(registry, environmentId);
    void controller.refresh(roomId, after);
  };
  if (view.access !== "allowed") return null;
  const offersAssign = !archived && canAssign && candidates.length > 0;
  const hasHistory = view.assignments.length > 0 || after !== null || view.next !== null;
  if (!offersAssign && !hasHistory && !view.error) return null;
  return (
    <>
      <ListSection title={m(msg("Agent assignments"))}>
        {view.error ? (
          <ListActionRow
            icon="arrow.clockwise"
            label={m(msg("Refresh"))}
            description={m(msg("Assignment history unavailable. Refresh to retry."))}
            onPress={refresh}
          />
        ) : (
          view.assignments.map((receipt) => (
            <View key={receipt.id} className="px-4 py-2.5">
              <AssignmentRow
                environmentId={environmentId}
                receipt={receipt}
                status={
                  liveRuns?.find((run) => run.runId === receipt.workflowRunId)?.status ??
                  view.statuses[receipt.workflowRunId] ??
                  "…"
                }
              />
            </View>
          ))
        )}
        {view.next !== null ? (
          <ListActionRow label={m(msg("Next page"))} onPress={() => setAfter(view.next)} />
        ) : null}
        {after !== null ? (
          <ListActionRow label={m(msg("First page"))} onPress={() => setAfter(null)} />
        ) : null}
        {offersAssign ? (
          <Menu
            title={m(msg("Choose an agent for this task."))}
            actions={candidates.map((candidate) => ({ id: candidate.id, title: candidate.name }))}
            onPressAction={({ nativeEvent }) => setSelected(nativeEvent.event)}
          >
            <ListActionRow icon="plus" label={m(msg("Assign task"))} onPress={() => {}} />
          </Menu>
        ) : null}
      </ListSection>
      {offersAssign && profile ? (
        <VerifiedTaskForm
          key={profile.id}
          environmentId={environmentId}
          assignment={{ profile, ...(roomId === undefined ? {} : { roomId }) }}
          onCreated={refresh}
          onClose={() => setSelected(null)}
        />
      ) : null}
    </>
  );
}

/** A task with its state. Opens in place to show the evidence. */
export function AssignmentRow({
  environmentId,
  receipt,
  status,
}: {
  readonly environmentId: EnvironmentId;
  readonly receipt: Pick<AgentAssignmentReceipt, "workflowRunId"> & {
    readonly profile: { readonly name: string };
    readonly task: { readonly outcome: string };
  };
  readonly status: string;
}) {
  const m = useMessages();
  const [expanded, setExpanded] = useState(false);
  return (
    <View className="gap-3">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        className="min-h-11 flex-row items-center gap-3 active:opacity-60"
        onPress={() => setExpanded(!expanded)}
      >
        <View className="min-w-0 flex-1 gap-0.5">
          <Text className="text-base text-foreground" numberOfLines={expanded ? undefined : 2}>
            {receipt.task.outcome}
          </Text>
          <Text className="text-xs text-foreground-muted" numberOfLines={1}>
            {receipt.profile.name} · {assignmentStatusLabel(status, m)}
          </Text>
        </View>
        <SymbolView
          name={expanded ? "chevron.down" : "chevron.right"}
          size={14}
          tintColorClassName="accent-chevron"
          type="monochrome"
          weight="semibold"
        />
      </Pressable>
      {expanded ? (
        <AssignmentEvidence environmentId={environmentId} runId={receipt.workflowRunId} />
      ) : null}
    </View>
  );
}

function AssignmentEvidence({
  environmentId,
  runId,
}: {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
}) {
  const m = useMessages();
  const openThread = useOpenRoomThread(environmentId);
  const openRun = useOpenWorkflowRun(environmentId);
  const query = serverEnvironment.workflowRun({ environmentId, input: { runId } });
  const result = useAtomValue(query);
  const refresh = useAtomRefresh(query);
  const detail = AsyncResult.getOrElse(result, () => null);
  const progress = detail ? assignmentProgress(detail, m) : null;
  const remote = progress?.remote;
  const remoteThreadId = remote?.threadId;
  return (
    <View className="gap-3">
      {result._tag === "Failure" ? (
        <>
          <ErrorBanner message={m(msg("Task details unavailable. Retry to reconnect."))} />
          <Button size="compact" label={m(msg("Refresh"))} onPress={refresh} />
        </>
      ) : (
        <Text className="text-sm text-foreground-muted">
          {progress?.label ?? m(msg("Loading task details…"))}
        </Text>
      )}
      {progress?.blocker ? <Text className="text-sm">{progress.blocker}</Text> : null}
      {progress?.evidence ? (
        <Text selectable className="font-mono text-xs">
          {progress.evidence}
        </Text>
      ) : null}
      {remote && remoteThreadId ? (
        <>
          <Text className="text-sm text-foreground-muted">
            {m(msg("Review approvals on the remote machine. Connect to interact if prompted."))}
          </Text>
          <Button
            size="compact"
            label={m(msg("Open agent thread"))}
            onPress={() =>
              openThread({
                threadId: remoteThreadId,
                environmentId: remote.environmentId,
                agentName: remote.environmentId,
              })
            }
          />
        </>
      ) : null}
      <Button
        size="compact"
        label={m(msg("Open task"))}
        accessibilityHint={m(msg("Open task to review, resume or cancel"))}
        onPress={() => openRun(runId)}
      />
    </View>
  );
}
