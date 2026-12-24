import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { useContext, useSyncExternalStore } from "react";
import type { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import { coordinatorSetupCopy as copy } from "@linecamp/client-runtime/coordinator-setup";
import { serverEnvironment } from "../../state/server";
import { useMessages } from "gt-react";
import { Button } from "../ui/button";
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
