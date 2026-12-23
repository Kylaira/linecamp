import { AsyncResult } from "effect/reactivity";
import { uuidv4 as randomUUID } from "../../lib/uuid";
import { assignmentStatusLabel, assignmentProgress } from "@linecamp/client-runtime/verified-tasks";
import { RegistryContext, useAtomValue, useAtomRefresh } from "@effect/atom-react";
import { ThreadId, type AgentAssignmentReceipt, type EnvironmentId } from "@linecamp/contracts";
import { useContext, useState, useSyncExternalStore } from "react";
import { serverEnvironment } from "../../state/server";
import { VerifiedTaskForm } from "./VerifiedTaskForm";
import { View, Pressable } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { msg, useMessages } from "gt-react-native";
import { StackActions, useNavigation } from "@react-navigation/native";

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
  const [selected, setSelected] = useState("");
  const [choosing, setChoosing] = useState(false);
  const canAssign = useAtomValue(
    serverEnvironment.agentAssignmentsAccept.permissionAtom(environmentId),
  );
  const [after, setAfterState] = useState<string | null>(null);
  const setAfter = (value: string | null) => {
    setAfterState(value);
    void controller.refresh(roomId, value);
  };
  const access = view.access;
  const candidates = view.profiles.filter(
    (p) => p.archivedAt === null && (memberIds === undefined || memberIds.includes(p.id)),
  );
  const profile = candidates.find((p) => p.id === selected);
  const refresh = () => {
    serverEnvironment.refreshRoomAccess(registry, environmentId);
    void controller.refresh(roomId, after);
  };
  if (access !== "allowed") return null;
  return (
    <View className="gap-3">
      <Text>{m(msg("Agent assignments"))}</Text>
      {!archived && canAssign ? (
        <Pressable
          className="min-h-11 justify-center rounded border border-border-subtle px-3"
          onPress={() => setChoosing(!choosing)}
        >
          <Text>{m(msg("Assign task"))}</Text>
        </Pressable>
      ) : null}
      {choosing ? <Text>{m(msg("Choose an agent for this task."))}</Text> : null}
      {choosing && !archived && canAssign
        ? candidates.map((p) => (
            <Pressable
              className="min-h-11 justify-center rounded border border-border-subtle px-3"
              key={p.id}
              onPress={() => setSelected(p.id)}
            >
              <Text>{p.name}</Text>
            </Pressable>
          ))
        : null}
      {choosing && !archived && canAssign && profile ? (
        <VerifiedTaskForm
          key={profile.id}
          environmentId={environmentId}
          assignment={{ profile, ...(roomId === undefined ? {} : { roomId }) }}
          onCreated={refresh}
        />
      ) : null}
      <Pressable
        className="min-h-11 justify-center rounded border border-border-subtle px-3"
        onPress={refresh}
      >
        <Text>{m(msg("Refresh"))}</Text>
      </Pressable>
      {!view.error ? (
        <>
          {view.assignments.map((receipt) => (
            <AssignmentRow
              key={receipt.id}
              environmentId={environmentId}
              receipt={receipt}
              status={
                liveRuns?.find((run) => run.runId === receipt.workflowRunId)?.status ??
                view.statuses[receipt.workflowRunId] ??
                "…"
              }
            />
          ))}
          {after !== null ? (
            <Pressable
              className="min-h-11 justify-center rounded border border-border-subtle px-3"
              onPress={() => setAfter(null)}
            >
              <Text>{m(msg("First page"))}</Text>
            </Pressable>
          ) : null}
          {view.next !== null ? (
            <Pressable
              className="min-h-11 justify-center rounded border border-border-subtle px-3"
              onPress={() => setAfter(view.next)}
            >
              <Text>{m(msg("Next page"))}</Text>
            </Pressable>
          ) : null}
        </>
      ) : (
        <Text>{m(msg("Assignment history unavailable. Refresh to retry."))}</Text>
      )}
    </View>
  );
}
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
  const navigation = useNavigation();
  return (
    <View>
      <Pressable
        onPress={() =>
          navigation.dispatch(
            StackActions.push("WorkflowRun", { environmentId, runId: receipt.workflowRunId }),
          )
        }
      >
        <Text>
          {receipt.profile.name} · {receipt.task.outcome} · {assignmentStatusLabel(status, m)}
        </Text>
      </Pressable>
      <Pressable
        className="min-h-11 justify-center rounded border border-border-subtle px-3"
        onPress={() => setExpanded(!expanded)}
      >
        <Text>{m(msg("Task details"))}</Text>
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
  const navigation = useNavigation();
  const query = serverEnvironment.workflowRun({ environmentId, input: { runId } });
  const result = useAtomValue(query);
  const refresh = useAtomRefresh(query);
  const detail = AsyncResult.getOrElse(result, () => null);
  const progress = detail ? assignmentProgress(detail, m) : null;
  return (
    <View>
      <Text>{progress?.label ?? m(msg("Loading task details…"))}</Text>
      {result._tag === "Failure" ? (
        <Text>{m(msg("Task details unavailable. Retry to reconnect."))}</Text>
      ) : null}
      <Pressable
        className="min-h-11 justify-center rounded border border-border-subtle px-3"
        onPress={refresh}
      >
        <Text>{m(msg("Refresh"))}</Text>
      </Pressable>
      {progress?.blocker ? <Text>{progress.blocker}</Text> : null}
      {progress?.evidence ? <Text>{progress.evidence}</Text> : null}
      {progress?.remote?.threadId ? (
        <View>
          <Pressable
            className="min-h-11 justify-center px-3"
            onPress={() => {
              if (progress.remote?.threadId)
                navigation.dispatch(
                  StackActions.push("LinkedThread", {
                    viaEnvironmentId: environmentId,
                    environmentId: progress.remote.environmentId,
                    threadId: ThreadId.make(progress.remote.threadId),
                    label: progress.remote.environmentId,
                    title: null,
                  }),
                );
            }}
          >
            <Text>{m(msg("Open agent thread"))}</Text>
          </Pressable>
          <Text>
            {m(msg("Review approvals on the remote machine. Connect to interact if prompted."))}
          </Text>
        </View>
      ) : null}
      <Text>{m(msg("Open task to review, resume or cancel"))}</Text>
    </View>
  );
}
