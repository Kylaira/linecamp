import { useAtomValue } from "@effect/atom-react";
import type { RoomController } from "@linecamp/client-runtime/room-controller";
import { agentsStillAsked } from "@linecamp/client-runtime/rooms";
import { type EnvironmentId } from "@linecamp/contracts/baseSchemas";
import {
  type Room,
  ROOM_AGENT_HANDOFFS_DEFAULT,
  ROOM_AGENT_HANDOFFS_MAX,
  type RoomMessage,
} from "@linecamp/contracts/room";
import { useGT } from "gt-react";
import { SquareIcon } from "lucide-react";

import { serverEnvironment } from "../../state/server";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

const LIMITS = Array.from({ length: ROOM_AGENT_HANDOFFS_MAX + 1 }, (_, limit) => limit);

/** Whether agents in this room may ask each other for help, and how many times in a row. */
export function RoomHandoffLimit({
  controller,
  environmentId,
  room,
}: {
  readonly controller: RoomController;
  readonly environmentId: EnvironmentId;
  readonly room: Room;
}) {
  const gt = useGT();
  const supported =
    useAtomValue(serverEnvironment.configValueAtom(environmentId))?.environment.capabilities
      .roomHandoffs === true;
  const permitted = useAtomValue(
    serverEnvironment.roomsSetAgentHandoffs.permissionAtom(environmentId),
  );
  if (!supported) return null;
  const label = (limit: number) =>
    limit === 0
      ? gt({ context: "agents may not ask each other for help" })`Off`
      : limit === 1
        ? gt`Once`
        : limit === ROOM_AGENT_HANDOFFS_DEFAULT
          ? gt`Up to ${{ count: limit }} times in a row (recommended)`
          : gt`Up to ${{ count: limit }} times in a row`;
  const limit = room.agentHandoffs ?? 0;
  return (
    <div className="space-y-1.5">
      <label className="flex max-w-sm flex-col gap-1.5">
        {gt`Agents can ask each other`}
        <Select
          value={String(limit)}
          disabled={!permitted || room.archivedAt !== null}
          onValueChange={(value) => void controller.setAgentHandoffs(Number(value))}
        >
          <SelectTrigger>
            <SelectValue>{label(limit)}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {LIMITS.map((option) => (
              <SelectItem key={option} value={String(option)} label={label(option)}>
                {label(option)}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </label>
      <p className="text-muted-foreground">
        {gt`An agent that writes @ and another agent's name asks it for help. Only an Owner can change this.`}
      </p>
    </div>
  );
}

/** Under an agent's message: what came of asking the agents it names, and what a person can do. */
export function RoomHandoffLine({
  controller,
  message,
  disabled,
}: {
  readonly controller: RoomController;
  readonly message: RoomMessage;
  readonly disabled: boolean;
}) {
  const gt = useGT();
  const { handoff } = message;
  if (!handoff || handoff.status === "none") return null;
  const names = handoff.to.map((agent) => agent.profileName).join(", ");
  if (handoff.status === "sent")
    return agentsStillAsked(message) ? (
      <Button
        variant="outline"
        size="xs"
        disabled={disabled}
        onClick={() => void controller.stopHandoffs(message.id)}
      >
        <SquareIcon className="size-3" aria-hidden />
        {gt`Stop the agents`}
      </Button>
    ) : null;
  return (
    <div className="flex flex-wrap items-center gap-2 py-1 text-sm text-muted-foreground">
      <span>
        {handoff.status === "limit"
          ? gt`The agents reached this room's limit. Not asked: ${{ names }}`
          : handoff.status === "failed"
            ? gt`LineCamp could not ask ${{ names }}.`
            : gt`Stopped. Not asked: ${{ names }}`}
      </span>
      {handoff.status === "stopped" ? null : (
        <Button
          variant="outline"
          size="xs"
          disabled={disabled}
          onClick={() => void controller.resumeHandoff(message.id)}
        >
          {handoff.status === "limit" ? gt`Continue` : gt`Try again`}
        </Button>
      )}
    </div>
  );
}
