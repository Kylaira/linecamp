import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  clientConnectionLabel,
  clientDeviceDetails,
  currentWorkspaceRole,
  ownerAccess,
  workspaceDeviceRows,
  workspaceRoleCopy as copy,
} from "@linecamp/client-runtime/state/owner-access";
import type { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import { msg, useMessages } from "gt-react-native";
import { useContext, useState } from "react";
import { View } from "react-native";

import { Button } from "../../components/ui/Button";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRow } from "../../components/ui/ListRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListSection } from "../../components/ui/ListSection";
import { Menu } from "../../components/ui/Menu";
import { useMessageTimeFormatter } from "../threads/useMessageTimeFormatter";
import { serverEnvironment } from "../../state/server";

export function OwnerAccessPanel({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const registry = useContext(RegistryContext);
  const access = ownerAccess(registry, serverEnvironment, environmentId);
  const status = useAtomValue(access.status);
  const [open, setOpen] = useState(false);
  if (status._tag !== "Success")
    return (
      <ListSection title={m(copy.title)}>
        {status._tag === "Failure" ? (
          <ListActionRow
            icon="arrow.clockwise"
            label={m(msg("Refresh"))}
            description={m(msg("Owner status unavailable. Refresh to retry."))}
            onPress={access.refresh}
          />
        ) : (
          <ListRowLayout label={m(msg("Loading…"))} />
        )}
      </ListSection>
    );
  const { currentSessionIsOwner, claimed } = status.value;
  return (
    <>
      <ListSection
        title={m(copy.title)}
        footer={currentSessionIsOwner || !claimed ? m(copy.description) : m(copy.restricted)}
      >
        <ListRowLayout
          label={m(msg("This device"))}
          detail={m(copy[currentWorkspaceRole(status.value)])}
        />
        {currentSessionIsOwner ? (
          <ListActionRow
            icon="person.2"
            label={m(msg("Paired devices"))}
            onPress={() => setOpen(!open)}
          />
        ) : null}
      </ListSection>
      {currentSessionIsOwner ? (
        open ? (
          <OwnerClients environmentId={environmentId} />
        ) : null
      ) : claimed ? null : (
        <OwnerClaim environmentId={environmentId} />
      )}
    </>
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
      <Button
        tone="primary"
        fullWidth
        label={m(msg("Set up workspace owner"))}
        loading={pending}
        disabled={!permitted}
        onPress={async () => {
          setPending(true);
          setFailed((await access.claim())._tag !== "Success");
          setPending(false);
        }}
      />
      {failed ? (
        <ErrorBanner
          message={m(
            msg(
              "Owner setup failed. Pair this client again with a fresh local pairing code, then retry.",
            ),
          )}
        />
      ) : null}
    </View>
  );
}

const REVOKE = "revoke";

function OwnerClients({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const formatTime = useMessageTimeFormatter();
  const access = ownerAccess(useContext(RegistryContext), serverEnvironment, environmentId);
  const clients = useAtomValue(access.clients);
  const permitted = useAtomValue(
    serverEnvironment.bindWorkspaceOwnerSession.permissionAtom(environmentId),
  );
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const change = async (request: Promise<{ readonly _tag: string }>) => {
    setPending(true);
    setFailed((await request)._tag !== "Success");
    setPending(false);
  };
  if (clients._tag !== "Success")
    return (
      <ListSection title={m(msg("Paired devices"))}>
        <ListActionRow
          icon="arrow.clockwise"
          label={m(msg("Refresh"))}
          description={m(msg("Paired devices unavailable. Refresh to retry."))}
          onPress={access.refresh}
        />
      </ListSection>
    );
  return (
    <>
      <ListSection title={m(msg("Paired devices"))}>
        {workspaceDeviceRows(clients.value).map((client) => {
          const name = client.label ?? m(msg("Paired device"));
          return (
            <Menu
              key={client.sessionId}
              title={name}
              actions={[
                ...client.actions.map((action) => ({
                  id: action.role,
                  title: m(action.label),
                  attributes: { disabled: !permitted || action.disabled },
                })),
                ...(client.bound
                  ? [
                      {
                        id: REVOKE,
                        title: m(copy.revoke),
                        attributes: {
                          destructive: true,
                          disabled: !permitted || client.lastOwner,
                        },
                      },
                    ]
                  : []),
              ]}
              onPressAction={({ nativeEvent }) => {
                if (nativeEvent.event === REVOKE)
                  return void change(access.bind(client.sessionId, true));
                const action = client.actions.find((item) => item.role === nativeEvent.event);
                if (action) void change(access.setRole(client.sessionId, action.role));
              }}
            >
              <ListRow
                label={client.current ? `${name} · ${m(msg("This device"))}` : name}
                description={[
                  ...(client.device
                    ? [
                        clientDeviceDetails(client.device, m).join(" · "),
                        clientConnectionLabel(client.device, formatTime, m),
                      ]
                    : [`${client.sessionId.slice(0, 8)} · ${formatTime(client.expiresAt)}`]),
                  ...(client.lastOwner ? [m(copy.lastOwner)] : []),
                ].join("\n")}
                detail={m(copy[client.role])}
                disabled={pending}
                onPress={() => {}}
              />
            </Menu>
          );
        })}
      </ListSection>
      {failed ? (
        <ErrorBanner
          message={m(msg("Access was not changed. Refresh the device list and retry."))}
        />
      ) : null}
    </>
  );
}
