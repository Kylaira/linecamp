import { useState, useRef, useSyncExternalStore } from "react";
import { useAtomValue } from "@effect/atom-react";
import type { RoomController } from "@linecamp/client-runtime/room-controller";
import { connectAgentHost } from "@linecamp/client-runtime/state/agent-profile-editor";
import type { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import { msg } from "gt-i18n";
import { useMessages } from "../../i18n/messages";
import { View, Text, TextInput } from "nitro-ui-renderer";
import { Pressable } from "../../ui/Pressable";
import { appAtomRegistry } from "../../state/registry";
import { promptSecret } from "../../ui/uikit";
import { serverEnvironment } from "../../state/server";
import { peerLinkEnvironment } from "../../state/peerLinks";
import { ProfileEditor } from "./AgentProfilesPanel";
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
  const canLink = useAtomValue(peerLinkEnvironment.link.permissionAtom(environmentId));
  if (detail._tag !== "Success" || detail.value.room.archivedAt !== null) return null;
  if (agentSetup === "closed")
    return (
      <Pressable
        layout={{ minHeight: 44, justifyContent: "center", padding: 12 }}
        disabled={!canAdd || busy}
        onPress={() => controller.setupAgent("choose")}
      >
        <Text>{m(msg("Add agent"))}</Text>
      </Pressable>
    );
  return (
    <View layout={{ gap: 12, padding: 12 }}>
      <Text>{m(msg("Add agent"))}</Text>
      {savedAgent ? (
        <>
          <Text>{m(msg("Agent saved. Retry adding it to this room."))}</Text>
          <Pressable
            layout={{ minHeight: 44, justifyContent: "center", padding: 12 }}
            disabled={busy || !canAdd}
            onPress={() =>
              void controller.addAgent(
                savedAgent,
                roomId,
                authorityGeneration,
                agentSetupGeneration,
              )
            }
          >
            <Text>{m(msg("Add to room"))}</Text>
          </Pressable>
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
      ) : agentSetup === "connect" && canCreate && canLink ? (
        <ConnectAgentHost
          environmentId={environmentId}
          onLinked={(host) =>
            controller.connectedAgentHost(host, roomId, authorityGeneration, agentSetupGeneration)
          }
        />
      ) : (
        <>
          <Text>{m(msg("Choose an existing agent, or create one for this room."))}</Text>
          {profiles._tag !== "Success" ? (
            <Text>{m(msg("Agents unavailable. Refresh to retry."))}</Text>
          ) : controller.availableAgents().length === 0 ? (
            <Text>{m(msg("No other agents available."))}</Text>
          ) : (
            controller.availableAgents().map((profile) => (
              <Pressable
                layout={{ minHeight: 44, justifyContent: "center", padding: 12 }}
                key={profile.id}
                disabled={busy || !canAdd}
                onPress={() =>
                  void controller.addAgent(
                    profile,
                    roomId,
                    authorityGeneration,
                    agentSetupGeneration,
                  )
                }
              >
                <Text>{profile.name}</Text>
              </Pressable>
            ))
          )}
          {canCreate ? (
            <Pressable
              layout={{ minHeight: 44, justifyContent: "center", padding: 12 }}
              disabled={busy}
              onPress={() => controller.setupAgent("create", environmentId)}
            >
              <Text>{m(msg("Create agent"))}</Text>
            </Pressable>
          ) : (
            <Text>
              {m(
                msg(
                  "An Owner can create agents and connect machines. You can add existing agents.",
                ),
              )}
            </Text>
          )}
          {canCreate && canLink ? (
            <Pressable
              layout={{ minHeight: 44, justifyContent: "center", padding: 12 }}
              disabled={busy}
              onPress={() => controller.setupAgent("connect")}
            >
              <Text>{m(msg("Connect machine"))}</Text>
            </Pressable>
          ) : null}
        </>
      )}
      <Pressable
        layout={{ minHeight: 44, justifyContent: "center", padding: 12 }}
        disabled={busy}
        onPress={() => controller.setupAgent("closed")}
      >
        <Text>{m(msg("Close"))}</Text>
      </Pressable>
    </View>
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
  const registry = appAtomRegistry;
  const [address, setAddress] = useState("");

  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const inFlight = useRef(false);
  return (
    <View layout={{ gap: 12, padding: 12 }}>
      <Text>
        {m(
          msg(
            "Enter the machine’s LineCamp address and a pairing code from that machine. The server saves the connection for your other devices.",
          ),
        )}
      </Text>
      <TextInput
        placeholder={m(msg("Machine address"))}
        defaultValue={address}
        onBeforeTextChange={(edit) => (pending ? edit.text : edit.proposedText)}
        onTextChanged={(event) => setAddress(event.text)}
      />

      {failed ? (
        <Text>{m(msg("Could not connect. Check the address and use a fresh pairing code."))}</Text>
      ) : null}
      <Pressable
        layout={{ minHeight: 44, justifyContent: "center", padding: 12 }}
        disabled={pending || !address.trim()}
        onPress={async () => {
          if (inFlight.current) return;
          inFlight.current = true;
          setPending(true);
          setFailed(false);
          const pairingCode = await promptSecret({
            title: m(msg("Pairing code")),
            placeholder: m(msg("Pairing code")),
            confirmText: m(msg("Connect machine")),
          });
          if (!pairingCode?.trim()) {
            inFlight.current = false;
            setPending(false);
            return;
          }
          const result = await connectAgentHost(
            registry,
            peerLinkEnvironment,
            environmentId,
            address,
            pairingCode,
          );

          inFlight.current = false;
          setPending(false);
          if (result._tag === "Success") onLinked(result.value.environmentId);
          else setFailed(true);
        }}
      >
        <Text>{pending ? m(msg("Connecting…")) : m(msg("Connect machine"))}</Text>
      </Pressable>
    </View>
  );
}
