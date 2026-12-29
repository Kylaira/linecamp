import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { useContext, useSyncExternalStore } from "react";
import type { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import { coordinatorSetupCopy as copy } from "@linecamp/client-runtime/coordinator-setup";
import { serverEnvironment } from "../../state/server";
import { useMessages } from "gt-react";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
export function CoordinatorSetupPanel({
  environmentId,
  recovery = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly recovery?: boolean;
}) {
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const available = useAtomValue(serverEnvironment.coordinatorRecoveryAvailableAtom(environmentId));
  const permitted = useAtomValue(
    serverEnvironment.coordinatorSetupActivate.permissionAtom(environmentId),
  );
  return (
    recovery
      ? available !== null
      : permitted && config?.environment.capabilities.coordinatorSetup === true
  ) ? (
    <SetupContent environmentId={environmentId} recovery={recovery} />
  ) : null;
}
function SetupContent({
  environmentId,
  recovery,
}: {
  readonly environmentId: EnvironmentId;
  readonly recovery: boolean;
}) {
  const m = useMessages();
  const registry = useContext(RegistryContext);
  const controller = recovery
    ? serverEnvironment.coordinatorRecoveryController(registry, environmentId)
    : serverEnvironment.coordinatorSetupController(registry, environmentId);
  const { access, status, busy, error } = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
  );
  const permitted = useAtomValue(
    serverEnvironment.coordinatorSetupActivate.permissionAtom(environmentId),
  );
  const refresh = () => {
    if (!recovery) serverEnvironment.refreshCoordinatorSetupAccess(registry, environmentId);
    void controller.refresh();
  };
  return (
    <section className="flex flex-col items-start gap-3 rounded border p-4">
      <h3 className="font-medium">{m(copy.title)}</h3>
      {access !== "allowed" ? (
        <p>{m(error ? copy.error : copy.waiting)}</p>
      ) : (
        <>
          <p>{m(status ? copy[status.state] : copy.waiting)}</p>
          {status?.supervised === false && status.state === "setup" ? (
            <p>{m(copy.restart_required)}</p>
          ) : null}
          <p>{m(copy.restrictions)}</p>
          <p>{m(copy.relay)}</p>
          {!recovery && status?.state === "enabled" ? (
            <PrivateSchedulesSwitch environmentId={environmentId} />
          ) : null}
          {status && status.blockers.length > 0 ? <p>{status.blockers.join(", ")}</p> : null}
          {error ? <p>{m(copy.error)}</p> : null}
          {!recovery && status?.state === "setup" ? (
            <Button
              onClick={() => void controller.change(false)}
              disabled={busy || error || (!recovery && !permitted)}
            >
              {m(copy.activate)}
            </Button>
          ) : null}
          {status && status.enforcement !== "off" ? (
            <Button
              onClick={() => void controller.change(true)}
              disabled={busy || error || (!recovery && !permitted)}
            >
              {m(copy.reverse)}
            </Button>
          ) : null}
        </>
      )}
      <Button onClick={refresh} disabled={busy}>
        {m(copy.retry)}
      </Button>
    </section>
  );
}

function PrivateSchedulesSwitch({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const allowed = useEnvironmentSettings(
    environmentId,
    (settings) => settings.privateModeSchedulesEnabled,
  );
  const writable = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "save private mode schedules",
  });
  return (
    <label className="flex items-start gap-3">
      <Switch
        checked={allowed}
        disabled={!writable}
        onCheckedChange={(checked) =>
          void updateSettings({
            environmentId,
            input: { patch: { privateModeSchedulesEnabled: checked } },
          })
        }
      />
      <span className="flex flex-col gap-1">
        <span className="font-medium">{m(copy.schedules)}</span>
        <span className="text-muted-foreground">{m(copy.schedulesDetail)}</span>
      </span>
    </label>
  );
}
