import * as Atom from "effect/reactivity/Atom";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { randomUUID } from "../../lib/utils";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  newVerifiedTaskDraft,
  profileAssignmentRequest,
  parseVerifiedTaskDraft,
  verifiedTaskFields,
  verifiedTaskModels,
  verifiedTaskRuntimeModes,
  verifiedTaskUnavailable,
} from "@linecamp/client-runtime/verified-tasks";
import type { AgentProfile } from "@linecamp/contracts/agentProfile";
import type { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import type { RuntimeMode } from "@linecamp/contracts/providerPolicy";
import { useState, useRef, useContext } from "react";
import { useGT, useMessages } from "gt-react";
import { serverEnvironment } from "../../state/server";
import { useProjects } from "../../state/entities";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

const emptyProjects = Atom.make(AsyncResult.initial<never, never>(false));

export function VerifiedTaskForm({
  environmentId,
  onCreated,
  assignment,
}: {
  readonly environmentId: EnvironmentId;
  readonly assignment?: { readonly profile: AgentProfile; readonly roomId?: string };
  readonly onCreated: (runId: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const assignmentRegistry = useContext(RegistryContext);
  const assignmentController = assignment
    ? serverEnvironment.assignmentController(
        assignmentRegistry,
        environmentId,
        randomUUID,
        serverEnvironment.roomController(assignmentRegistry, environmentId, randomUUID),
        assignment.roomId,
      )
    : undefined;
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const permitted = useAtomValue(
    (assignment
      ? serverEnvironment.agentAssignmentsAccept
      : serverEnvironment.startVerifiedTask
    ).permissionAtom(environmentId),
  );
  const localProjects = useProjects().filter(
    (project) => project.environmentId === environmentId && project.archivedAt == null,
  );
  const [open, setOpen] = useState(assignment !== undefined);
  const [draft, setDraft] = useState(newVerifiedTaskDraft);
  const [projectId, setProjectId] = useState("");
  const [projectCursor, setProjectCursor] = useState<number | null>(null);
  const remote =
    assignment && assignment.profile.environmentId !== environmentId
      ? assignment.profile.environmentId
      : null;
  const remoteProjects = useAtomValue(
    remote && open
      ? serverEnvironment.agentProfilesRemoteProjects({
          environmentId,
          input: { environmentId: remote, cursor: projectCursor },
        })
      : emptyProjects,
  );
  const remotePage = AsyncResult.getOrElse(remoteProjects, () => null);
  const projects = remote ? (remotePage?.projects ?? []) : localProjects;

  const models = verifiedTaskModels(
    config,
    localProjects.find((project) => project.id === projectId) ?? null,
  );
  const [modelKey, setModelKey] = useState("");
  const [runtimeMode, setRuntimeMode] = useState<RuntimeMode>("approval-required");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestKey = useRef({ accepted: "", key: "" });
  const start = useAtomCommand(serverEnvironment.startVerifiedTask);
  const unavailable = verifiedTaskUnavailable(config);
  const submit = async () => {
    if (
      pending ||
      unavailable ||
      !permitted ||
      !projects.some((project) => project.id === projectId)
    )
      return;
    let input;
    try {
      input = parseVerifiedTaskDraft(
        draft,
        projectId,
        assignment?.profile.modelSelection ??
          models.find((model) => model.key === modelKey)?.selection ??
          null,
        assignment?.profile.runtimeModeCeiling ?? runtimeMode,
      );
    } catch {
      setError(
        gt`Check the outcome, criteria, project, model, command arguments, paths and numeric limits.`,
      );
      return;
    }
    const accepted = JSON.stringify([input, assignment?.profile.id, assignment?.roomId]);
    if (requestKey.current.accepted !== accepted)
      requestKey.current = { accepted, key: randomUUID() };
    setPending(true);
    setError(null);
    const result = assignment
      ? await assignmentController!.submit(
          profileAssignmentRequest(
            requestKey.current.key,
            assignment.profile,
            input,
            assignment.roomId,
          ),
        )
      : await start({
          environmentId,
          input: { input, idempotencyKey: requestKey.current.key },
        });
    setPending(false);
    if (result._tag === "Success") {
      requestKey.current = { accepted: "", key: "" };
      setOpen(false);
      onCreated("workflowRunId" in result.value ? result.value.workflowRunId : result.value.runId);
    } else
      setError(
        gt`The task could not be started. Check the connection and server permissions, then retry.`,
      );
  };
  return (
    <div className="max-h-[70dvh] shrink-0 space-y-3 overflow-y-auto p-4">
      <Button onClick={() => setOpen(!open)}>
        {assignment ? gt`Assign task` : gt`Verified task`}
      </Button>
      {open ? (
        <div className="max-w-xl space-y-3">
          <p>{gt`Create coding artifacts, then run your verification command in the project folder. Failed checks can start a fresh repair attempt.`}</p>
          {unavailable ? <p role="status">{m(unavailable)}</p> : null}
          {!permitted ? (
            <p role="status">{gt`Creating a task requires permission to run agents and terminal commands.`}</p>
          ) : null}
          {remote ? (
            <p>{gt`The project and verification command run on the agent’s remote machine. Its connection must allow verified tasks.`}</p>
          ) : null}
          {remoteProjects._tag === "Failure" ? (
            <p role="alert">{gt`Remote projects unavailable. Check the connection and reopen this form.`}</p>
          ) : null}
          {remotePage?.nextCursor != null ? (
            <Button
              onClick={() => {
                setProjectCursor(remotePage.nextCursor);
                setProjectId("");
              }}
            >{gt`Next projects`}</Button>
          ) : null}
          {projectCursor !== null ? (
            <Button
              onClick={() => {
                setProjectCursor(null);
                setProjectId("");
              }}
            >{gt`First projects`}</Button>
          ) : null}
          <label>
            {gt`Project`}
            <Select value={projectId} onValueChange={(value) => setProjectId(value ?? "")}>
              <SelectTrigger>
                <SelectValue>
                  {projects.find((project) => project.id === projectId)?.title ?? gt`Project`}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {projects.map((project) => (
                  <SelectItem key={project.id} value={project.id} label={project.title}>
                    {project.title}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </label>
          {assignment ? (
            <p>
              {assignment.profile.name} · {assignment.profile.modelSelection.model}
            </p>
          ) : (
            <>
              <label>
                {gt`Provider and model`}
                <Select value={modelKey} onValueChange={(value) => setModelKey(value ?? "")}>
                  <SelectTrigger>
                    <SelectValue>
                      {models.find((model) => model.key === modelKey)?.label ??
                        gt`Provider and model`}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {models.map((model) => (
                      <SelectItem key={model.key} value={model.key} label={model.label}>
                        {model.label}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </label>
              <label>
                {gt`Agent permissions`}
                <Select
                  value={runtimeMode}
                  onValueChange={(value) => {
                    if (value) setRuntimeMode(value);
                  }}
                >
                  <SelectTrigger>
                    <SelectValue>
                      {m(
                        verifiedTaskRuntimeModes.find((mode) => mode.value === runtimeMode)!.label,
                      )}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {verifiedTaskRuntimeModes.map((mode) => (
                      <SelectItem key={mode.value} value={mode.value}>
                        {m(mode.label)}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </label>
            </>
          )}
          {verifiedTaskFields.map((field) => (
            <label key={field.key} className="block">
              {m(field.label)}
              {["outcome", "criteria", "artifacts", "protectedPaths"].includes(field.key) ? (
                <Textarea
                  value={draft[field.key]}
                  disabled={pending}
                  onChange={(event) => setDraft({ ...draft, [field.key]: event.target.value })}
                />
              ) : (
                <Input
                  value={draft[field.key]}
                  disabled={pending}
                  onChange={(event) => setDraft({ ...draft, [field.key]: event.target.value })}
                />
              )}
            </label>
          ))}
          {error ? <p role="alert">{error}</p> : null}
          <Button
            disabled={pending || unavailable !== null || !permitted}
            onClick={() => void submit()}
          >
            {pending ? gt`Starting…` : gt`Start verified task`}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
