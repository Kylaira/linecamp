import { useOpenWorkflowThread } from "./WorkflowSubject";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { randomUUID } from "../../platform/native";
import { assignmentStatusLabel, assignmentProgress } from "@linecamp/client-runtime/verified-tasks";
import { RegistryContext, useAtomValue, useAtomRefresh } from "@effect/atom-react";
import type { AgentAssignmentReceipt } from "@linecamp/contracts/agentAssignment";
import { type EnvironmentId, ThreadId } from "@linecamp/contracts/baseSchemas";
import { useContext, useState, useSyncExternalStore } from "react";
import { serverEnvironment } from "../../state/server";
import { VerifiedTaskForm } from "./VerifiedTaskForm";
import { Text, View } from "nitro-ui-renderer";
import { Pressable } from "../../ui/Pressable";
import { msg } from "gt-i18n";
import { useMessages } from "../../i18n/messages";
import { type StackNavigationProp, useNavigation } from "nitro-ui-navigation";
import type { DetailRoutes } from "../../routes";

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
    <View layout={{ gap: 12 }}>
      <Text>{m(msg("Agent assignments"))}</Text>
      {!archived && canAssign ? (
        <Pressable
          layout={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12 }}
          onPress={() => setChoosing(!choosing)}
        >
          <Text>{m(msg("Assign task"))}</Text>
        </Pressable>
      ) : null}
      {choosing ? <Text>{m(msg("Choose an agent for this task."))}</Text> : null}
      {choosing && !archived && canAssign
        ? candidates.map((p) => (
            <Pressable
              layout={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12 }}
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
        layout={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12 }}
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
              layout={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12 }}
              onPress={() => setAfter(null)}
            >
              <Text>{m(msg("First page"))}</Text>
            </Pressable>
          ) : null}
          {view.next !== null ? (
            <Pressable
              layout={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12 }}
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
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  return (
    <View>
      <Pressable
        onPress={() =>
          navigation.push("WorkflowRun", {
            environmentId,
            runId: receipt.workflowRunId,
            title: receipt.task.outcome,
          })
        }
      >
        <Text>
          {receipt.profile.name} · {receipt.task.outcome} · {assignmentStatusLabel(status, m)}
        </Text>
      </Pressable>
      <Pressable
        layout={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12 }}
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
  const openThread = useOpenWorkflowThread();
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
        layout={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12 }}
        onPress={refresh}
      >
        <Text>{m(msg("Refresh"))}</Text>
      </Pressable>
      {progress?.blocker ? <Text>{progress.blocker}</Text> : null}
      {progress?.evidence ? <Text>{progress.evidence}</Text> : null}
      {progress?.remote?.threadId ? (
        <View>
          <Pressable
            layout={{ minHeight: 44, padding: 12 }}
            onPress={() => {
              if (progress.remote?.threadId)
                openThread(
                  {
                    kind: "linked",
                    viaEnvironmentId: environmentId,
                    label: progress.remote.environmentId,
                    ref: {
                      environmentId: progress.remote.environmentId,
                      threadId: ThreadId.make(progress.remote.threadId),
                    },
                  },
                  progress.remote.environmentId,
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
