import { CoordinatorSetupPanel } from "./workflows/CoordinatorSetupPanel";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import type { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import { T, useMessages } from "gt-react";
import { connectionErrorText } from "@linecamp/client-runtime/connection";
import { useEnvironmentConnection } from "../state/presentation";
import { environmentCatalog } from "../connection/catalog";
import { useAtomCommand } from "../state/use-atom-command";
import { Button } from "./ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "./ui/empty";

export function CoordinatorAccessGate({
  environmentId,
  children,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly children: ReactNode;
}) {
  const { connection } = useEnvironmentConnection(environmentId);
  const retry = useAtomCommand(environmentCatalog.retryNow);
  const m = useMessages();
  if (environmentId !== null && (connection === null || connection?.initializing)) return null;
  if (connection?.coordinatorAccess === undefined) return children;
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>
          <T>LineCamp access</T>
        </EmptyTitle>
        <EmptyDescription>{connectionErrorText(connection, m)}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        {environmentId !== null && <CoordinatorSetupPanel environmentId={environmentId} recovery />}
        {connection.coordinatorAccess.sessionId && (
          <code>{connection.coordinatorAccess.sessionId}</code>
        )}
        {connection.authenticationRequired && (
          <Link to="/settings/connections">
            <T>Connections</T>
          </Link>
        )}
        <Button onClick={() => environmentId !== null && void retry(environmentId)}>
          <T>Retry</T>
        </Button>
      </EmptyContent>
    </Empty>
  );
}
