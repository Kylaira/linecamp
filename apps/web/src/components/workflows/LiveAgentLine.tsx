import { useAtomValue } from "@effect/atom-react";
import { liveAgentPlace, liveAgentStatusLabel } from "@linecamp/client-runtime/live-agents";
import type { RoomController } from "@linecamp/client-runtime/room-controller";
import type { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import { useGT, useMessages } from "gt-react";
import { useSyncExternalStore } from "react";

import { serverEnvironment } from "../../state/server";
import { Button } from "../ui/button";

export function useLiveAgent(environmentId: EnvironmentId, profileId: string | undefined) {
  return useAtomValue(serverEnvironment.liveAgentsAtom(environmentId))?.agents.find(
    (candidate) => candidate.profileId === profileId,
  );
}

/** Whether a live agent can answer now, and which open session does. */
export function LiveAgentLine({
  environmentId,
  profileId,
}: {
  readonly environmentId: EnvironmentId;
  readonly profileId: string;
}) {
  const m = useMessages();
  const agent = useLiveAgent(environmentId, profileId);
  if (!agent) return null;
  return (
    <span className="text-sm text-muted-foreground">
      {[liveAgentStatusLabel(agent.status, m), liveAgentPlace(agent)].filter(Boolean).join(" · ")}
    </span>
  );
}

export function LiveAgentControls({
  controller,
  environmentId,
  profileId,
}: {
  readonly controller: RoomController;
  readonly environmentId: EnvironmentId;
  readonly profileId: string;
}) {
  const gt = useGT();
  const agent = useLiveAgent(environmentId, profileId);
  const { busy } = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const permitted = useAtomValue(
    serverEnvironment.agentProfilesCreate.permissionAtom(environmentId),
  );
  if (!agent || !permitted) return null;
  const connected = agent.status === "online" || agent.status === "offline";
  return (
    <>
      {agent.status === "online" ? null : (
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => void controller.renewLiveCode(profileId)}
        >{gt`Connect`}</Button>
      )}
      {connected ? (
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => void controller.disconnectLive(profileId)}
        >{gt`Disconnect`}</Button>
      ) : null}
    </>
  );
}
