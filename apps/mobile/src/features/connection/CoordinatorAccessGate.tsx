import { CoordinatorSetupPanel } from "../workflows/CoordinatorSetupPanel";
import { useNavigation } from "@react-navigation/native";
import type { ReactNode } from "react";
import type { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import { View } from "react-native";
import { useGT, useMessages } from "gt-react-native";
import { connectionErrorText } from "@linecamp/client-runtime/connection";
import { useEnvironmentConnection } from "../../state/presentation";
import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { useRetryEnvironment } from "./useRetryEnvironment";

export function CoordinatorAccessGate({
  environmentId,
  children,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly children: ReactNode;
}) {
  const { connection } = useEnvironmentConnection(environmentId);
  const retry = useRetryEnvironment();
  const navigation = useNavigation();
  const gt = useGT();
  const m = useMessages();
  if (environmentId !== null && (connection === null || connection?.initializing)) return null;
  if (connection?.coordinatorAccess === undefined) return children;
  return (
    <View className="flex-1 items-center justify-center gap-3 px-8">
      <AppText>{gt`LineCamp access`}</AppText>
      <AppText>{connectionErrorText(connection, m)}</AppText>
      <AppText selectable>{connection.coordinatorAccess.sessionId}</AppText>
      {environmentId !== null && <CoordinatorSetupPanel environmentId={environmentId} recovery />}
      {connection.authenticationRequired && (
        <Button label={gt`Connections`} onPress={() => navigation.navigate("Connections")} />
      )}
      <Button
        label={gt`Retry`}
        onPress={() => {
          if (environmentId !== null) void retry(environmentId);
        }}
      />
    </View>
  );
}
