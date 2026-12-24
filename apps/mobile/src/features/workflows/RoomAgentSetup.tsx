import { useAtomValue } from "@effect/atom-react";
import { connectAgentHost } from "@linecamp/client-runtime/state/agent-profile-editor";
import type { EnvironmentId } from "@linecamp/contracts";
import { RegistryContext } from "@effect/atom-react";
import { msg, useGT, useMessages } from "gt-react-native";
import { useContext, useRef, useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRow } from "../../components/ui/ListRow";
import { ListSection } from "../../components/ui/ListSection";
import { SecretTextInput } from "../../components/ui/SecretTextInput";
import { peerLinkEnvironment } from "../../state/peerLinks";
import { serverEnvironment } from "../../state/server";
import { ProfileEditor } from "./AgentProfilesPanel";
import { ConnectRunningAgent } from "./ConnectRunningAgent";
import { InviteAgents } from "./InviteAgents";
import { LabeledInput } from "./LabeledInput";
import { useRooms } from "./useRooms";

export function RoomAgentSetup({
  environmentId,
  roomId,
}: {
  readonly environmentId: EnvironmentId;
  readonly roomId: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const { controller, view } = useRooms(environmentId);
  const {
    agentSetup,
    agentHost,
    savedAgent,
    agentSetupGeneration,
    authorityGeneration,
    busy,
    profiles,
  } = view;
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
  if (savedAgent)
    return (
      <View className="gap-4">
        <Text className="text-foreground-muted">
          {m(msg("Agent saved. Retry adding it to this room."))}
        </Text>
        <Button
          tone="primary"
          fullWidth
          label={m(msg("Add to room"))}
          loading={busy}
          disabled={!canAdd}
          onPress={() =>
            void controller.addAgent(savedAgent, roomId, authorityGeneration, agentSetupGeneration)
          }
        />
      </View>
    );
  if (agentSetup === "create" && canCreate)
    return (
      <ProfileEditor
        key={agentHost ?? environmentId}
        environmentId={environmentId}
        initialEnvironmentId={agentHost ?? environmentId}
        onSaved={(profile) =>
          void controller.addAgent(profile, roomId, authorityGeneration, agentSetupGeneration)
        }
        onClose={() => controller.setupAgent("choose")}
      />
    );
  if (agentSetup === "invite" && canCreate) return <InviteAgents environmentId={environmentId} />;
  if (agentSetup === "live" && canCreate)
    return <ConnectRunningAgent environmentId={environmentId} />;
  if (agentSetup === "connect" && canCreate && canLink)
    return (
      <ConnectAgentHost
        environmentId={environmentId}
        onLinked={(host) =>
          controller.connectedAgentHost(host, roomId, authorityGeneration, agentSetupGeneration)
        }
      />
    );
  const available = controller.availableAgents();
  return (
    <>
      {canCreate && canInvite ? (
        <ListSection>
          <ListRow
            icon="person.badge.plus"
            label={gt`Invite an agent`}
            description={gt`Any agent that is already open, on any computer, even if it isn't listed here.`}
            disabled={busy}
            onPress={() => void controller.inviteAgents()}
          />
        </ListSection>
      ) : null}
      {profiles._tag === "Failure" ? (
        <ErrorBanner message={m(msg("Agents unavailable. Refresh to retry."))} />
      ) : available.length > 0 ? (
        <ListSection title={m(msg("Agents"))}>
          {available.map((profile) => (
            <ListActionRow
              key={profile.id}
              icon="person.crop.circle"
              label={profile.name}
              {...(profile.purpose ? { description: profile.purpose } : {})}
              disabled={busy || !canAdd}
              onPress={() =>
                void controller.addAgent(profile, roomId, authorityGeneration, agentSetupGeneration)
              }
            />
          ))}
        </ListSection>
      ) : null}
      {canCreate ? (
        <ListSection title={gt`New agent`}>
          {canConnectRunning ? (
            <ListRow
              icon="link"
              label={gt`Connect a running agent`}
              disabled={busy}
              onPress={() => controller.setupAgent("live")}
            />
          ) : null}
          <ListRow
            icon="plus"
            label={m(msg("Create agent"))}
            disabled={busy}
            onPress={() => controller.setupAgent("create", environmentId)}
          />
          {canLink ? (
            <ListRow
              icon="desktopcomputer"
              label={m(msg("Connect machine"))}
              disabled={busy}
              onPress={() => controller.setupAgent("connect")}
            />
          ) : null}
        </ListSection>
      ) : (
        <Text textRole="footnote" className="px-4 text-foreground-muted">
          {m(msg("An Owner can create agents and connect machines. You can add existing agents."))}
        </Text>
      )}
    </>
  );
}

function ConnectAgentHost({
  environmentId,
  onLinked,
}: {
  readonly environmentId: EnvironmentId;
  readonly onLinked: (host: EnvironmentId) => void;
}) {
  const m = useMessages();
  const registry = useContext(RegistryContext);
  const [address, setAddress] = useState("");
  const [pairingCode, setPairingCode] = useState("");
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const inFlight = useRef(false);
  return (
    <View className="gap-4">
      <Text className="text-foreground-muted">
        {m(
          msg(
            "Enter the machine’s LineCamp address and a pairing code from that machine. The server saves the connection for your other devices.",
          ),
        )}
      </Text>
      <LabeledInput
        label={m(msg("Machine address"))}
        value={address}
        editable={!pending}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="url"
        onChangeText={(value) => {
          setAddress(value);
          setPairingCode("");
        }}
      />
      <SecretTextInput
        accessibilityLabel={m(msg("Pairing code"))}
        placeholder={m(msg("Pairing code"))}
        value={pairingCode}
        editable={!pending}
        onSubmitEditing={setPairingCode}
        onChangeText={setPairingCode}
      />
      {failed ? (
        <ErrorBanner
          message={m(msg("Could not connect. Check the address and use a fresh pairing code."))}
        />
      ) : null}
      <Button
        tone="primary"
        fullWidth
        label={pending ? m(msg("Connecting…")) : m(msg("Connect machine"))}
        loading={pending}
        disabled={!address.trim() || !pairingCode.trim()}
        onPress={async () => {
          if (inFlight.current) return;
          inFlight.current = true;
          setPending(true);
          setFailed(false);
          const result = await connectAgentHost(
            registry,
            peerLinkEnvironment,
            environmentId,
            address,
            pairingCode,
          );
          setPairingCode("");
          inFlight.current = false;
          setPending(false);
          if (result._tag === "Success") onLinked(result.value.environmentId);
          else setFailed(true);
        }}
      />
    </View>
  );
}
