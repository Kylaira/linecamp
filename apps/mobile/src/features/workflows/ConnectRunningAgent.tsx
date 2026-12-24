import { useAtomValue } from "@effect/atom-react";
import {
  CONNECTABLE_TOOLS,
  type ConnectableTool,
  liveAgentCommands,
  liveAgentToolNames,
} from "@linecamp/client-runtime/live-agents";
import type { EnvironmentId } from "@linecamp/contracts";
import { useGT } from "gt-react-native";
import * as Option from "effect/Option";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListSection } from "../../components/ui/ListSection";
import { serverEnvironment } from "../../state/server";
import { usePreparedConnection } from "../../state/session";
import { CopyTextButton } from "../threads/CopyTextButton";
import { LabeledInput } from "./LabeledInput";
import { useRooms } from "./useRooms";

export function ConnectRunningAgent({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const { controller, view } = useRooms(environmentId);
  const { busy, liveCode } = view;
  const agents = useAtomValue(serverEnvironment.liveAgentsAtom(environmentId))?.agents;
  const connection = usePreparedConnection(environmentId);
  const [name, setName] = useState("");
  const [tool, setTool] = useState<ConnectableTool | null>(null);
  if (!liveCode)
    return (
      <View className="gap-4">
        <Text className="text-foreground-muted">
          {gt`Bring in an agent that is already open in Claude Code, Codex, OpenCode or Pi, on this computer or another one. It keeps its session, its tools and its permissions.`}
        </Text>
        <LabeledInput
          label={gt`Name in this room`}
          value={name}
          maxLength={128}
          editable={!busy}
          autoCorrect={false}
          onChangeText={setName}
        />
        <Button
          tone="primary"
          fullWidth
          label={gt`Get connection code`}
          loading={busy}
          disabled={!name.trim()}
          onPress={() => void controller.connectLive(name)}
        />
      </View>
    );
  const agent = agents?.find((candidate) => candidate.profileId === liveCode.profileId);
  if (agent?.status === "online")
    return (
      <View className="gap-4">
        <Text accessibilityLiveRegion="polite">
          {gt`${{ name: agent.name }} is connected. Messages you send here now reach its open session.`}
        </Text>
        <Button
          tone="primary"
          fullWidth
          label={gt`Done`}
          onPress={() => controller.setupAgent("closed")}
        />
      </View>
    );
  if (Option.isNone(connection))
    return (
      <Text className="text-foreground-muted">
        {gt`Reconnect to this server to see the commands.`}
      </Text>
    );
  const commands = tool && liveAgentCommands(connection.value.httpBaseUrl, liveCode.code, tool);
  return (
    <View className="gap-6">
      <ListSection title={gt`Which tool is the agent open in?`}>
        {CONNECTABLE_TOOLS.map((candidate) => (
          <ListChoiceRow
            key={candidate}
            label={liveAgentToolNames[candidate]}
            selected={tool === candidate}
            onPress={() => setTool(candidate)}
          />
        ))}
      </ListSection>
      {commands ? (
        <>
          {commands.install ? (
            <Command
              text={gt`On the agent's computer, run this once in a terminal, from the account the agent uses.`}
              command={commands.install}
            />
          ) : null}
          {commands.reload ? (
            <Command
              text={gt`In the agent's open session, type this so it loads the add-on.`}
              command={commands.reload}
            />
          ) : null}
          <Command
            text={
              commands.install
                ? commands.reload
                  ? gt`In the same session, type this.`
                  : gt`In the agent's open session, type this.`
                : gt`In the agent's open session, type this, with the ! in front.`
            }
            command={commands.connect}
            hint={gt`The code works once and expires in 15 minutes.`}
          />
          {commands.unencrypted ? (
            <Text textRole="footnote" className="text-warning-foreground">
              {gt`This address is not encrypted. Someone on the same network could change what these lines install on the agent's computer. Unless you trust everyone on that network, open LineCamp through Tailscale or an SSH tunnel and get the lines again.`}
            </Text>
          ) : null}
          {commands.thisComputerOnly ? (
            <Text textRole="footnote" className="text-foreground-muted">
              {gt`This address only works on the computer LineCamp runs on. For an agent on another computer, open LineCamp through an address that computer can reach.`}
            </Text>
          ) : null}
          <Text accessibilityLiveRegion="polite" className="text-foreground-muted">
            {gt`Waiting for the agent to connect…`}
          </Text>
        </>
      ) : null}
    </View>
  );
}

function Command({
  text,
  command,
  hint,
}: {
  readonly text: string;
  readonly command: string;
  readonly hint?: string;
}) {
  const gt = useGT();
  return (
    <View className="gap-2">
      <Text>{text}</Text>
      <View className="flex-row items-center gap-2 rounded-2xl bg-subtle py-2 pl-3.5 pr-2">
        <Text selectable className="min-w-0 flex-1 font-mono text-xs text-foreground">
          {command}
        </Text>
        <CopyTextButton accessibilityLabel={gt`Copy command`} text={command} buttonSize={36} />
      </View>
      {hint ? (
        <Text textRole="footnote" className="text-foreground-muted">
          {hint}
        </Text>
      ) : null}
    </View>
  );
}
