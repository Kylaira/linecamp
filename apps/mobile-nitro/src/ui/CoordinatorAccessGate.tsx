import { CoordinatorSetupPanel } from "../features/workflows/CoordinatorSetupPanel";
import { openTabDetail } from "../navigation/rootNavigation.ts";
import type { ReactNode } from "react";
import type { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import { useAtomValue } from "@effect/atom-react";
import { Text, View } from "nitro-ui-renderer";
import { msg } from "gt-i18n";
import { connectionErrorText } from "@linecamp/client-runtime/connection";
import { runAtomCommand } from "@linecamp/client-runtime/state/runtime";
import { environmentPresentations, environmentCatalog } from "../state/environments.ts";
import { appAtomRegistry } from "../state/registry.ts";
import { useMessages } from "../i18n/messages.ts";
import { Pressable } from "./Pressable.tsx";

export function CoordinatorAccessGate({
  environmentId,
  children,
}: {
  readonly environmentId: EnvironmentId;
  readonly children: ReactNode;
}) {
  const connection = useAtomValue(environmentPresentations.connectionAtom(environmentId));
  const m = useMessages();
  if (environmentId !== null && (connection === null || connection?.initializing)) return null;
  if (connection?.coordinatorAccess === undefined) return children;
  return (
    <View>
      <Text>{m(msg("LineCamp access"))}</Text>
      <Text>{connectionErrorText(connection, m) ?? ""}</Text>
      <Text>{connection.coordinatorAccess.sessionId ?? ""}</Text>
      {environmentId !== null && <CoordinatorSetupPanel environmentId={environmentId} recovery />}
      {connection.authenticationRequired && (
        <Pressable onPress={() => openTabDetail("SettingsTab", "Environments")}>
          <Text>{m(msg("Connections"))}</Text>
        </Pressable>
      )}
      <Pressable
        onPress={() => {
          void runAtomCommand(appAtomRegistry, environmentCatalog.retryNow, environmentId);
        }}
      >
        <Text>{m(msg("Retry"))}</Text>
      </Pressable>
    </View>
  );
}
