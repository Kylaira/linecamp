import type { AuthClientMetadata } from "@linecamp/contracts/auth";
import type { AuthSessionId, EnvironmentId } from "@linecamp/contracts/baseSchemas";
import type {
  WorkspaceOwnerClient,
  WorkspaceOwnerStatus,
  WorkspaceRole,
} from "@linecamp/contracts/workspaceOwner";
import { mSource, msg, type M, type Msg } from "gt-i18n";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type { createServerEnvironmentAtoms } from "./server.ts";
import { runAtomCommand } from "./runtime.ts";

export function ownerAccess<R, E>(
  registry: AtomRegistry.AtomRegistry,
  server: ReturnType<typeof createServerEnvironmentAtoms<R, E>>,
  environmentId: EnvironmentId,
) {
  const status = server.workspaceOwnerStatus({ environmentId, input: {} });
  const clients = server.workspaceOwnerClients({ environmentId, input: {} });
  const refresh = () => {
    registry.refresh(status);
    registry.refresh(clients);
  };
  return {
    status,
    clients,
    refresh,
    claim: async () => {
      const result = await runAtomCommand(registry, server.claimWorkspaceOwner, {
        environmentId,
        input: {},
      });
      refresh();
      return result;
    },
    setRole: async (sessionId: AuthSessionId, role: WorkspaceRole) => {
      const result = await runAtomCommand(registry, server.bindWorkspaceOwnerSession, {
        environmentId,
        input: { sessionId, role },
      });
      refresh();
      return result;
    },
    bind: async (sessionId: AuthSessionId, bound: boolean) => {
      const result = await runAtomCommand(
        registry,
        bound ? server.unbindWorkspaceOwnerSession : server.bindWorkspaceOwnerSession,
        { environmentId, input: { sessionId } },
      );
      refresh();
      return result;
    },
  };
}

export const workspaceRoleCopy = {
  owner: msg("Owner"),
  controller: msg("Controller"),
  viewer: msg("Viewer"),
  none: msg("No workspace access"),
  title: msg("Device access"),
  description: msg(
    "Owners manage access and settings. Controllers run tasks and use code tools. Viewers can only read.",
  ),
  restricted: msg("Only an owner can change device access and workspace settings."),
  lastOwner: msg("Keep at least one owner device."),
  revoke: msg("Revoke access"),
};
const DEVICE_TYPE_LABELS: Record<
  Exclude<AuthClientMetadata["deviceType"], "unknown">,
  string | Msg
> = {
  desktop: msg({ context: "kind of device a signed-in client runs on" })`Desktop`,
  mobile: msg({ context: "kind of device a signed-in client runs on" })`Mobile`,
  tablet: msg({ context: "kind of device a signed-in client runs on" })`Tablet`,
  bot: msg({ context: "kind of device a signed-in client runs on" })`Bot`,
};

/** The kind of device, its system, and whether it is a browser or the LineCamp app. */
export function clientDeviceDetails(
  client: {
    readonly deviceType: AuthClientMetadata["deviceType"];
    readonly os?: string | undefined;
    readonly browser?: string | undefined;
  },
  resolve: M = mSource,
): readonly string[] {
  const { deviceType, os, browser } = client;
  // The desktop app reports itself as Electron, and the phone app reports no browser.
  const isApp =
    browser === "Electron" || (!browser && (deviceType === "mobile" || deviceType === "tablet"));
  return [
    deviceType === "unknown" ? undefined : resolve(DEVICE_TYPE_LABELS[deviceType]),
    os,
    isApp ? resolve(msg`${{ appName: "LineCamp" }} app`) : browser,
  ].filter((value) => value !== undefined);
}

export function clientConnectionLabel(
  client: { readonly connected: boolean; readonly lastConnectedAt: string | null },
  formatTime: (isoDate: string) => string,
  resolve: M = mSource,
): string {
  if (client.connected) return resolve(msg("Connected"));
  return client.lastConnectedAt === null
    ? resolve(msg("Not connected yet."))
    : resolve(msg`Last connected at ${{ time: formatTime(client.lastConnectedAt) }}`);
}

const roleActions = [
  { role: "owner", label: msg("Make Owner") },
  { role: "controller", label: msg("Make Controller") },
  { role: "viewer", label: msg("Make Viewer") },
] as const;

/** What an owner can pick for a device they are about to pair, safest useful choice first. */
export const pairingRoleOptions = [
  {
    role: "controller",
    label: workspaceRoleCopy.controller,
    description: msg("Runs tasks and commands. Can't change access or settings."),
  },
  {
    role: "viewer",
    label: workspaceRoleCopy.viewer,
    description: msg("Can only read."),
  },
  {
    role: "owner",
    label: workspaceRoleCopy.owner,
    description: msg("Can do everything, including adding and removing devices."),
  },
] as const satisfies readonly {
  readonly role: WorkspaceRole;
  readonly label: Msg | string;
  readonly description: Msg | string;
}[];

export function currentWorkspaceRole(status: WorkspaceOwnerStatus) {
  return status.currentRole ?? (status.currentSessionIsOwner ? "owner" : "none");
}

/** This device, then connected ones, then the latest used, so abandoned pairings sink. */
function compareDevices(left: WorkspaceOwnerClient, right: WorkspaceOwnerClient): number {
  const lastConnected = (client: WorkspaceOwnerClient) => client.device?.lastConnectedAt ?? "";
  return (
    Number(right.current) - Number(left.current) ||
    Number(right.device?.connected ?? false) - Number(left.device?.connected ?? false) ||
    lastConnected(right).localeCompare(lastConnected(left))
  );
}

export function workspaceDeviceRows(clients: readonly WorkspaceOwnerClient[]) {
  const roleOf = (client: WorkspaceOwnerClient): WorkspaceRole | "none" =>
    client.bound ? (client.role ?? "owner") : "none";
  const ownerCount = clients.filter((client) => roleOf(client) === "owner").length;
  // Hermes has no Array.prototype.toSorted.
  return [...clients].sort(compareDevices).map((client) => {
    const role = roleOf(client);
    const lastOwner = role === "owner" && ownerCount <= 1;
    return {
      ...client,
      role,
      lastOwner,
      actions: roleActions.map((action) => ({
        ...action,
        disabled: role === action.role || (lastOwner && action.role !== "owner"),
      })),
    };
  });
}
