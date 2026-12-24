import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { coordinatorSetupCopy as copy } from "@linecamp/client-runtime/coordinator-setup";
import type { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import { useMessages } from "gt-react-native";
import { useContext, useSyncExternalStore } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { ListSection } from "../../components/ui/ListSection";
import { serverEnvironment } from "../../state/server";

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
  const allowed = access === "allowed";
  const locked = busy || error || (!recovery && !permitted);
  return (
    <ListSection title={m(copy.title)}>
      <View className="gap-3 p-4">
        <Text>{m(allowed && status ? copy[status.state] : copy.waiting)}</Text>
        {allowed ? (
          <Text textRole="footnote" className="text-foreground-muted">
            {[
              ...(status?.supervised === false && status.state === "setup"
                ? [m(copy.restart_required)]
                : []),
              m(copy.restrictions),
              m(copy.relay),
            ].join("\n\n")}
          </Text>
        ) : null}
        {allowed && status && status.blockers.length > 0 ? (
          <Text textRole="footnote">{status.blockers.join(", ")}</Text>
        ) : null}
        {error ? <ErrorBanner message={m(copy.error)} /> : null}
        <View className="flex-row flex-wrap gap-2">
          {allowed && !recovery && status?.state === "setup" ? (
            <Button
              size="compact"
              tone="primary"
              label={m(copy.activate)}
              disabled={locked}
              onPress={() => void controller.change(false)}
            />
          ) : null}
          {allowed && status && status.enforcement !== "off" ? (
            <Button
              size="compact"
              label={m(copy.reverse)}
              disabled={locked}
              onPress={() => void controller.change(true)}
            />
          ) : null}
          <Button size="compact" label={m(copy.retry)} disabled={busy} onPress={refresh} />
        </View>
      </View>
    </ListSection>
  );
}
