import { CoordinatorSetupPanel } from "./CoordinatorSetupPanel";
import { AgentAssignmentsPanel } from "./AgentAssignmentsPanel";
import { ProfileChoice } from "./ProfileChoice";
import { liveAgentPlace, liveAgentStatusLabel } from "@linecamp/client-runtime/live-agents";
import { View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRow } from "../../components/ui/ListRow";
import { ListSection } from "../../components/ui/ListSection";
import { Menu } from "../../components/ui/Menu";
import { LabeledInput } from "./LabeledInput";
import { useLiveAgent } from "./useRooms";
import {
  reloadAgentProfile,
  loadAgentProfileModels,
} from "@linecamp/client-runtime/state/agent-profile-editor";
import { peerLinkEnvironment } from "../../state/peerLinks";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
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
import { useContext, useState, useEffect, useRef } from "react";
import { msg, useMessages } from "gt-react-native";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useAgentThread } from "./useAgentThread";
import { uuidv4 as randomUUID } from "../../lib/uuid";

export function AgentProfilesPanel({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const registry = useContext(RegistryContext);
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
  if (editing !== null)
    return (
      <ProfileEditor
        key={editing === "new" ? "new" : JSON.stringify([editing.id, editing.revision])}
        environmentId={environmentId}
        profile={editing === "new" ? undefined : editing}
        onClose={() => {
          setEditing(null);
          refresh();
        }}
      />
    );
  const listed = profiles._tag === "Success" ? profiles.value : [];
  const row = (profile: AgentProfile) => (
    <ProfileRow
      key={profile.id}
      environmentId={environmentId}
      profile={profile}
      onEdit={() => setEditing(profile)}
      onChanged={refresh}
    />
  );
  const archived = listed.filter((profile) => profile.archivedAt !== null);
  return (
    <>
      <ListSection
        title={m(msg("Agents"))}
        {...(profiles._tag === "Success" && listed.length === 0
          ? { footer: m(msg("Create your first named agent.")) }
          : {})}
      >
        {listed.filter((profile) => profile.archivedAt === null).map(row)}
        {profiles._tag === "Failure" ? (
          <ListActionRow
            icon="arrow.clockwise"
            label={m(msg("Refresh"))}
            description={m(msg("Agents unavailable. Refresh to retry."))}
            onPress={refresh}
          />
        ) : null}
        <ListActionRow
          icon="plus"
          label={m(msg("New agent"))}
          disabled={!permitted}
          onPress={() => setEditing("new")}
        />
      </ListSection>
      {archived.length > 0 ? (
        <ListSection title={m(msg("Archived"))}>{archived.map(row)}</ListSection>
      ) : null}
      <AgentAssignmentsPanel environmentId={environmentId} />
      <CoordinatorSetupPanel environmentId={environmentId} />
    </>
  );
}
function ProfileRow({
  environmentId,
  profile,
  onEdit,
  onChanged,
}: {
  readonly environmentId: EnvironmentId;
  readonly profile: AgentProfile;
  readonly onEdit: () => void;
  readonly onChanged: () => void;
}) {
  const m = useMessages();
  const registry = useContext(RegistryContext);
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
  const agent = useLiveAgent(environmentId, profile.live ? profile.id : undefined);
  const place = agent
    ? [liveAgentStatusLabel(agent.status, m), liveAgentPlace(agent)].filter(Boolean)
    : [hostLabel ?? m(msg("Unavailable host")), modelLabel ?? profile.modelSelection.model];
  const setArchived = async () => {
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
        serverEnvironment.agentProfilesReadiness({ environmentId, input: { id: profile.id } }),
      );
    onChanged();
    setPending(false);
  };
  const openThread = useAgentThread(environmentId, profile);
  const checkReadiness = () => {
    registry.refresh(
      serverEnvironment.agentProfilesReadiness({ environmentId, input: { id: profile.id } }),
    );
    setChecking(true);
  };
  return (
    <View>
      <Menu
        title={profile.name}
        actions={[
          ...(openThread
            ? [{ id: "thread", title: m(msg("New thread")), image: "square.and.pencil" }]
            : []),
          {
            id: "edit",
            title: m(msg("Edit")),
            image: "pencil",
            attributes: { disabled: !permitted },
          },
          ...(profile.live
            ? []
            : [{ id: "check", title: m(msg("Check readiness")), image: "checkmark.circle" }]),
          {
            id: "archive",
            title: profile.archivedAt === null ? m(msg("Archive")) : m(msg("Restore")),
            image: "archivebox",
            attributes: { disabled: !permitted, destructive: profile.archivedAt === null },
          },
        ]}
        onPressAction={({ nativeEvent }) => {
          if (nativeEvent.event === "thread") void openThread?.();
          if (nativeEvent.event === "edit") onEdit();
          if (nativeEvent.event === "check") checkReadiness();
          if (nativeEvent.event === "archive") void setArchived();
        }}
      >
        <ListRow
          icon="person.crop.circle"
          label={profile.name}
          description={[profile.live ? "" : profile.purpose, place.join(" · ")]
            .filter(Boolean)
            .join("\n")}
          disabled={pending}
          onPress={() => {}}
        />
      </Menu>
      {checking ? (
        <ProfileReadiness key={profile.revision} environmentId={environmentId} profile={profile} />
      ) : null}
      {failed ? (
        <Text textRole="footnote" className="px-4 pb-3 text-danger-foreground">
          {m(msg("The agent changed or the request failed. Refresh before retrying."))}
        </Text>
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
  const atom = serverEnvironment.agentProfilesReadiness({
    environmentId,
    input: { id: profile.id },
  });
  const result = useAtomValue(atom);
  return (
    <Text
      accessibilityLiveRegion="polite"
      textRole="footnote"
      className="px-4 pb-3 text-foreground-muted"
    >
      {result._tag === "Success" && result.value.profileRevision === profile.revision
        ? m(agentReadinessMessages[result.value.reason])
        : result._tag === "Failure" || result._tag === "Success"
          ? m(msg("Readiness unavailable. Refresh to retry."))
          : m(msg("Checking readiness…"))}
    </Text>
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
  const registry = useContext(RegistryContext);
  const peers = useAtomValue(peerLinkEnvironment.names({ environmentId, input: {} }));
  const [remoteModels, setRemoteModels] = useState<ReadonlyArray<AgentModelChoice>>([]);
  const [remoteTarget, setRemoteTarget] = useState("");
  const [modelSearch, setModelSearch] = useState(
    profile?.environmentId !== environmentId ? (profile?.modelSelection.model ?? "") : "",
  );
  const [omittedModels, setOmittedModels] = useState(0);
  const request = useRef(0);
  const [autoModelsFailed, setAutoModelsFailed] = useState(false);
  // oxlint-disable-next-line linecamp/no-unreasoned-state-sync -- Synchronize the model catalog with the selected remote host.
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
  }, [draft.environmentId, draft.runtimeModeCeiling, environmentId, registry, initialProfile]);
  const models =
    draft.environmentId === environmentId
      ? localAgentModels(config)
      : remoteTarget === JSON.stringify([draft.environmentId, draft.runtimeModeCeiling])
        ? remoteModels
        : [];
  const selected = models.find((model) => draft.model && model.key === agentModelKey(draft.model));
  const change = <K extends keyof AgentProfileDraft>(key: K, value: AgentProfileDraft[K]) =>
    setDraft({ ...draft, [key]: value });
  const remoteHost = draft.environmentId !== environmentId;
  return (
    <View className="gap-6">
      <Text textRole="headline" className="px-2 font-lc-bold">
        {profile ? m(msg("Edit agent")) : m(msg("New agent"))}
      </Text>
      <LabeledInput
        label={m(msg("Name"))}
        value={draft.name}
        editable={!pending}
        onChangeText={(value) => change("name", value)}
      />
      {profile?.live ? null : (
        <>
          <LabeledInput
            label={m(msg("Purpose"))}
            value={draft.purpose}
            multiline
            editable={!pending}
            onChangeText={(value) => change("purpose", value)}
          />
          <ListSection>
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
                      ? peers.value.links.find((peer) => peer.environmentId === value)
                          ?.environmentId
                      : undefined;
                if (host) {
                  request.current++;
                  setDraft({ ...draft, environmentId: host, model: null });
                }
              }}
            />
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
                  JSON.stringify(
                    draft.model?.options?.find((value) => value.id === option.id)?.value,
                  ) ?? "default"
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
                          : option.values.find((value) => JSON.stringify(value.value) === key)
                              ?.value,
                      ),
                    );
                }}
              />
            ))}
            <ProfileChoice
              label={m(msg("Agent permissions"))}
              value={draft.runtimeModeCeiling}
              disabled={pending}
              items={verifiedTaskRuntimeModes.map((mode) => ({
                id: mode.value,
                title: m(mode.label),
              }))}
              onSelect={(key) => {
                const mode = verifiedTaskRuntimeModes.find((mode) => mode.value === key);
                if (mode) change("runtimeModeCeiling", mode.value);
              }}
            />
          </ListSection>
          {remoteHost ? (
            <View className="gap-3">
              <LabeledInput
                label={m(msg("Search models"))}
                {...(omittedModels > 0 &&
                remoteTarget === JSON.stringify([draft.environmentId, draft.runtimeModeCeiling])
                  ? { hint: m(msg("More models are available. Search by model name.")) }
                  : {})}
                value={modelSearch}
                maxLength={200}
                editable={!pending}
                onChangeText={setModelSearch}
              />
              <Button
                size="compact"
                label={m(msg("Load remote models"))}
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
                    setRemoteTarget(
                      JSON.stringify([draft.environmentId, draft.runtimeModeCeiling]),
                    );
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
              />
            </View>
          ) : null}
          <LabeledInput
            label={m(msg("Concurrent tasks (1–32)"))}
            value={draft.concurrency}
            editable={!pending}
            keyboardType="number-pad"
            onChangeText={(value) => change("concurrency", value)}
          />
        </>
      )}
      {error || (autoModelsFailed && remoteHost) ? (
        <ErrorBanner
          message={
            error ??
            m(msg("The remote model catalog is unavailable. Check the host connection and retry."))
          }
        />
      ) : null}
      <View className="gap-2">
        <Button
          tone="primary"
          fullWidth
          label={m(msg("Save"))}
          loading={pending}
          disabled={!permitted}
          onPress={async () => {
            setPending(true);
            setError(null);
            let input;
            try {
              input = parseAgentProfileDraft(id, draft);
            } catch {
              setError(m(msg("Check the name, model and concurrency limit.")));
              setPending(false);
              return;
            }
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
            setPending(false);
          }}
        />
        {profile ? (
          <Button
            tone="text"
            fullWidth
            label={m(msg("Reload latest and discard edits"))}
            disabled={pending}
            onPress={async () => {
              setPending(true);
              setError(null);
              request.current++;
              const result = await reloadAgentProfile(
                registry,
                serverEnvironment,
                environmentId,
                id,
              );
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
                setError(
                  m(msg("The agent changed or the request failed. Refresh before retrying.")),
                );
              setPending(false);
            }}
          />
        ) : null}
        <Button
          tone="text"
          fullWidth
          label={m(msg("Cancel"))}
          disabled={pending}
          onPress={onClose}
        />
      </View>
    </View>
  );
}
