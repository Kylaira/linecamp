import { appAtomRegistry } from "../../state/registry";
import { useAtomValue } from "@effect/atom-react";
import {
  ownerAccess,
  workspaceRoleCopy as copy,
  currentWorkspaceRole,
  workspaceDeviceRows,
} from "@linecamp/client-runtime/state/owner-access";
import type { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import { useState } from "react";
import { msg } from "gt-i18n";
import { useMessages } from "../../i18n/messages";
import { View, Text } from "nitro-ui-renderer";
import { Pressable } from "../../ui/Pressable";
import { serverEnvironment } from "../../state/server";

export function OwnerAccessPanel({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const registry = appAtomRegistry;
  const access = ownerAccess(registry, serverEnvironment, environmentId);
  const status = useAtomValue(access.status);
  const [open, setOpen] = useState(false);
  return (
    <View layout={{ gap: 12 }}>
      <Pressable
        layout={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12 }}
        onPress={() => setOpen(!open)}
      >
        <Text>{m(copy.title)}</Text>
      </Pressable>
      {status._tag === "Success" ? (
        <Text>{m(copy[currentWorkspaceRole(status.value)])}</Text>
      ) : null}
      {open || status._tag !== "Success" || !status.value.currentSessionIsOwner ? (
        <View layout={{ gap: 12 }}>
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
            layout={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12 }}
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
  const access = ownerAccess(appAtomRegistry, serverEnvironment, environmentId);
  const permitted = useAtomValue(
    serverEnvironment.claimWorkspaceOwner.permissionAtom(environmentId),
  );
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <View layout={{ gap: 12 }}>
      <Pressable
        layout={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12 }}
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
  const access = ownerAccess(appAtomRegistry, serverEnvironment, environmentId);
  const clients = useAtomValue(access.clients);
  const permitted = useAtomValue(
    serverEnvironment.bindWorkspaceOwnerSession.permissionAtom(environmentId),
  );
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <View layout={{ gap: 12 }}>
      {clients._tag === "Success" ? (
        workspaceDeviceRows(clients.value).map((client) => (
          <View key={client.sessionId} layout={{ gap: 8, padding: 12 }}>
            <Text>
              {client.label ?? m(msg("Paired device"))}
              {client.current ? ` · ${m(msg("This device"))}` : ""}
            </Text>
            <View layout={{ gap: 12 }}>
              <Text>{m(msg("Session details"))}</Text>
              <Text>{client.sessionId}</Text>
              <Text>{client.expiresAt}</Text>
            </View>
            <Text>{m(copy[client.role])}</Text>
            {client.lastOwner ? <Text>{m(copy.lastOwner)}</Text> : null}
            <View layout={{ gap: 8 }}>
              {client.actions.map((action) => (
                <Pressable
                  key={action.role}
                  layout={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12 }}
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
                  layout={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12 }}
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
