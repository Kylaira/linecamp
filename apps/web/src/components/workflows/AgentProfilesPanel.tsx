import { CoordinatorSetupPanel } from "./CoordinatorSetupPanel";
import { AgentAssignmentsPanel } from "./AgentAssignmentsPanel";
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
import { liveAgentPlace, liveAgentStatusLabel } from "@linecamp/client-runtime/live-agents";
import { verifiedTaskRuntimeModes } from "@linecamp/client-runtime/verified-tasks";
import type { AgentProfile, EnvironmentId } from "@linecamp/contracts";
import { useContext, useState, useEffect, useRef } from "react";
import { useGT, useMessages } from "gt-react";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { randomUUID } from "../../lib/utils";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

export function AgentProfilesPanel({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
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
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        <Button
          disabled={!permitted || editing !== null}
          onClick={() => setEditing("new")}
        >{gt`New agent`}</Button>
        <Button variant="outline" onClick={refresh}>{gt`Refresh`}</Button>
      </div>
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
          <p>{gt`Create your first named agent.`}</p>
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
        <p>
          {profiles._tag === "Failure"
            ? gt`Agents unavailable. Refresh to retry.`
            : gt`Loading agents…`}
        </p>
      )}
    </div>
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
  const gt = useGT();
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
  return (
    <article className="space-y-3 rounded-lg border p-4">
      <h3 className="font-medium">{profile.name}</h3>
      {profile.archivedAt !== null ? <p>{gt`Archived`}</p> : null}
      {profile.live ? (
        <LiveAgentLine environmentId={environmentId} profileId={profile.id} />
      ) : (
        <>
          <p>
            {gt`Concurrency`}: {profile.concurrency}
          </p>
          <p className="whitespace-pre-wrap text-sm text-muted-foreground">{profile.purpose}</p>
          <p className="text-xs">
            {hostLabel ?? gt`Unavailable host`} · {modelLabel ?? profile.modelSelection.model}
          </p>
        </>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          disabled={actionsDisabled || !permitted}
          onClick={onEdit}
        >{gt`Edit`}</Button>
        <Button
          variant="outline"
          disabled={actionsDisabled || pending || !permitted}
          onClick={async () => {
            setPending(true);
            const r = await archive({
              environmentId,
              input: {
                id: profile.id,
                expectedRevision: profile.revision,
                archived: profile.archivedAt === null,
              },
            });
            setFailed(r._tag !== "Success");
            if (r._tag === "Success")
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
          {profile.archivedAt === null ? gt`Archive` : gt`Restore`}
        </Button>
        {profile.live ? null : (
          <Button
            variant="outline"
            onClick={() => {
              if (!checking)
                registry.refresh(
                  serverEnvironment.agentProfilesReadiness({
                    environmentId,
                    input: { id: profile.id },
                  }),
                );
              setChecking(!checking);
            }}
          >{gt`Check readiness`}</Button>
        )}
      </div>
      {checking ? (
        <ProfileReadiness key={profile.revision} environmentId={environmentId} profile={profile} />
      ) : null}
      {failed ? (
        <p role="alert">{gt`The agent changed or the request failed. Refresh before retrying.`}</p>
      ) : null}
      {profile.live ? null : (
        <p className="text-xs text-muted-foreground">
          {m(
            verifiedTaskRuntimeModes.find((mode) => mode.value === profile.runtimeModeCeiling)!
              .label,
          )}
        </p>
      )}
    </article>
  );
}
export function LiveAgentLine({
  environmentId,
  profileId,
}: {
  readonly environmentId: EnvironmentId;
  readonly profileId: string;
}) {
  const m = useMessages();
  const agent = useAtomValue(serverEnvironment.liveAgentsAtom(environmentId))?.agents.find(
    (candidate) => candidate.profileId === profileId,
  );
  if (!agent) return null;
  return (
    <span className="text-sm text-muted-foreground">
      {[liveAgentStatusLabel(agent.status, m), liveAgentPlace(agent)].filter(Boolean).join(" · ")}
    </span>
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
  const gt = useGT();
  const registry = useContext(RegistryContext);
  const atom = serverEnvironment.agentProfilesReadiness({
    environmentId,
    input: { id: profile.id },
  });
  const result = useAtomValue(atom);
  return (
    <div role="status" className="space-y-3">
      <p>
        {result._tag === "Success" && result.value.profileRevision === profile.revision
          ? m(agentReadinessMessages[result.value.reason])
          : result._tag === "Failure" || result._tag === "Success"
            ? gt`Readiness unavailable. Refresh to retry.`
            : gt`Checking readiness…`}
      </p>
      <Button variant="outline" onClick={() => registry.refresh(atom)}>{gt`Refresh`}</Button>
    </div>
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
  const gt = useGT();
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
  return (
    <div className="space-y-3 rounded-lg border p-4">
      <h3>{profile ? gt`Edit agent` : gt`New agent`}</h3>
      <label className="block">
        {gt`Name`}
        <Input
          value={draft.name}
          disabled={pending}
          onChange={(event) => change("name", event.target.value)}
        />
      </label>
      {profile?.live ? null : (
        <>
          <label className="block">
            {gt`Purpose`}
            <Textarea
              aria-label={gt`Purpose`}
              value={draft.purpose}
              disabled={pending}
              onChange={(event) => change("purpose", event.target.value)}
            />
          </label>
          <label className="block">
            {gt`Host`}
            <Select
              disabled={pending}
              value={draft.environmentId}
              onValueChange={(value) => {
                if (value) {
                  request.current++;
                  setDraft({ ...draft, environmentId: value, model: null });
                }
              }}
            >
              <SelectTrigger>
                <SelectValue>
                  {draft.environmentId === environmentId
                    ? config?.hostname
                    : peers._tag === "Success"
                      ? (peers.value.links.find(
                          (peer) => peer.environmentId === draft.environmentId,
                        )?.label ?? gt`Unavailable host`)
                      : gt`Unavailable host`}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value={environmentId}>{config?.hostname ?? gt`This server`}</SelectItem>
                {peers._tag === "Success"
                  ? peers.value.links.map((peer) => (
                      <SelectItem key={peer.environmentId} value={peer.environmentId}>
                        {peer.label}
                      </SelectItem>
                    ))
                  : null}
              </SelectPopup>
            </Select>
          </label>
          {draft.environmentId !== environmentId ? (
            <label className="block">
              {gt`Search models`}
              <Input
                aria-label={gt`Search models`}
                value={modelSearch}
                maxLength={200}
                disabled={pending}
                onChange={(event) => setModelSearch(event.target.value)}
              />
            </label>
          ) : null}
          {draft.environmentId !== environmentId ? (
            <Button
              variant="outline"
              disabled={pending}
              onClick={async () => {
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
                    gt`The remote model catalog is unavailable. Check the host connection and retry.`,
                  );
                setPending(false);
              }}
            >{gt`Load remote models`}</Button>
          ) : null}
          {omittedModels > 0 &&
          remoteTarget === JSON.stringify([draft.environmentId, draft.runtimeModeCeiling]) ? (
            <p>{gt`More models are available. Search by model name.`}</p>
          ) : null}
          <label className="block">
            {gt`Provider and model`}
            <Select
              disabled={pending}
              value={draft.model ? agentModelKey(draft.model) : ""}
              onValueChange={(key) =>
                change("model", models.find((model) => model.key === key)?.selection ?? null)
              }
            >
              <SelectTrigger>
                <SelectValue>
                  {models.find((model) => draft.model && model.key === agentModelKey(draft.model))
                    ?.label ??
                    draft.model?.model ??
                    gt`Provider and model`}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {models.map((model) => (
                  <SelectItem key={model.key} value={model.key}>
                    {model.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </label>
          {(selected?.options ?? []).map((option) => (
            <label key={option.id} className="block">
              {option.label}
              <Select
                disabled={pending}
                value={
                  JSON.stringify(
                    draft.model?.options?.find((value) => value.id === option.id)?.value,
                  ) ?? "default"
                }
                onValueChange={(key) => {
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
              >
                <SelectTrigger>
                  <SelectValue>
                    {String(
                      draft.model?.options?.find((value) => value.id === option.id)?.value ??
                        gt`Default`,
                    )}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value="default">{gt`Default`}</SelectItem>
                  {option.values.map((value) => (
                    <SelectItem
                      key={JSON.stringify(value.value)}
                      value={JSON.stringify(value.value)}
                    >
                      {value.label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </label>
          ))}
          <label className="block">
            {gt`Agent permissions`}
            <Select
              disabled={pending}
              value={draft.runtimeModeCeiling}
              onValueChange={(value) => {
                if (value) change("runtimeModeCeiling", value);
              }}
            >
              <SelectTrigger>
                <SelectValue>
                  {m(
                    verifiedTaskRuntimeModes.find(
                      (mode) => mode.value === draft.runtimeModeCeiling,
                    )!.label,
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
          <label className="block">
            {gt`Concurrent tasks (1–32)`}
            <Input
              value={draft.concurrency}
              disabled={pending}
              onChange={(event) => change("concurrency", event.target.value)}
            />
          </label>
          {autoModelsFailed && draft.environmentId !== environmentId ? (
            <p role="alert">{gt`The remote model catalog is unavailable. Check the host connection and retry.`}</p>
          ) : null}
        </>
      )}
      {error ? <p role="alert">{error}</p> : null}
      {profile ? (
        <Button
          variant="outline"
          disabled={pending}
          onClick={async () => {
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
            } else setError(gt`The agent changed or the request failed. Refresh before retrying.`);
            setPending(false);
          }}
        >{gt`Reload latest and discard edits`}</Button>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          disabled={pending || !permitted}
          onClick={async () => {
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
                setError(gt`The agent changed or the request failed. Refresh before retrying.`);
            } catch {
              setError(gt`Check the name, model and concurrency limit.`);
            }
            setPending(false);
          }}
        >{gt`Save`}</Button>
        <Button variant="outline" disabled={pending} onClick={onClose}>{gt`Cancel`}</Button>
      </div>
    </div>
  );
}
