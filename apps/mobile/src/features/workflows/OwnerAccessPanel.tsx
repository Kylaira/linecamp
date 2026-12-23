import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  ownerAccess,
  workspaceRoleCopy as copy,
  currentWorkspaceRole,
  workspaceDeviceRows,
} from "@linecamp/client-runtime/state/owner-access";
import type { EnvironmentId } from "@linecamp/contracts";
import { useContext, useState } from "react";
import { msg, useMessages } from "gt-react-native";
import { View, Pressable } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { serverEnvironment } from "../../state/server";

export function OwnerAccessPanel({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const registry = useContext(RegistryContext);
  const access = ownerAccess(registry, serverEnvironment, environmentId);
  const status = useAtomValue(access.status);
  const [open, setOpen] = useState(false);
  return (
    <View className="gap-3">
      <Pressable
        className="min-h-11 justify-center rounded border border-border-subtle px-3"
        onPress={() => setOpen(!open)}
      >
        <Text>{m(copy.title)}</Text>
      </Pressable>
      {status._tag === "Success" ? (
        <Text>{m(copy[currentWorkspaceRole(status.value)])}</Text>
      ) : null}
      {open || status._tag !== "Success" || !status.value.currentSessionIsOwner ? (
        <View className="gap-3">
          <Text>{m(copy.description)}</Text>
          {status._tag === "Success" ? (
            status.value.currentSessionIsOwner ? (
              <OwnerClients environmentId={environmentId} />
            ) : status.value.claimed ? (
              <Text>{m(copy.restricted)}</Text>
            ) : (
              <OwnerClaim environmentId={environmentId} />
            )
          ) : (
            <Text>
              {status._tag === "Failure"
                ? m(msg("Owner status unavailable. Refresh to retry."))
                : m(msg("Loading…"))}
            </Text>
          )}
          <Pressable
            className="min-h-11 justify-center rounded border border-border-subtle px-3"
            onPress={access.refresh}
          >
            <Text>{m(msg("Refresh"))}</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}
function OwnerClaim({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const access = ownerAccess(useContext(RegistryContext), serverEnvironment, environmentId);
  const permitted = useAtomValue(
    serverEnvironment.claimWorkspaceOwner.permissionAtom(environmentId),
  );
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <View className="gap-3">
      <Pressable
        className="min-h-11 justify-center rounded border border-border-subtle px-3"
        disabled={pending || !permitted}
        onPress={async () => {
          setPending(true);
          setFailed((await access.claim())._tag !== "Success");
          setPending(false);
        }}
      >
        <Text>{m(msg("Set up workspace owner"))}</Text>
      </Pressable>
      {failed ? (
        <Text>
          {m(
            msg(
              "Owner setup failed. Pair this client again with a fresh local pairing code, then retry.",
            ),
          )}
        </Text>
      ) : null}
    </View>
  );
}
function OwnerClients({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const access = ownerAccess(useContext(RegistryContext), serverEnvironment, environmentId);
  const clients = useAtomValue(access.clients);
  const permitted = useAtomValue(
    serverEnvironment.bindWorkspaceOwnerSession.permissionAtom(environmentId),
  );
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <View className="gap-3">
      {clients._tag === "Success" ? (
        workspaceDeviceRows(clients.value).map((client) => (
          <View key={client.sessionId} className="gap-2 rounded-lg border border-border-subtle p-3">
            <Text>
              {client.label ?? m(msg("Paired device"))}
              {client.current ? ` · ${m(msg("This device"))}` : ""}
            </Text>
            <View className="gap-3">
              <Text>{m(msg("Session details"))}</Text>
              <Text>{client.sessionId}</Text>
              <Text>{client.expiresAt}</Text>
            </View>
            <Text>{m(copy[client.role])}</Text>
            {client.lastOwner ? <Text>{m(copy.lastOwner)}</Text> : null}
            <View className="flex-row flex-wrap gap-2">
              {client.actions.map((action) => (
                <Pressable
                  key={action.role}
                  className="min-h-11 justify-center rounded border border-border-subtle px-3 disabled:opacity-50"
                  disabled={pending || !permitted || action.disabled}
                  onPress={async () => {
                    setPending(true);
                    setFailed(
                      (await access.setRole(client.sessionId, action.role))._tag !== "Success",
                    );
                    setPending(false);
                  }}
                >
                  <Text>{m(action.label)}</Text>
                </Pressable>
              ))}
              {client.bound ? (
                <Pressable
                  className="min-h-11 justify-center rounded border border-border-subtle px-3 disabled:opacity-50"
                  disabled={pending || !permitted || client.lastOwner}
                  onPress={async () => {
                    setPending(true);
                    setFailed((await access.bind(client.sessionId, true))._tag !== "Success");
                    setPending(false);
                  }}
                >
                  <Text>{m(copy.revoke)}</Text>
                </Pressable>
              ) : null}
            </View>
          </View>
        ))
      ) : (
        <Text>{m(msg("Paired devices unavailable. Refresh to retry."))}</Text>
      )}
      {failed ? (
        <Text>{m(msg("Access was not changed. Refresh the device list and retry."))}</Text>
      ) : null}
    </View>
  );
}
