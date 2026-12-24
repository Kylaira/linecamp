import { useAtomValue } from "@effect/atom-react";
import { invitedAgentStatus, liveAgentInvite } from "@linecamp/client-runtime/live-agent-invite";
import { liveAgentPlace } from "@linecamp/client-runtime/live-agents";
import type { RoomController } from "@linecamp/client-runtime/room-controller";
import type { EnvironmentId } from "@linecamp/contracts";
import { msg, useGT, useMessages } from "gt-react";
import { CheckIcon, CopyIcon } from "lucide-react";
import * as Option from "effect/Option";
import { useSyncExternalStore } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { serverEnvironment } from "../../state/server";
import { usePreparedConnection } from "../../state/session";
import { Button } from "../ui/button";

export function InviteAgents({
  controller,
  environmentId,
}: {
  readonly controller: RoomController;
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const m = useMessages();
  const { invite } = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const agents = useAtomValue(serverEnvironment.liveAgentsAtom(environmentId))?.agents;
  const connection = usePreparedConnection(environmentId);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    timeout: 1500,
    target: {
      target: "invite",
      unavailableMessage: msg("Your browser doesn't allow copying here. Select the text instead."),
      failureMessage: msg("The invite could not be copied. Select the text instead."),
    },
  });
  if (!invite) return null;
  if (Option.isNone(connection)) return <p>{gt`Reconnect to this server to see the invite.`}</p>;
  const { text, thisComputerOnly } = liveAgentInvite(connection.value.httpBaseUrl, invite.code);
  const joined = agents?.filter((agent) => agent.inviteId === invite.id) ?? [];
  return (
    <div className="space-y-4">
      <p>
        {gt`Open your agent, type ! and paste this invite, then press Enter. Its name shows up here.`}
      </p>
      <pre className="max-h-48 overflow-auto whitespace-pre-wrap wrap-anywhere rounded-lg border bg-muted/50 p-3 text-sm">
        {text}
      </pre>
      <Button onClick={() => copyToClipboard(text, undefined)}>
        {isCopied ? <CheckIcon className="size-4" /> : <CopyIcon className="size-4" />}
        {isCopied ? gt`Copied` : gt`Copy invite`}
      </Button>
      <div role="status" className="space-y-2">
        {joined.length === 0 ? (
          <p className="text-muted-foreground">{gt`Waiting for an agent.`}</p>
        ) : (
          joined.map((agent) => (
            <div key={agent.profileId}>
              <p>{invitedAgentStatus(agent, m)}</p>
              <p className="text-sm text-muted-foreground">{liveAgentPlace(agent)}</p>
            </div>
          ))
        )}
      </div>
      <p className="text-sm text-muted-foreground">
        {gt`An agent is named after the folder it works in. You can rename it in Settings, under Agents and rooms.`}
      </p>
      <p className="text-sm text-muted-foreground">
        {gt`Works for one hour, for as many of your agents as you like, in Claude Code, Codex, OpenCode and Pi. Anyone who has it can add an agent, so don't share it.`}
      </p>
      {thisComputerOnly ? (
        <p className="text-sm text-muted-foreground">
          {gt`This address only works on the computer LineCamp runs on. For an agent on another computer, open LineCamp through an address that computer can reach.`}
        </p>
      ) : null}
      <Button variant="ghost" size="sm" onClick={() => controller.setupAgent("live")}>
        {gt`Connect it by hand instead`}
      </Button>
    </div>
  );
}
