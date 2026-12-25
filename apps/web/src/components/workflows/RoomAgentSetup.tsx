import { useSyncExternalStore } from "react";
import { useAtomValue } from "@effect/atom-react";
import type { RoomController } from "@linecamp/client-runtime/room-controller";
import type { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import { msg, useMessages } from "gt-react";
import { serverEnvironment } from "../../state/server";
import { peerLinkEnvironment } from "../../state/peerLinks";
import { Button } from "../ui/button";
import { LinkEnvironmentDialog } from "../settings/LinkedEnvironmentsSettings";
import { ProfileEditor } from "./AgentProfilesPanel";
import { ConnectRunningAgent } from "./ConnectRunningAgent";
import { InviteAgents } from "./InviteAgents";

export function RoomAgentSetup({
  controller,
  environmentId,
  roomId,
}: {
  readonly controller: RoomController;
  readonly environmentId: EnvironmentId;
  readonly roomId: string;
}) {
  const m = useMessages();
  const {
    agentSetup,
    agentHost,
    savedAgent,
    agentSetupGeneration,
    authorityGeneration,
    busy,
    detail,
    profiles,
  } = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const canAdd = useAtomValue(serverEnvironment.roomsSetMember.permissionAtom(environmentId));
  const canCreate = useAtomValue(
    serverEnvironment.agentProfilesCreate.permissionAtom(environmentId),
  );
  const capabilities = useAtomValue(serverEnvironment.configValueAtom(environmentId))?.environment
    .capabilities;
  const canInvite = capabilities?.liveAgentInvites === true;
  // The invite leads there on servers that have one.
  const canConnectRunning = capabilities?.liveAgents === true && !canInvite;
  const canLink = useAtomValue(peerLinkEnvironment.link.permissionAtom(environmentId));
  if (detail._tag !== "Success" || detail.value.room.archivedAt !== null) return null;
  if (agentSetup === "closed")
    return (
      <Button disabled={!canAdd || busy} onClick={() => controller.setupAgent("choose")}>
        {m(msg("Add agent"))}
      </Button>
    );
  return (
    <section className="space-y-3 rounded-lg border p-4" aria-label={m(msg("Add agent"))}>
      <h4>{m(msg("Add agent"))}</h4>
      {savedAgent ? (
        <>
          <p>{m(msg("Agent saved. Retry adding it to this room."))}</p>
          <Button
            disabled={busy || !canAdd}
            onClick={() =>
              void controller.addAgent(
                savedAgent,
                roomId,
                authorityGeneration,
                agentSetupGeneration,
              )
            }
          >
            {m(msg("Add to room"))}
          </Button>
        </>
      ) : agentSetup === "create" && canCreate ? (
        <ProfileEditor
          key={agentHost ?? environmentId}
          environmentId={environmentId}
          initialEnvironmentId={agentHost ?? environmentId}
          onSaved={(profile) =>
            void controller.addAgent(profile, roomId, authorityGeneration, agentSetupGeneration)
          }
          onClose={() => controller.setupAgent("choose")}
        />
      ) : agentSetup === "invite" && canCreate ? (
        <InviteAgents controller={controller} environmentId={environmentId} />
      ) : agentSetup === "live" && canCreate ? (
        <ConnectRunningAgent controller={controller} environmentId={environmentId} />
      ) : (
        <>
          {canCreate && canInvite ? (
            <div className="space-y-2">
              <Button disabled={busy} onClick={() => void controller.inviteAgents()}>
                {m(msg("Invite an agent"))}
              </Button>
              <p className="text-muted-foreground">
                {m(
                  msg(
                    "Any agent that is already open, on any computer, even if it isn't listed here.",
                  ),
                )}
              </p>
            </div>
          ) : null}
          <p>{m(msg("Choose an existing agent, or create one for this room."))}</p>
          {profiles._tag !== "Success" ? (
            <p>{m(msg("Agents unavailable. Refresh to retry."))}</p>
          ) : controller.availableAgents().length === 0 ? (
            <p>{m(msg("No other agents available."))}</p>
          ) : (
            controller.availableAgents().map((profile) => (
              <Button
                key={profile.id}
                disabled={busy || !canAdd}
                onClick={() =>
                  void controller.addAgent(
                    profile,
                    roomId,
                    authorityGeneration,
                    agentSetupGeneration,
                  )
                }
              >
                {profile.name}
              </Button>
            ))
          )}
          <div className="flex flex-wrap gap-2">
            {canCreate ? (
              <Button
                disabled={busy}
                onClick={() => controller.setupAgent("create", environmentId)}
              >
                {m(msg("Create agent"))}
              </Button>
            ) : (
              <p>
                {m(
                  msg(
                    "An Owner can create agents and connect machines. You can add existing agents.",
                  ),
                )}
              </p>
            )}
            {canCreate && canConnectRunning ? (
              <Button disabled={busy} onClick={() => controller.setupAgent("live")}>
                {m(msg("Connect a running agent"))}
              </Button>
            ) : null}
            {canCreate && canLink ? (
              <Button disabled={busy} onClick={() => controller.setupAgent("connect")}>
                {m(msg("Connect machine"))}
              </Button>
            ) : null}
          </div>
        </>
      )}
      <Button variant="outline" disabled={busy} onClick={() => controller.setupAgent("closed")}>
        {m(msg("Close"))}
      </Button>
      {agentSetup === "connect" && canCreate && canLink ? (
        <LinkEnvironmentDialog
          environmentId={environmentId}
          open
          onOpenChange={(open) => {
            const current = controller.getSnapshot();
            if (
              !open &&
              current.agentSetup === "connect" &&
              current.selected === roomId &&
              current.authorityGeneration === authorityGeneration &&
              current.agentSetupGeneration === agentSetupGeneration
            )
              controller.setupAgent("choose");
          }}
          onLinked={(peer) =>
            controller.connectedAgentHost(
              peer.environmentId,
              roomId,
              authorityGeneration,
              agentSetupGeneration,
            )
          }
        />
      ) : null}
    </section>
  );
}
