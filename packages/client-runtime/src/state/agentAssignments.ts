import type { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import { WS_METHODS } from "@linecamp/contracts/rpc";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { AssignmentController } from "../assignmentController.ts";
import type { RoomController } from "../roomController.ts";
import type * as EnvironmentRegistry from "../connection/registry.ts";
import { createEnvironmentRpcCommand, runAtomCommand } from "./runtime.ts";
export function createAssignmentRuntime<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry.EnvironmentRegistry | R, E>,
) {
  const list = createEnvironmentRpcCommand(runtime, {
    tag: WS_METHODS.agentAssignmentsList,
    label: "assignments:list",
  });
  const accept = createEnvironmentRpcCommand(runtime, {
    tag: WS_METHODS.agentAssignmentsAccept,
    label: "assignments:accept",
  });
  const controllers = new WeakMap<AtomRegistry.AtomRegistry, Map<string, AssignmentController>>();
  return {
    assignmentController(
      registry: AtomRegistry.AtomRegistry,
      environmentId: EnvironmentId,
      newId: () => string,
      owner: RoomController,
      roomId?: string,
    ) {
      let entries = controllers.get(registry);
      if (!entries) {
        entries = new Map();
        controllers.set(registry, entries);
      }
      const key = JSON.stringify([environmentId, roomId]);
      const prior = entries.get(key);
      if (prior) return prior;
      const controller = new AssignmentController(
        {
          list: async (roomId, after) => {
            const result = await runAtomCommand(registry, list, {
              environmentId,
              input: { after, ...(roomId === undefined ? {} : { roomId }) },
            });
            if (result._tag !== "Success") throw new Error("Assignment history unavailable");
            return result.value;
          },
          accept: async (input) => {
            const result = await runAtomCommand(registry, accept, { environmentId, input });
            if (result._tag !== "Success") throw new Error("Assignment acceptance uncertain");
            return result.value;
          },
        },
        newId,
        owner,
        roomId,
      );
      registry.get(
        Atom.make((get) => {
          get.addFinalizer(() => controller.dispose());
          return undefined;
        }).pipe(Atom.keepAlive),
      );
      entries.set(key, controller);
      return controller;
    },
  };
}
