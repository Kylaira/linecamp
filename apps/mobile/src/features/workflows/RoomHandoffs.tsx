import { useAtomValue } from "@effect/atom-react";
import type { RoomController } from "@linecamp/client-runtime/room-controller";
import { agentsStillAsked } from "@linecamp/client-runtime/rooms";
import type { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import {
  type Room,
  ROOM_AGENT_HANDOFFS_DEFAULT,
  ROOM_AGENT_HANDOFFS_MAX,
  type RoomMessage,
} from "@linecamp/contracts/room";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ListSection } from "../../components/ui/ListSection";
import { serverEnvironment } from "../../state/server";
import { ProfileChoice } from "./ProfileChoice";

const LIMITS = Array.from({ length: ROOM_AGENT_HANDOFFS_MAX + 1 }, (_, limit) => limit);

/** Whether agents in this room may ask each other for help, and how many times in a row. */
export function RoomHandoffLimit({
  controller,
  environmentId,
  room,
  busy,
}: {
  readonly controller: RoomController;
  readonly environmentId: EnvironmentId;
  readonly room: Room;
  readonly busy: boolean;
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
  return (
    <ListSection
      footer={gt`An agent that writes @ and another agent's name asks it for help. Only an Owner can change this.`}
    >
      <ProfileChoice
        icon="arrow.triangle.2.circlepath"
        label={gt`Agents can ask each other`}
        items={LIMITS.map((limit) => ({ id: String(limit), title: label(limit) }))}
        value={String(room.agentHandoffs ?? 0)}
        disabled={busy || !permitted || room.archivedAt !== null}
        onSelect={(limit) => void controller.setAgentHandoffs(Number(limit))}
      />
    </ListSection>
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
        size="compact"
        icon="stop.fill"
        label={gt`Stop the agents`}
        disabled={disabled}
        onPress={() => void controller.stopHandoffs(message.id)}
      />
    ) : null;
  return (
    <View className="gap-2 px-1">
      <Text className="text-sm text-foreground-muted">
        {handoff.status === "limit"
          ? gt`The agents reached this room's limit. Not asked: ${{ names }}`
          : handoff.status === "failed"
            ? gt`LineCamp could not ask ${{ names }}.`
            : gt`Stopped. Not asked: ${{ names }}`}
      </Text>
      {handoff.status === "stopped" ? null : (
        <Button
          size="compact"
          label={handoff.status === "limit" ? gt`Continue` : gt`Try again`}
          disabled={disabled}
          onPress={() => void controller.resumeHandoff(message.id)}
        />
      )}
    </View>
  );
}
