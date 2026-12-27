import * as Cause from "effect/Cause";
import type { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import type { WorkspaceOwnerAccess } from "@linecamp/contracts/workspaceOwner";
import type { SupervisorConnectionState } from "../connection/model.ts";
import type * as EnvironmentRegistry from "../connection/registry.ts";
import { environmentConnectionAtom } from "./runtime.ts";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type { RoomController } from "../roomController.ts";
export type RoomConnectionGate = "allowed" | "checking" | "refused" | "ended";
/** Gate transport independently of cached access: old success must never undo a disconnect. */
export function bindRoomController<E>(
  registry: AtomRegistry.AtomRegistry,
  controller: Pick<RoomController, "clear" | "checking" | "authorize">,
  access: Atom.Atom<AsyncResult.AsyncResult<WorkspaceOwnerAccess, E>>,
  connection: Atom.Atom<RoomConnectionGate>,
) {
  let gate: RoomConnectionGate = "checking";
  let stopAccess: (() => void) | undefined;
  const listen = () => {
    const cached = registry.get(access);
    const cachedAuthority = cached._tag === "Success" ? cached.value : null;
    return registry.subscribe(access, (result) => {
      if (gate !== "allowed") return;
      // Live stream values stay waiting; a reconnect must wait for a newly decoded owner frame.
      if (result._tag === "Success") {
        if (result.waiting && result.value !== null && result.value === cachedAuthority)
          controller.checking();
        else controller.authorize(result.value);
      } else if (result._tag === "Failure") {
        const failure = Cause.squash(result.cause);
        const denied =
          typeof failure === "object" &&
          failure !== null &&
          "_tag" in failure &&
          (failure._tag === "EnvironmentAuthorizationError" ||
            (failure._tag === "WorkspaceOwnerError" &&
              "reason" in failure &&
              failure.reason !== "storage_failed"));
        if (denied) controller.clear();
        else controller.checking();
      } else controller.checking();
    });
  };
  const stopConnection = registry.subscribe(
    connection,
    (next) => {
      if (next === gate) return;
      gate = next;
      stopAccess?.();
      stopAccess = undefined;
      if (next === "ended") controller.clear();
      else controller.checking(next === "refused");
      if (next === "allowed") {
        stopAccess = listen();
        registry.refresh(access);
      }
    },
    { immediate: true },
  );
  return () => {
    stopConnection();
    stopAccess?.();
    controller.clear();
  };
}

export function ownerBoundControllerAtoms<
  K,
  C extends Pick<RoomController, "clear" | "checking" | "authorize">,
  E,
>(
  make: (key: K, registry: AtomRegistry.AtomRegistry) => C,
  access: (key: K) => Atom.Atom<AsyncResult.AsyncResult<WorkspaceOwnerAccess, E>>,
  connection: (key: K) => Atom.Atom<RoomConnectionGate>,
) {
  return Atom.family((key: K) =>
    Atom.make((get) => {
      const controller = make(key, get.registry);
      get.addFinalizer(bindRoomController(get.registry, controller, access(key), connection(key)));
      return controller;
    }).pipe(Atom.keepAlive),
  );
}

/** What a connection says about the rooms behind it. */
export function roomConnectionGate(state: SupervisorConnectionState): RoomConnectionGate {
  if (
    !state.desired ||
    state.coordinatorAccess?.status === "blocked" ||
    ["session_revoked", "session_expired", "missing_credential", "not_linked"].includes(
      state.lastFailure?.failureCause ?? "",
    )
  )
    return "ended";
  if (
    state.phase === "blocked" &&
    (state.lastFailure?.reason === "authentication" || state.lastFailure?.reason === "permission")
  )
    return "refused";
  return state.phase === "connected" &&
    (!state.coordinatorAccess || state.coordinatorAccess.status === "allowed")
    ? "allowed"
    : "checking";
}

export function workspaceOwnerConnectionAtom<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry.EnvironmentRegistry | R, E>,
  environmentId: EnvironmentId,
) {
  return Atom.make((read): RoomConnectionGate => {
    const result = read(environmentConnectionAtom(runtime, environmentId));
    if (result._tag !== "Success") return "checking";
    if (result.value === null) return "ended";
    return roomConnectionGate(result.value[0]);
  });
}
