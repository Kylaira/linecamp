import * as Atom from "effect/reactivity/Atom";
import * as AsyncResult from "effect/reactivity/AsyncResult";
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
import { serverEnvironment } from "../../state/server";
import { msg, useMessages } from "gt-react-native";
import { View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListSection } from "../../components/ui/ListSection";
import { Notice } from "../../components/ui/Notice";
import { LabeledInput } from "./LabeledInput";
import { ProfileChoice } from "./ProfileChoice";
import { useProjects } from "../../state/entities";
import { useAtomCommand } from "../../state/use-atom-command";
import { uuidv4 as randomUUID } from "../../lib/uuid";

const emptyProjects = Atom.make(AsyncResult.initial<never, never>(false));

export function VerifiedTaskForm({
  environmentId,
  onCreated,
  onClose,
  assignment,
}: {
  readonly environmentId: EnvironmentId;
  readonly assignment?: { readonly profile: AgentProfile; readonly roomId?: string };
  readonly onCreated: () => void;
  readonly onClose?: () => void;
}) {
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
  const [created, setCreated] = useState(false);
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
    const selection =
      assignment?.profile.modelSelection ??
      models.find((model) => model.key === modelKey)?.selection ??
      null;
    const ceiling = assignment?.profile.runtimeModeCeiling ?? runtimeMode;
    let input;
    try {
      input = parseVerifiedTaskDraft(draft, projectId, selection, ceiling);
    } catch {
      setError(
        m(
          msg(
            "Check the outcome, criteria, project, model, command arguments, paths and numeric limits.",
          ),
        ),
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
    if (result._tag === "Success") {
      requestKey.current = { accepted: "", key: "" };
      setOpen(false);
      setCreated(true);
      onCreated();
    } else
      setError(
        m(
          msg(
            "The task could not be started. Check the connection and server permissions, then retry.",
          ),
        ),
      );
    setPending(false);
  };
  const title = m(assignment ? msg("Assign task") : msg("Verified task"));
  if (!open)
    return (
      <ListSection
        {...(created
          ? {
              footer: m(msg("Task started. Follow its progress in the workflow history below.")),
            }
          : {})}
      >
        <ListActionRow
          icon="plus"
          label={title}
          {...(config?.hostname ? { description: config.hostname } : {})}
          onPress={() => setOpen(true)}
        />
      </ListSection>
    );
  return (
    <View className="gap-4">
      <View className="gap-1 px-2">
        <Text textRole="headline" className="font-lc-bold">
          {title}
        </Text>
        <Text textRole="footnote" className="text-foreground-muted">
          {m(
            msg(
              "Create coding artifacts, then run your verification command in the project folder. Failed checks can start a fresh repair attempt.",
            ),
          )}
        </Text>
        {remote ? (
          <Text textRole="footnote" className="text-foreground-muted">
            {m(
              msg(
                "The project and verification command run on the agent’s remote machine. Its connection must allow verified tasks.",
              ),
            )}
          </Text>
        ) : null}
      </View>
      {unavailable ? <Notice message={m(unavailable)} /> : null}
      {!permitted ? (
        <Notice
          message={m(
            msg("Creating a task requires permission to run agents and terminal commands."),
          )}
        />
      ) : null}
      {remoteProjects._tag === "Failure" ? (
        <ErrorBanner
          message={m(
            msg("Remote projects unavailable. Check the connection and reopen this form."),
          )}
        />
      ) : null}
      <ListSection>
        <ProfileChoice
          label={m(msg("Project"))}
          items={projects.map((project) => ({ id: project.id, title: project.title }))}
          value={projectId}
          onSelect={setProjectId}
          disabled={pending}
        />
        {remotePage?.nextCursor != null ? (
          <ListActionRow
            label={m(msg("Next projects"))}
            onPress={() => {
              setProjectCursor(remotePage.nextCursor);
              setProjectId("");
            }}
          />
        ) : null}
        {projectCursor !== null ? (
          <ListActionRow
            label={m(msg("First projects"))}
            onPress={() => {
              setProjectCursor(null);
              setProjectId("");
            }}
          />
        ) : null}
        {assignment ? (
          <ListRowLayout
            label={assignment.profile.name}
            detail={assignment.profile.modelSelection.model}
          />
        ) : (
          <>
            <ProfileChoice
              label={m(msg("Provider and model"))}
              items={models.map((model) => ({ id: model.key, title: model.label }))}
              value={modelKey}
              onSelect={setModelKey}
              disabled={pending}
            />
            <ProfileChoice
              label={m(msg("Agent permissions"))}
              items={verifiedTaskRuntimeModes.map((mode) => ({
                id: mode.value,
                title: m(mode.label),
              }))}
              value={runtimeMode}
              onSelect={(id) => {
                const mode = verifiedTaskRuntimeModes.find((candidate) => candidate.value === id);
                if (mode) setRuntimeMode(mode.value);
              }}
              disabled={pending}
            />
          </>
        )}
      </ListSection>
      {verifiedTaskFields.map((field) => (
        <LabeledInput
          key={field.key}
          label={m(field.label)}
          value={draft[field.key]}
          multiline
          editable={!pending}
          onChangeText={(value) => setDraft({ ...draft, [field.key]: value })}
        />
      ))}
      {error ? <ErrorBanner message={error} /> : null}
      <Button
        tone="primary"
        fullWidth
        label={m(pending ? msg("Starting…") : msg("Start verified task"))}
        loading={pending}
        disabled={unavailable !== null || !permitted}
        onPress={() => void submit()}
      />
      <Button
        tone="text"
        fullWidth
        label={m(msg("Cancel"))}
        disabled={pending}
        onPress={() => {
          setOpen(false);
          onClose?.();
        }}
      />
    </View>
  );
}
