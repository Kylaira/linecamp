import { useAtomValue } from "@effect/atom-react";
import { invitedAgentStatus, liveAgentInvite } from "@linecamp/client-runtime/live-agent-invite";
import { liveAgentPlace } from "@linecamp/client-runtime/live-agents";
import type { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import { useGT, useMessages } from "gt-react-native";
import * as Option from "effect/Option";
import { useState } from "react";
import { View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { useDeadlinePassed } from "../../lib/clock";
import { tryCopyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { serverEnvironment } from "../../state/server";
import { usePreparedConnection } from "../../state/session";
import { AgentAddressNotes } from "./AgentAddressNotes";
import { useRooms } from "./useRooms";

const COPIED_FOR_MS = 2_000;

export function InviteAgents({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const m = useMessages();
  const { controller, view } = useRooms(environmentId);
  const { detail, invite, busy } = view;
  const agents = useAtomValue(serverEnvironment.liveAgentsAtom(environmentId))?.agents;
  const connection = usePreparedConnection(environmentId);
  const [copiedAt, setCopiedAt] = useState<number | null>(null);
  const copiedEnded = useDeadlinePassed(copiedAt === null ? null : copiedAt + COPIED_FOR_MS);
  const copied = copiedAt !== null && !copiedEnded;
  if (!invite || detail._tag !== "Success") return null;
  if (Option.isNone(connection))
    return (
      <Text className="text-foreground-muted">
        {gt`Reconnect to this server to see the invite.`}
      </Text>
    );
  const line = liveAgentInvite(connection.value.httpBaseUrl, invite.code);
  const joined = agents?.filter((agent) => agent.inviteId === invite.id) ?? [];
  const anyOnline = joined.some((agent) => agent.status === "online");
  return (
    <View className="gap-6">
      <Text>
        {gt`Open your agent, type ! and paste this invite, then press Enter. Its name shows up here.`}
      </Text>
      <View className="gap-4 rounded-2xl bg-subtle p-4">
        <Text selectable numberOfLines={7} textRole="footnote" className="text-foreground-muted">
          {line.text}
        </Text>
        <Button
          tone="primary"
          fullWidth
          icon={copied ? "checkmark" : "doc.on.doc"}
          label={copied ? gt`Copied` : gt`Copy invite`}
          onPress={async () => {
            if (await tryCopyTextWithHaptic(line.text, { target: "invite" }))
              setCopiedAt(Date.now());
            else Dialog.alert(gt`Could not copy`, gt`Try again.`);
          }}
        />
      </View>
      <AgentAddressNotes address={line} />
      <View accessibilityLiveRegion="polite" className="gap-4">
        {joined.length === 0 ? (
          <Text className="text-foreground-muted">{gt`Waiting for an agent.`}</Text>
        ) : (
          joined.map((agent) => (
            <View key={agent.profileId} className="flex-row gap-3">
              <SymbolView
                name={agent.status === "online" ? "checkmark.circle.fill" : "clock"}
                size={20}
                tintColorClassName={
                  agent.status === "online"
                    ? "accent-adaptive-emerald-600-400"
                    : "accent-foreground-muted"
                }
                type="monochrome"
              />
              <View className="min-w-0 flex-1 gap-0.5">
                <Text>{invitedAgentStatus(agent, m)}</Text>
                <Text textRole="footnote" className="text-foreground-muted">
                  {liveAgentPlace(agent)}
                </Text>
              </View>
            </View>
          ))
        )}
      </View>
      {anyOnline ? (
        <Button
          tone="secondary"
          fullWidth
          label={gt`Done`}
          onPress={() => controller.setupAgent("closed")}
        />
      ) : null}
      <View className="gap-3">
        <Text textRole="footnote" className="text-foreground-muted">
          {gt`An agent is named after the folder it works in. You can rename it in Settings, under Agents and rooms.`}
        </Text>
        <Text textRole="footnote" className="text-foreground-muted">
          {gt`Works for one hour, for as many of your agents as you like, in Claude Code, Codex, Antigravity, OpenCode and Pi. Anyone who has it can add an agent, so don't share it. Ending it keeps the agents that already joined.`}
        </Text>
        <Button
          tone="text"
          size="compact"
          disabled={busy}
          label={gt`End invite`}
          onPress={() => void controller.endInvite()}
        />
        <Button
          tone="text"
          size="compact"
          label={gt`Connect it by hand instead`}
          onPress={() => controller.setupAgent("live")}
        />
      </View>
    </View>
  );
}
