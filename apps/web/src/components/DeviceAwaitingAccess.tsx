import type { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import { T, useGT } from "gt-react";
import { RefreshCwIcon } from "lucide-react";

import { environmentCatalog } from "../connection/catalog";
import { useEnvironments } from "../state/environments";
import { useAtomCommand } from "../state/use-atom-command";
import { Button } from "./ui/button";
import { EmptyDescription, EmptyHeader, EmptyTitle } from "./ui/empty";

/** Servers that refuse this paired device until an owner gives it a role, if no server lets it in. */
export function useEnvironmentsAwaitingAccess(): ReadonlyArray<EnvironmentId> {
  const { environments } = useEnvironments();
  if (environments.some(({ connection }) => connection.phase === "connected")) return [];
  return environments
    .filter(({ connection }) => connection.coordinatorAccess?.status === "blocked")
    .map(({ environmentId }) => environmentId);
}

export function DeviceAwaitingAccess({
  environmentIds,
}: {
  readonly environmentIds: ReadonlyArray<EnvironmentId>;
}) {
  const gt = useGT();
  const retry = useAtomCommand(environmentCatalog.retryNow);
  return (
    <EmptyHeader className="max-w-none">
      <EmptyTitle>
        <T>This device is waiting for access</T>
      </EmptyTitle>
      <EmptyDescription>
        {gt`It is paired, but an owner has to let it in. On a device that is already an owner, open Settings → Agents and rooms → Device access and give this one a role.`}
      </EmptyDescription>
      <div className="mt-6 flex justify-center">
        <Button
          size="sm"
          onClick={() => {
            for (const environmentId of environmentIds) void retry(environmentId);
          }}
        >
          <RefreshCwIcon className="size-4" />
          <T>Check again</T>
        </Button>
      </div>
    </EmptyHeader>
  );
}
