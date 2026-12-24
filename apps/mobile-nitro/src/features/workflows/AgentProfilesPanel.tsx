import { CoordinatorSetupPanel } from "./CoordinatorSetupPanel";
import { AgentAssignmentsPanel } from "./AgentAssignmentsPanel";
import { ProfileChoice } from "./ProfileChoice";
import { View, TextInput, Text } from "nitro-ui-renderer";
import { Pressable } from "../../ui/Pressable";
import { appAtomRegistry } from "../../state/registry";
import {
  reloadAgentProfile,
  loadAgentProfileModels,
} from "@linecamp/client-runtime/state/agent-profile-editor";
import { peerLinkEnvironment } from "../../state/peerLinks";
import { useAtomValue } from "@effect/atom-react";
import {
  agentProfileEditorState,
  parseAgentProfileDraft,
  localAgentModels,
  selectAgentModelOption,
  type AgentModelChoice,
  agentModelKey,
  agentReadinessMessages,
  type AgentProfileDraft,
} from "@linecamp/client-runtime/agent-profiles";
import { verifiedTaskRuntimeModes } from "@linecamp/client-runtime/verified-tasks";
import type { AgentProfile } from "@linecamp/contracts/agentProfile";
import type { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import { useState, useEffect, useRef } from "react";
import { msg } from "gt-i18n";
import { useMessages } from "../../i18n/messages";
import { serverEnvironment } from "../../state/server";
import { runAtomCommand, type AtomCommand } from "@linecamp/client-runtime/state/runtime";
const useAtomCommand =
  <W, A, E>(command: AtomCommand<W, A, E>) =>
  (input: W) =>
    runAtomCommand(appAtomRegistry, command, input);
import { randomUUID } from "../../platform/native";

export function AgentProfilesPanel({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const registry = appAtomRegistry;
  const atom = serverEnvironment.agentProfilesList({
    environmentId,
    input: { includeArchived: true },
  });
  const profiles = useAtomValue(atom);
  const [editing, setEditing] = useState<AgentProfile | "new" | null>(null);
  const permitted = useAtomValue(
    serverEnvironment.agentProfilesCreate.permissionAtom(environmentId),
  );
  const refresh = () => registry.refresh(atom);
  return (
    <View layout={{ gap: 12, padding: 12 }}>
      <View layout={{ gap: 12, padding: 12 }}>
        <Pressable disabled={!permitted || editing !== null} onPress={() => setEditing("new")}>
          <Text>{m(msg("New agent"))}</Text>
        </Pressable>
        <Pressable
          layout={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12 }}
          onPress={refresh}
        >
          <Text>{m(msg("Refresh"))}</Text>
        </Pressable>
      </View>
      {editing !== null ? (
        <ProfileEditor
          key={editing === "new" ? "new" : JSON.stringify([editing.id, editing.revision])}
          environmentId={environmentId}
          profile={editing === "new" ? undefined : editing}
          onClose={() => {
            setEditing(null);
            refresh();
          }}
        />
      ) : null}
      <CoordinatorSetupPanel environmentId={environmentId} />
      <AgentAssignmentsPanel environmentId={environmentId} />
      {profiles._tag === "Success" ? (
        profiles.value.length === 0 ? (
          <Text>{m(msg("Create your first named agent."))}</Text>
        ) : (
          profiles.value.map((profile) => (
            <ProfileRow
              key={profile.id}
              environmentId={environmentId}
              profile={profile}
              actionsDisabled={editing !== null}
              onEdit={() => setEditing(profile)}
              onChanged={refresh}
            />
          ))
        )
      ) : (
        <Text>
          {profiles._tag === "Failure"
            ? m(msg("Agents unavailable. Refresh to retry."))
            : m(msg("Loading agents…"))}
        </Text>
      )}
    </View>
  );
}
function ProfileRow({
  environmentId,
  profile,
  actionsDisabled,
  onEdit,
  onChanged,
}: {
  readonly environmentId: EnvironmentId;
  readonly profile: AgentProfile;
  readonly actionsDisabled: boolean;
  readonly onEdit: () => void;
  readonly onChanged: () => void;
}) {
  const m = useMessages();
  const registry = appAtomRegistry;
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const peers = useAtomValue(peerLinkEnvironment.names({ environmentId, input: {} }));
  const hostLabel =
    profile.environmentId === environmentId
      ? config?.hostname
      : peers._tag === "Success"
        ? peers.value.links.find((peer) => peer.environmentId === profile.environmentId)?.label
        : undefined;
  const modelLabel =
    profile.environmentId === environmentId
      ? localAgentModels(config).find(
          (model) => model.key === agentModelKey(profile.modelSelection),
        )?.label
      : undefined;
  const archive = useAtomCommand(serverEnvironment.agentProfilesSetArchived);
  const permitted = useAtomValue(
    serverEnvironment.agentProfilesSetArchived.permissionAtom(environmentId),
  );
  const [checking, setChecking] = useState(false);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <View layout={{ gap: 12, padding: 12 }}>
      <Text>{profile.name}</Text>
      {profile.archivedAt !== null ? <Text>{m(msg("Archived"))}</Text> : null}
      <Text>{profile.purpose}</Text>
      <Text>
        {hostLabel ?? m(msg("Unavailable host"))} · {modelLabel ?? profile.modelSelection.model}
      </Text>
      <Text>
        {m(msg("Concurrency"))}: {String(profile.concurrency)}
      </Text>
      <Text>
        {m(
          verifiedTaskRuntimeModes.find((mode) => mode.value === profile.runtimeModeCeiling)!.label,
        )}
      </Text>
      <Pressable disabled={actionsDisabled || !permitted} onPress={onEdit}>
        <Text>{m(msg("Edit"))}</Text>
      </Pressable>
      <Pressable
        layout={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12 }}
        disabled={actionsDisabled || pending || !permitted}
        onPress={async () => {
          setPending(true);
          const result = await archive({
            environmentId,
            input: {
              id: profile.id,
              expectedRevision: profile.revision,
              archived: profile.archivedAt === null,
            },
          });
          setFailed(result._tag !== "Success");
          if (result._tag === "Success")
            registry.refresh(
              serverEnvironment.agentProfilesReadiness({
                environmentId,
                input: { id: profile.id },
              }),
            );
          onChanged();
          setPending(false);
        }}
      >
        <Text>{profile.archivedAt === null ? m(msg("Archive")) : m(msg("Restore"))}</Text>
      </Pressable>
      <Pressable
        layout={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12 }}
        onPress={() => {
          if (!checking)
            registry.refresh(
              serverEnvironment.agentProfilesReadiness({
                environmentId,
                input: { id: profile.id },
              }),
            );
          setChecking(!checking);
        }}
      >
        <Text>{m(msg("Check readiness"))}</Text>
      </Pressable>
      {checking ? (
        <ProfileReadiness key={profile.revision} environmentId={environmentId} profile={profile} />
      ) : null}
      {failed ? (
        <Text>{m(msg("The agent changed or the request failed. Refresh before retrying."))}</Text>
      ) : null}
    </View>
  );
}
function ProfileReadiness({
  environmentId,
  profile,
}: {
  readonly environmentId: EnvironmentId;
  readonly profile: AgentProfile;
}) {
  const m = useMessages();
  const registry = appAtomRegistry;
  const atom = serverEnvironment.agentProfilesReadiness({
    environmentId,
    input: { id: profile.id },
  });
  const result = useAtomValue(atom);
  return (
    <View layout={{ gap: 12, padding: 12 }}>
      <Text>
        {result._tag === "Success" && result.value.profileRevision === profile.revision
          ? m(agentReadinessMessages[result.value.reason])
          : result._tag === "Failure" || result._tag === "Success"
            ? m(msg("Readiness unavailable. Refresh to retry."))
            : m(msg("Checking readiness…"))}
      </Text>
      <Pressable
        layout={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12 }}
        onPress={() => registry.refresh(atom)}
      >
        <Text>{m(msg("Refresh"))}</Text>
      </Pressable>
    </View>
  );
}
export function ProfileEditor({
  environmentId,
  profile: initialProfile,
  initialEnvironmentId = environmentId,
  onSaved,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly profile?: AgentProfile | undefined;
  readonly initialEnvironmentId?: EnvironmentId;
  readonly onSaved?: (profile: AgentProfile) => void;
  readonly onClose: () => void;
}) {
  const m = useMessages();
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const [editor, setEditor] = useState(() =>
    agentProfileEditorState(initialEnvironmentId, initialProfile),
  );
  const profile = editor.accepted;
  const draft = editor.draft;
  const setDraft = (draft: AgentProfileDraft) => setEditor((previous) => ({ ...previous, draft }));
  const [id] = useState(() => profile?.id ?? randomUUID());
  const create = useAtomCommand(serverEnvironment.agentProfilesCreate);
  const update = useAtomCommand(serverEnvironment.agentProfilesUpdate);
  const permitted = useAtomValue(
    (profile
      ? serverEnvironment.agentProfilesUpdate
      : serverEnvironment.agentProfilesCreate
    ).permissionAtom(environmentId),
  );
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const registry = appAtomRegistry;
  const peers = useAtomValue(peerLinkEnvironment.names({ environmentId, input: {} }));
  const [remoteModels, setRemoteModels] = useState<ReadonlyArray<AgentModelChoice>>([]);
  const [remoteTarget, setRemoteTarget] = useState("");
  const [modelSearch, setModelSearch] = useState(
    profile?.environmentId !== environmentId ? (profile?.modelSelection.model ?? "") : "",
  );
  const [omittedModels, setOmittedModels] = useState(0);
  const request = useRef(0);
  const [autoModelsFailed, setAutoModelsFailed] = useState(false);
  useEffect(() => {
    const nonce = ++request.current;
    if (draft.environmentId === environmentId) return;
    void loadAgentProfileModels(registry, serverEnvironment, environmentId, {
      environmentId: draft.environmentId,
      runtimeModeCeiling: draft.runtimeModeCeiling,
      search: "",
      selected:
        initialProfile?.environmentId === draft.environmentId
          ? initialProfile.modelSelection
          : null,
    }).then((result) => {
      if (nonce !== request.current) return;
      setAutoModelsFailed(result._tag !== "Success");
      if (result._tag === "Success") {
        setRemoteModels(result.value.choices);
        setOmittedModels(result.value.omittedModels);
        setRemoteTarget(JSON.stringify([draft.environmentId, draft.runtimeModeCeiling]));
      }
    });
    return () => {
      request.current++;
    };
  }, [draft.environmentId, draft.runtimeModeCeiling, environmentId, initialProfile]);
  const models =
    draft.environmentId === environmentId
      ? localAgentModels(config)
      : remoteTarget === JSON.stringify([draft.environmentId, draft.runtimeModeCeiling])
        ? remoteModels
        : [];
  const selected = models.find((model) => draft.model && model.key === agentModelKey(draft.model));
  const change = <K extends keyof AgentProfileDraft>(key: K, value: AgentProfileDraft[K]) =>
    setDraft({ ...draft, [key]: value });
  return (
    <View layout={{ gap: 12, padding: 12 }}>
      <Text>{profile ? m(msg("Edit agent")) : m(msg("New agent"))}</Text>
      <Text>{m(msg("Name"))}</Text>
      <TextInput
        key={`${editor.generation}-name`}
        defaultValue={draft.name}
        onTextChanged={(event) => change("name", event.text)}
        layout={{ gap: 12, padding: 12 }}
      />
      <Text>{m(msg("Purpose"))}</Text>
      <TextInput
        key={`${editor.generation}-purpose`}
        defaultValue={draft.purpose}
        multiline
        onTextChanged={(event) => change("purpose", event.text)}
        layout={{ gap: 12, padding: 12 }}
      />
      <ProfileChoice
        label={m(msg("Host"))}
        value={draft.environmentId}
        disabled={pending}
        items={[
          { id: environmentId, title: config?.hostname ?? m(msg("This server")) },
          ...(peers._tag === "Success"
            ? peers.value.links.map((peer) => ({ id: peer.environmentId, title: peer.label }))
            : []),
        ]}
        onSelect={(value) => {
          const host =
            value === environmentId
              ? environmentId
              : peers._tag === "Success"
                ? peers.value.links.find((peer) => peer.environmentId === value)?.environmentId
                : undefined;
          if (host) {
            request.current++;
            setDraft({ ...draft, environmentId: host, model: null });
          }
        }}
      />
      {draft.environmentId !== environmentId ? (
        <View layout={{ gap: 8 }}>
          <Text>{m(msg("Search models"))}</Text>
          <TextInput
            key={`${editor.generation}-${draft.environmentId}`}
            defaultValue={modelSearch}
            onBeforeTextChange={(edit) => (pending ? edit.text : edit.proposedText.slice(0, 200))}
            onTextChanged={(event) => setModelSearch(event.text)}
            layout={{ minHeight: 44 }}
          />
        </View>
      ) : null}
      {draft.environmentId !== environmentId ? (
        <Pressable
          layout={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12 }}
          disabled={pending}
          onPress={async () => {
            const nonce = ++request.current;
            setPending(true);
            const result = await loadAgentProfileModels(
              registry,
              serverEnvironment,
              environmentId,
              {
                environmentId: draft.environmentId,
                search: modelSearch,
                runtimeModeCeiling: draft.runtimeModeCeiling,
                selected: draft.model,
              },
            );
            if (nonce !== request.current) return;
            if (result._tag === "Success") {
              setAutoModelsFailed(false);
              setRemoteModels(result.value.choices);
              setOmittedModels(result.value.omittedModels);
              setRemoteTarget(JSON.stringify([draft.environmentId, draft.runtimeModeCeiling]));
            } else
              setError(
                m(
                  msg(
                    "The remote model catalog is unavailable. Check the host connection and retry.",
                  ),
                ),
              );
            setPending(false);
          }}
        >
          <Text>{m(msg("Load remote models"))}</Text>
        </Pressable>
      ) : null}
      {omittedModels > 0 &&
      remoteTarget === JSON.stringify([draft.environmentId, draft.runtimeModeCeiling]) ? (
        <Text>{m(msg("More models are available. Search by model name."))}</Text>
      ) : null}
      <ProfileChoice
        label={m(msg("Provider and model"))}
        fallback={draft.model?.model}
        value={draft.model ? agentModelKey(draft.model) : ""}
        disabled={pending}
        items={models.map((model) => ({ id: model.key, title: model.label }))}
        onSelect={(key) =>
          change("model", models.find((model) => model.key === key)?.selection ?? null)
        }
      />
      {(selected?.options ?? []).map((option) => (
        <ProfileChoice
          key={option.id}
          label={option.label}
          value={
            JSON.stringify(draft.model?.options?.find((value) => value.id === option.id)?.value) ??
            "default"
          }
          disabled={pending}
          items={[
            { id: "default", title: m(msg("Default")) },
            ...option.values.map((value) => ({
              id: JSON.stringify(value.value),
              title: value.label,
            })),
          ]}
          onSelect={(key) => {
            if (draft.model)
              change(
                "model",
                selectAgentModelOption(
                  draft.model,
                  option.id,
                  key === "default"
                    ? undefined
                    : option.values.find((value) => JSON.stringify(value.value) === key)?.value,
                ),
              );
          }}
        />
      ))}
      <ProfileChoice
        label={m(msg("Agent permissions"))}
        value={draft.runtimeModeCeiling}
        disabled={pending}
        items={verifiedTaskRuntimeModes.map((mode) => ({ id: mode.value, title: m(mode.label) }))}
        onSelect={(key) => {
          const mode = verifiedTaskRuntimeModes.find((mode) => mode.value === key);
          if (mode) change("runtimeModeCeiling", mode.value);
        }}
      />
      <Text>{m(msg("Concurrent tasks (1–32)"))}</Text>
      <TextInput
        key={`${editor.generation}-concurrency`}
        defaultValue={draft.concurrency}
        onTextChanged={(event) => change("concurrency", event.text)}
        layout={{ gap: 12, padding: 12 }}
      />
      {autoModelsFailed && draft.environmentId !== environmentId ? (
        <Text>
          {m(msg("The remote model catalog is unavailable. Check the host connection and retry."))}
        </Text>
      ) : null}
      {error ? <Text>{error}</Text> : null}
      {profile ? (
        <Pressable
          disabled={pending}
          onPress={async () => {
            setPending(true);
            setError(null);
            request.current++;
            const result = await reloadAgentProfile(registry, serverEnvironment, environmentId, id);
            if (result._tag === "Success") {
              setEditor(
                agentProfileEditorState(environmentId, result.value, editor.generation + 1),
              );
              setRemoteModels([]);
              setRemoteTarget("");
              setOmittedModels(0);
              setModelSearch(
                result.value.environmentId !== environmentId
                  ? result.value.modelSelection.model
                  : "",
              );
            } else
              setError(m(msg("The agent changed or the request failed. Refresh before retrying.")));
            setPending(false);
          }}
        >
          <Text>{m(msg("Reload latest and discard edits"))}</Text>
        </Pressable>
      ) : null}
      <Pressable
        layout={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12 }}
        disabled={pending || !permitted}
        onPress={async () => {
          setPending(true);
          setError(null);
          try {
            const input = parseAgentProfileDraft(id, draft);
            const result = profile
              ? await update({
                  environmentId,
                  input: {
                    ...input,
                    concurrency: Number(draft.concurrency),
                    expectedRevision: profile.revision,
                  },
                })
              : await create({ environmentId, input });
            if (result._tag === "Success") {
              registry.refresh(
                serverEnvironment.agentProfilesReadiness({ environmentId, input: { id } }),
              );
              if (onSaved) onSaved(result.value);
              else onClose();
            } else
              setError(m(msg("The agent changed or the request failed. Refresh before retrying.")));
          } catch {
            setError(m(msg("Check the name, model and concurrency limit.")));
          }
          setPending(false);
        }}
      >
        <Text>{m(msg("Save"))}</Text>
      </Pressable>
      <Pressable disabled={pending} onPress={onClose}>
        <Text>{m(msg("Cancel"))}</Text>
      </Pressable>
    </View>
  );
}
