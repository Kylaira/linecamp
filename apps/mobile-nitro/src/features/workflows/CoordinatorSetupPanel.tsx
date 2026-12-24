import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { useContext, useSyncExternalStore } from "react";
import type { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import { coordinatorSetupCopy as copy } from "@linecamp/client-runtime/coordinator-setup";
import { serverEnvironment } from "../../state/server";
import { useMessages } from "../../i18n/messages";
import { Text, View } from "nitro-ui-renderer";
import { Pressable } from "../../ui/Pressable";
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
    <View layout={{ gap: 12, padding: 12 }}>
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
              layout={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12 }}
              onPress={() => void controller.change(false)}
              disabled={busy || error || (!recovery && !permitted)}
            >
              <Text>{m(copy.activate)}</Text>
            </Pressable>
          ) : null}
          {status && status.enforcement !== "off" ? (
            <Pressable
              layout={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12 }}
              onPress={() => void controller.change(true)}
              disabled={busy || error || (!recovery && !permitted)}
            >
              <Text>{m(copy.reverse)}</Text>
            </Pressable>
          ) : null}
        </>
      )}
      <Pressable
        layout={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12 }}
        onPress={refresh}
        disabled={busy}
      >
        <Text>{m(copy.retry)}</Text>
      </Pressable>
    </View>
  );
}
