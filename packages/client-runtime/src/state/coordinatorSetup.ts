import { createCoordinatorRecoveryRuntime } from "./coordinatorRecovery.ts";
import * as Cause from "effect/Cause";
import type { AuthSessionState } from "@linecamp/contracts/auth";
import type { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import { clientRpcRequiredScopes } from "@linecamp/contracts/clientRpcPermissions";
import { WS_METHODS } from "@linecamp/contracts/rpc";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as EnvironmentRegistry from "../connection/registry.ts";
import { CoordinatorSetupController } from "../coordinatorSetupController.ts";
import {
  ownerBoundControllerAtoms,
  workspaceOwnerConnectionAtom,
  type RoomConnectionGate,
} from "./roomControllerBinding.ts";
import { createEnvironmentSessionAtoms, sessionDeniesScope } from "./session.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
  runAtomCommand,
  type AtomCommand,
} from "./runtime.ts";

export function coordinatorSetupConnectionAtom<E>(
  connection: Atom.Atom<RoomConnectionGate>,
  session: Atom.Atom<AsyncResult.AsyncResult<AuthSessionState, E>>,
) {
  return Atom.make((get): RoomConnectionGate => {
    const gate = get(connection);
    const result = get(session);
    if (
      gate === "ended" ||
      clientRpcRequiredScopes(WS_METHODS.coordinatorSetupStatus, undefined).some((scope) =>
        sessionDeniesScope(result, scope),
      )
    )
      return "ended";
    return result._tag === "Success" && !result.waiting ? gate : "checking";
  });
}
export function createCoordinatorSetupRuntime<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry.EnvironmentRegistry | R, E>,
) {
  const sessions = createEnvironmentSessionAtoms(runtime);
  const access = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "coordinator-setup:access",
    idleTtlMs: 0,
    tag: WS_METHODS.workspaceOwnerSubscribeAccess,
  });
  const status = createEnvironmentRpcCommand(runtime, {
    label: "coordinator-setup:status",
    tag: WS_METHODS.coordinatorSetupStatus,
  });
  const activate = createEnvironmentRpcCommand(runtime, {
    label: "coordinator-setup:activate",
    tag: WS_METHODS.coordinatorSetupActivate,
  });
  const reverse = createEnvironmentRpcCommand(runtime, {
    label: "coordinator-setup:reverse",
    tag: WS_METHODS.coordinatorSetupReverse,
  });
  const controllers = ownerBoundControllerAtoms(
    (environmentId: EnvironmentId, registry) => {
      const run = async <W, A, F>(command: AtomCommand<W, A, F>, input: W) => {
        const result = await runAtomCommand(registry, command, input, {
          reportFailure: false,
          reportDefect: false,
        });
        if (result._tag !== "Success") throw Cause.squash(result.cause);
        return result.value;
      };
      return new CoordinatorSetupController({
        status: () => run(status, { environmentId, input: {} }),
        activate: (expectedRevision) =>
          run(activate, { environmentId, input: { expectedRevision } }),
        reverse: (expectedRevision) => run(reverse, { environmentId, input: { expectedRevision } }),
      });
    },
    (environmentId) => access({ environmentId, input: {} }),
    (environmentId) =>
      coordinatorSetupConnectionAtom(
        workspaceOwnerConnectionAtom(runtime, environmentId),
        sessions.sessionStateAtom(environmentId),
      ),
  );
  return {
    ...createCoordinatorRecoveryRuntime(runtime),
    coordinatorSetupActivate: activate,
    coordinatorSetupReverse: reverse,
    coordinatorSetupController: (
      registry: AtomRegistry.AtomRegistry,
      environmentId: EnvironmentId,
    ) => registry.get(controllers(environmentId)),
    refreshCoordinatorSetupAccess: (
      registry: AtomRegistry.AtomRegistry,
      environmentId: EnvironmentId,
    ) => registry.refresh(access({ environmentId, input: {} })),
  };
}
