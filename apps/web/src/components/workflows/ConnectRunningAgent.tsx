import { useAtomValue } from "@effect/atom-react";
import {
  CONNECTABLE_TOOLS,
  type ConnectableTool,
  liveAgentCommands,
  liveAgentToolNames,
} from "@linecamp/client-runtime/live-agents";
import type { RoomController } from "@linecamp/client-runtime/room-controller";
import type { EnvironmentId } from "@linecamp/contracts";
import { projectDocUrl } from "@linecamp/contracts/homepage";
import { useGT } from "gt-react";
import * as Option from "effect/Option";
import { useState, useSyncExternalStore } from "react";

import { serverEnvironment } from "../../state/server";
import { usePreparedConnection } from "../../state/session";
import { CommandBlock } from "../CommandBlock";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";

const REMOTE_ACCESS_GUIDE_URL = projectDocUrl("user/remote-access.md");

export function ConnectRunningAgent({
  controller,
  environmentId,
}: {
  readonly controller: RoomController;
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const { busy, liveCode } = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const agents = useAtomValue(serverEnvironment.liveAgentsAtom(environmentId))?.agents;
  const connection = usePreparedConnection(environmentId);
  const [name, setName] = useState("");
  const [tool, setTool] = useState<ConnectableTool | null>(null);
  if (!liveCode)
    return (
      <form
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          void controller.connectLive(name);
        }}
      >
        <p className="text-muted-foreground">
          {gt`Bring in an agent that is already open in Claude Code, Codex, OpenCode or Pi, on this computer or another one. It keeps its session, its tools and its permissions.`}
        </p>
        <label className="block space-y-1">
          <span>{gt`Name in this room`}</span>
          <Input
            value={name}
            maxLength={128}
            disabled={busy}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <Button type="submit" disabled={busy || !name.trim()}>{gt`Get connection code`}</Button>
      </form>
    );
  const agent = agents?.find((candidate) => candidate.profileId === liveCode.profileId);
  if (agent?.status === "online")
    return (
      <p role="status">
        {gt`${{ name: agent.name }} is connected. Messages you send here now reach its open session.`}
      </p>
    );
  if (Option.isNone(connection)) return <p>{gt`Reconnect to this server to see the commands.`}</p>;
  const commands = tool && liveAgentCommands(connection.value.httpBaseUrl, liveCode.code, tool);
  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <p>{gt`Which tool is the agent open in?`}</p>
        <ToggleGroup
          variant="outline"
          aria-label={gt`Which tool is the agent open in?`}
          value={tool ? [tool] : []}
          onValueChange={([next]) => {
            const chosen = CONNECTABLE_TOOLS.find((candidate) => candidate === next);
            if (chosen) setTool(chosen);
          }}
        >
          {CONNECTABLE_TOOLS.map((candidate) => (
            <ToggleGroupItem key={candidate} value={candidate}>
              {liveAgentToolNames[candidate]}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
      {commands ? (
        <>
          <ol className="list-decimal space-y-4 ps-5">
            {commands.install ? (
              <li className="space-y-2">
                <p>{gt`On the agent's computer, run this once in a terminal, from the account the agent uses.`}</p>
                <CommandBlock command={commands.install} />
              </li>
            ) : null}
            {commands.reload ? (
              <li className="space-y-2">
                <p>{gt`In the agent's open session, type this so it loads the add-on.`}</p>
                <CommandBlock command={commands.reload} shell={false} />
              </li>
            ) : null}
            <li className="space-y-2">
              <p>
                {commands.install
                  ? commands.reload
                    ? gt`In the same session, type this.`
                    : gt`In the agent's open session, type this.`
                  : gt`In the agent's open session, type this, with the ! in front.`}
              </p>
              <CommandBlock command={commands.connect} shell={false} />
              <p className="text-muted-foreground">
                {gt`The code works once and expires in 15 minutes.`}
              </p>
            </li>
          </ol>
          {commands.unencrypted ? (
            <p role="note" className="text-warning-foreground">
              {gt`This address is not encrypted. Someone on the same network could change what these lines install on the agent's computer. Unless you trust everyone on that network, open LineCamp through Tailscale or an SSH tunnel and get the lines again.`}{" "}
              <a
                href={REMOTE_ACCESS_GUIDE_URL}
                target="_blank"
                rel="noreferrer"
                className="underline underline-offset-2"
              >
                {gt`How to set that up`}
              </a>
            </p>
          ) : null}
          {commands.thisComputerOnly ? (
            <p className="text-muted-foreground">
              {gt`This address only works on the computer LineCamp runs on. For an agent on another computer, open LineCamp through an address that computer can reach.`}
            </p>
          ) : null}
          <p role="status">{gt`Waiting for the agent to connect…`}</p>
        </>
      ) : null}
    </div>
  );
}
