import * as AsyncResult from "effect/reactivity/AsyncResult";
import { randomUUID } from "../../lib/utils";
import { assignmentStatusLabel, assignmentProgress } from "@linecamp/client-runtime/verified-tasks";
import { RegistryContext, useAtomValue, useAtomRefresh } from "@effect/atom-react";
import type { AgentAssignmentReceipt } from "@linecamp/contracts/agentAssignment";
import { type EnvironmentId, ThreadId } from "@linecamp/contracts/baseSchemas";
import { useContext, useState, useSyncExternalStore } from "react";
import { serverEnvironment } from "../../state/server";
import { VerifiedTaskForm } from "./VerifiedTaskForm";
import { Button } from "../ui/button";
import { Link } from "@tanstack/react-router";
import { msg, useMessages } from "gt-react";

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
    <div className="flex flex-col items-start gap-3">
      <p>{m(msg("Agent assignments"))}</p>
      {!archived && canAssign ? (
        <Button onClick={() => setChoosing(!choosing)}>{m(msg("Assign task"))}</Button>
      ) : null}
      {choosing ? <p>{m(msg("Choose an agent for this task."))}</p> : null}
      {choosing && !archived && canAssign
        ? candidates.map((p) => (
            <Button key={p.id} onClick={() => setSelected(p.id)}>
              {p.name}
            </Button>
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
      <Button onClick={refresh}>{m(msg("Refresh"))}</Button>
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
            <Button onClick={() => setAfter(null)}>{m(msg("First page"))}</Button>
          ) : null}
          {view.next !== null ? (
            <Button onClick={() => setAfter(view.next)}>{m(msg("Next page"))}</Button>
          ) : null}
        </>
      ) : (
        <p>{m(msg("Assignment history unavailable. Refresh to retry."))}</p>
      )}
    </div>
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
  return (
    <div className="w-full space-y-2 rounded border p-3">
      <Link
        className="block break-words"
        to="/workflows"
        search={{ env: environmentId, run: receipt.workflowRunId }}
      >
        {receipt.profile.name} · {receipt.task.outcome} · {assignmentStatusLabel(status, m)}
      </Link>
      <Button variant="outline" onClick={() => setExpanded(!expanded)}>
        {m(msg("Task details"))}
      </Button>
      {expanded ? (
        <AssignmentEvidence environmentId={environmentId} runId={receipt.workflowRunId} />
      ) : null}
    </div>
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
  const query = serverEnvironment.workflowRun({ environmentId, input: { runId } });
  const result = useAtomValue(query);
  const refresh = useAtomRefresh(query);
  const detail = AsyncResult.getOrElse(result, () => null);
  const progress = detail ? assignmentProgress(detail, m) : null;
  return (
    <div className="space-y-2 text-sm">
      <p>{progress?.label ?? m(msg("Loading task details…"))}</p>
      {result._tag === "Failure" ? (
        <p role="alert">{m(msg("Task details unavailable. Retry to reconnect."))}</p>
      ) : null}
      <Button variant="outline" onClick={refresh}>
        {m(msg("Refresh"))}
      </Button>
      {progress?.blocker ? (
        <p className="whitespace-pre-wrap break-words">{progress.blocker}</p>
      ) : null}
      {progress?.evidence ? (
        <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words">
          {progress.evidence}
        </pre>
      ) : null}
      {progress?.remote?.threadId ? (
        <div className="space-y-2">
          <Link
            to="/linked/$viaEnvironmentId/$linkedEnvironmentId/$linkedThreadId"
            params={{
              viaEnvironmentId: environmentId,
              linkedEnvironmentId: progress.remote.environmentId,
              linkedThreadId: ThreadId.make(progress.remote.threadId),
            }}
          >
            {m(msg("Open agent thread"))}
          </Link>
          <p>
            {m(msg("Review approvals on the remote machine. Connect to interact if prompted."))}
          </p>
        </div>
      ) : null}
      <Link to="/workflows" search={{ env: environmentId, run: runId }}>
        {m(msg("Open task to review, resume or cancel"))}
      </Link>
    </div>
  );
}
