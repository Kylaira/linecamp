import * as Atom from "effect/reactivity/Atom";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { MenuOverlay } from "../../ui/MenuButton";
import { useTheme } from "../../ui/theme";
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
import { msg } from "gt-i18n";
import { useMessages } from "../../i18n/messages";
import { Text, TextInput, View } from "nitro-ui-renderer";
import { Pressable } from "../../ui/Pressable";
import { environmentProjects } from "../../state/threads";
import { runAtomCommand } from "@linecamp/client-runtime/state/runtime";
import { appAtomRegistry } from "../../state/registry";
import { randomUUID } from "../../platform/native";

const emptyProjects = Atom.make(AsyncResult.initial<never, never>(false));

export function VerifiedTaskForm({
  environmentId,
  onCreated,
  assignment,
}: {
  readonly environmentId: EnvironmentId;
  readonly assignment?: { readonly profile: AgentProfile; readonly roomId?: string };
  readonly onCreated: () => void;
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
  const localProjects = useAtomValue(environmentProjects.projectsAtom).filter(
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
    try {
      const result = assignment
        ? await assignmentController!.submit(
            profileAssignmentRequest(
              requestKey.current.key,
              assignment.profile,
              input,
              assignment.roomId,
            ),
          )
        : await runAtomCommand(appAtomRegistry, serverEnvironment.startVerifiedTask, {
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
    } finally {
      setPending(false);
    }
  };
  return (
    <View layout={{ padding: 16, gap: 12 }}>
      <Pressable onPress={() => setOpen(!open)}>
        <Text>{m(assignment ? msg("Assign task") : msg("Verified task"))}</Text>
        <Text>{config?.hostname}</Text>
      </Pressable>
      {created ? (
        <Text>{m(msg("Task started. Follow its progress in the workflow history below."))}</Text>
      ) : null}
      {open ? (
        <View layout={{ gap: 12 }}>
          <Text>
            {m(
              msg(
                "Create coding artifacts, then run your verification command in the project folder. Failed checks can start a fresh repair attempt.",
              ),
            )}
          </Text>
          {unavailable ? <Text>{m(unavailable)}</Text> : null}
          {!permitted ? (
            <Text>
              {m(msg("Creating a task requires permission to run agents and terminal commands."))}
            </Text>
          ) : null}
          {remote ? (
            <Text>
              {m(
                msg(
                  "The project and verification command run on the agent’s remote machine. Its connection must allow verified tasks.",
                ),
              )}
            </Text>
          ) : null}
          {remoteProjects._tag === "Failure" ? (
            <Text>
              {m(msg("Remote projects unavailable. Check the connection and reopen this form."))}
            </Text>
          ) : null}
          {remotePage?.nextCursor != null ? (
            <Pressable
              onPress={() => {
                setProjectCursor(remotePage.nextCursor);
                setProjectId("");
              }}
            >
              <Text>{m(msg("Next projects"))}</Text>
            </Pressable>
          ) : null}
          {projectCursor !== null ? (
            <Pressable
              onPress={() => {
                setProjectCursor(null);
                setProjectId("");
              }}
            >
              <Text>{m(msg("First projects"))}</Text>
            </Pressable>
          ) : null}
          <TaskChoice
            label={m(msg("Project"))}
            items={projects.map((project) => ({ id: project.id, title: project.title }))}
            value={projectId}
            onSelect={setProjectId}
            disabled={pending}
          />
          {assignment ? (
            <Text>
              {assignment.profile.name} · {assignment.profile.modelSelection.model}
            </Text>
          ) : (
            <>
              <TaskChoice
                label={m(msg("Provider and model"))}
                items={models.map((model) => ({ id: model.key, title: model.label }))}
                value={modelKey}
                onSelect={setModelKey}
                disabled={pending}
              />
              <TaskChoice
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
          {verifiedTaskFields.map((field) => (
            <View key={field.key}>
              <Text>{m(field.label)}</Text>
              <TextInput
                defaultValue={draft[field.key]}
                multiline
                onTextChanged={(change) => setDraft({ ...draft, [field.key]: change.text })}
                layout={{ minHeight: 44 }}
              />
            </View>
          ))}
          {error ? <Text>{error}</Text> : null}
          <Pressable
            disabled={pending || unavailable !== null || !permitted}
            onPress={() => void submit()}
          >
            <Text>{m(pending ? msg("Starting…") : msg("Start verified task"))}</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

function TaskChoice({
  label,
  items,
  value,
  onSelect,
  disabled,
}: {
  readonly label: string;
  readonly items: ReadonlyArray<{ readonly id: string; readonly title: string }>;
  readonly value: string;
  readonly onSelect: (value: string) => void;
  readonly disabled: boolean;
}) {
  const theme = useTheme();
  return (
    <View layout={{ gap: 4 }}>
      <Text fontSize={14} color={theme.secondary}>
        {label}
      </Text>
      <View
        layout={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12 }}
        style={{ background: theme.inputBackground }}
      >
        <Text fontSize={14} color={theme.foreground}>
          {items.find((item) => item.id === value)?.title ?? label}
        </Text>
        {disabled ? null : (
          <MenuOverlay
            accessibilityTitle={label}
            items={items.map((item) => ({ ...item, group: "task-choice", on: item.id === value }))}
            onSelect={onSelect}
          />
        )}
      </View>
    </View>
  );
}
