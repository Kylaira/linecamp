import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  clientConnectionLabel,
  clientDeviceDetails,
  ownerAccess,
  workspaceRoleCopy as copy,
  currentWorkspaceRole,
  workspaceDeviceRows,
} from "@linecamp/client-runtime/state/owner-access";
import type { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import { type ReactNode, useContext, useState } from "react";
import { useGT, useMessages } from "gt-react";
import { serverEnvironment } from "../../state/server";
import { useClientSettings } from "../../hooks/useSettings";
import { formatDateTimeTimestamp } from "../../timestampFormat";
import { Button } from "../ui/button";

export function OwnerAccessPanel({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const m = useMessages();
  const registry = useContext(RegistryContext);
  const access = ownerAccess(registry, serverEnvironment, environmentId);
  const status = useAtomValue(access.status);
  const [open, setOpen] = useState(false);
  return (
    <div className="space-y-3">
      <Button variant="outline" onClick={() => setOpen(!open)}>
        {m(copy.title)}
      </Button>
      {status._tag === "Success" ? <p>{m(copy[currentWorkspaceRole(status.value)])}</p> : null}
      {open || status._tag !== "Success" || !status.value.currentSessionIsOwner ? (
        <div className="max-w-xl space-y-3">
          <p>{m(copy.description)}</p>
          {status._tag === "Success" ? (
            status.value.currentSessionIsOwner ? (
              <OwnerClients environmentId={environmentId} />
            ) : status.value.claimed ? (
              <p>{m(copy.restricted)}</p>
            ) : (
              <OwnerClaim environmentId={environmentId} />
            )
          ) : (
            <p>
              {status._tag === "Failure"
                ? gt`Owner status unavailable. Refresh to retry.`
                : gt`Loading…`}
            </p>
          )}
          <Button variant="outline" onClick={access.refresh}>{gt`Refresh`}</Button>
        </div>
      ) : null}
    </div>
  );
}
/** Offers to make this device the owner while the workspace has none. */
export function OwnerClaimPrompt({
  environmentId,
  onClaimed,
  children,
}: {
  readonly environmentId: EnvironmentId;
  readonly onClaimed: () => void;
  /** Shown once somebody owns the workspace. */
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const access = ownerAccess(useContext(RegistryContext), serverEnvironment, environmentId);
  const status = useAtomValue(access.status);
  if (status._tag !== "Success" || status.value.claimed) return children;
  return (
    <div className="max-w-xl space-y-3">
      <p>{gt`Rooms need an owner: the device that decides what your other devices can do. Make this device the owner to start.`}</p>
      <OwnerClaim environmentId={environmentId} onClaimed={onClaimed} />
    </div>
  );
}
function OwnerClaim({
  environmentId,
  onClaimed,
}: {
  readonly environmentId: EnvironmentId;
  readonly onClaimed?: () => void;
}) {
  const gt = useGT();
  const access = ownerAccess(useContext(RegistryContext), serverEnvironment, environmentId);
  const permitted = useAtomValue(
    serverEnvironment.claimWorkspaceOwner.permissionAtom(environmentId),
  );
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <div className="space-y-3">
      <Button
        disabled={pending || !permitted}
        onClick={async () => {
          setPending(true);
          const claimed = (await access.claim())._tag === "Success";
          setFailed(!claimed);
          setPending(false);
          if (claimed) onClaimed?.();
        }}
      >{gt`Set up workspace owner`}</Button>
      {failed ? (
        <p role="alert">{gt`Owner setup failed. Pair this client again with a fresh local pairing code, then retry.`}</p>
      ) : null}
    </div>
  );
}
function OwnerClients({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const m = useMessages();
  const access = ownerAccess(useContext(RegistryContext), serverEnvironment, environmentId);
  const clients = useAtomValue(access.clients);
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const permitted = useAtomValue(
    serverEnvironment.bindWorkspaceOwnerSession.permissionAtom(environmentId),
  );
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <div className="space-y-3">
      {clients._tag === "Success" ? (
        workspaceDeviceRows(clients.value).map((client) => (
          <div key={client.sessionId} className="space-y-2 rounded-lg border p-3">
            <p>
              {client.label ?? gt`Paired device`}
              {client.current ? ` · ${gt`This device`}` : ""}
            </p>
            {client.device ? (
              <p className="text-sm text-muted-foreground">
                {clientDeviceDetails(client.device, m).join(" · ")}
                <br />
                {clientConnectionLabel(
                  client.device,
                  (isoDate) => formatDateTimeTimestamp(isoDate, timestampFormat),
                  m,
                )}
              </p>
            ) : null}
            <details>
              <summary>{gt`Session details`}</summary>
              <p className="break-all text-xs">{client.sessionId}</p>
              <p>{formatDateTimeTimestamp(client.expiresAt, timestampFormat)}</p>
            </details>
            <p>{m(copy[client.role])}</p>
            {client.lastOwner ? <p>{m(copy.lastOwner)}</p> : null}
            <div className="flex flex-wrap gap-2">
              {client.actions.map((action) => (
                <Button
                  key={action.role}
                  variant="outline"
                  disabled={pending || !permitted || action.disabled}
                  onClick={async () => {
                    setPending(true);
                    setFailed(
                      (await access.setRole(client.sessionId, action.role))._tag !== "Success",
                    );
                    setPending(false);
                  }}
                >
                  {m(action.label)}
                </Button>
              ))}
              {client.bound ? (
                <Button
                  variant="outline"
                  disabled={pending || !permitted || client.lastOwner}
                  onClick={async () => {
                    setPending(true);
                    setFailed((await access.bind(client.sessionId, true))._tag !== "Success");
                    setPending(false);
                  }}
                >
                  {m(copy.revoke)}
                </Button>
              ) : null}
            </div>
          </div>
        ))
      ) : (
        <p>{gt`Paired devices unavailable. Refresh to retry.`}</p>
      )}
      {failed ? (
        <p role="alert">{gt`Access was not changed. Refresh the device list and retry.`}</p>
      ) : null}
    </div>
  );
}
