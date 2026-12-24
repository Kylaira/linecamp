import type { AuthSessionId, EnvironmentId } from "@linecamp/contracts/baseSchemas";
import type {
  WorkspaceOwnerClient,
  WorkspaceOwnerStatus,
  WorkspaceRole,
} from "@linecamp/contracts/workspaceOwner";
import { msg } from "gt-i18n";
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
const roleActions = [
  { role: "owner", label: msg("Make Owner") },
  { role: "controller", label: msg("Make Controller") },
  { role: "viewer", label: msg("Make Viewer") },
] as const;

export function currentWorkspaceRole(status: WorkspaceOwnerStatus) {
  return status.currentRole ?? (status.currentSessionIsOwner ? "owner" : "none");
}

export function workspaceDeviceRows(clients: readonly WorkspaceOwnerClient[]) {
  const roleOf = (client: WorkspaceOwnerClient): WorkspaceRole | "none" =>
    client.bound ? (client.role ?? "owner") : "none";
  const ownerCount = clients.filter((client) => roleOf(client) === "owner").length;
  return clients.map((client) => {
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
