import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { useContext, useSyncExternalStore } from "react";
import type { EnvironmentId } from "@linecamp/contracts";
import { coordinatorSetupCopy as copy } from "@linecamp/client-runtime/coordinator-setup";
import { serverEnvironment } from "../../state/server";
import { useMessages } from "gt-react-native";
import { View, Pressable } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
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
    <View className="gap-3 rounded border border-border-subtle p-4">
      <Text>{m(copy.title)}</Text>
      {access !== "allowed" ? (
        <Text>{m(error ? copy.error : copy.waiting)}</Text>
      ) : (
        <>
          <Text>{m(status ? copy[status.state] : copy.waiting)}</Text>
          {status?.supervised === false && status.state === "setup" ? (
            <Text>{m(copy.restart_required)}</Text>
          ) : null}
          <Text>{m(copy.restrictions)}</Text>
          <Text>{m(copy.relay)}</Text>
          {status && status.blockers.length > 0 ? <Text>{status.blockers.join(", ")}</Text> : null}
          {error ? <Text>{m(copy.error)}</Text> : null}
          {!recovery && status?.state === "setup" ? (
            <Pressable
              className="min-h-11 justify-center rounded border border-border-subtle px-3"
              onPress={() => void controller.change(false)}
              disabled={busy || error || (!recovery && !permitted)}
            >
              <Text>{m(copy.activate)}</Text>
            </Pressable>
          ) : null}
          {status && status.enforcement !== "off" ? (
            <Pressable
              className="min-h-11 justify-center rounded border border-border-subtle px-3"
              onPress={() => void controller.change(true)}
              disabled={busy || error || (!recovery && !permitted)}
            >
              <Text>{m(copy.reverse)}</Text>
            </Pressable>
          ) : null}
        </>
      )}
      <Pressable
        className="min-h-11 justify-center rounded border border-border-subtle px-3"
        onPress={refresh}
        disabled={busy}
      >
        <Text>{m(copy.retry)}</Text>
      </Pressable>
    </View>
  );
}
