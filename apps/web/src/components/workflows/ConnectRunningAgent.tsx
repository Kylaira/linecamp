import { useAtomValue } from "@effect/atom-react";
import { liveAgentCommands } from "@linecamp/client-runtime/live-agents";
import type { RoomController } from "@linecamp/client-runtime/room-controller";
import type { EnvironmentId } from "@linecamp/contracts";
import { useGT } from "gt-react";
import * as Option from "effect/Option";
import { useState, useSyncExternalStore } from "react";

import { serverEnvironment } from "../../state/server";
import { usePreparedConnection } from "../../state/session";
import { CommandBlock } from "../CommandBlock";
import { Button } from "../ui/button";
import { Input } from "../ui/input";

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
          {gt`Bring in an agent that is already open in Pi or OpenCode, on this computer or another one. It keeps its session, its tools and its permissions.`}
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
  const commands = liveAgentCommands(connection.value.httpBaseUrl, liveCode.code);
  return (
    <ol className="list-decimal space-y-4 ps-5">
      <li className="space-y-2">
        <p>{gt`On the agent's computer, run this once in a terminal, from the account the agent uses.`}</p>
        <CommandBlock command={commands.install} />
        {commands.thisComputerOnly ? (
          <p className="text-muted-foreground">
            {gt`This address only works on the computer LineCamp runs on. For an agent on another computer, open LineCamp through an address that computer can reach.`}
          </p>
        ) : null}
      </li>
      <li className="space-y-2">
        <p>{gt`In the agent's open session, type this. In Pi, type /reload first.`}</p>
        <CommandBlock command={commands.connect} shell={false} />
        <p className="text-muted-foreground">
          {gt`The code works once and expires in 15 minutes.`}
        </p>
      </li>
      <li role="status">{gt`Waiting for the agent to connect…`}</li>
    </ol>
  );
}
