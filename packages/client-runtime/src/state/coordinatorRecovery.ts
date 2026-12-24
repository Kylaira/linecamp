import type { PreparedConnection, SupervisorConnectionState } from "../connection/model.ts";
import { type AuthSessionState, sessionGrantsScope } from "@linecamp/contracts/auth";
import type { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import { CoordinatorSetupError } from "@linecamp/contracts/coordinatorSetup";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as HttpClient from "effect/http/HttpClient";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as EnvironmentRegistry from "../connection/registry.ts";
import { CoordinatorSetupController } from "../coordinatorSetupController.ts";
import { executeConnectedEnvironmentHttpRequest } from "./environmentHttpAuth.ts";
import {
  createEnvironmentSessionAtoms,
  sessionDeniesScope,
  SessionHttpClientUnavailable,
} from "./session.ts";
import { createEnvironmentCommand, environmentConnectionAtom, runAtomCommand } from "./runtime.ts";

export const coordinatorRecoveryRequest = Effect.fn("coordinatorRecoveryRequest")(function* (
  expectedRevision?: number,
) {
  const http = yield* Effect.serviceOption(HttpClient.HttpClient);
  if (Option.isNone(http)) return yield* new SessionHttpClientUnavailable();
  const session = yield* executeConnectedEnvironmentHttpRequest({
    group: "auth",
    method: "GET",
    url: (urls) => urls.session(),
    timeoutMs: 6_000,
    request: ({ client, headers }) => client.session({ headers }),
    isUnauthorizedResponse: (response) => !response.authenticated,
  }).pipe(Effect.provideService(HttpClient.HttpClient, http.value));
  if (
    !session.authenticated ||
    session.coordinatorBootstrap?.currentSessionIsOwner !== true ||
    !sessionGrantsScope(session, "access:write") ||
    !sessionGrantsScope(session, "orchestration:operate")
  )
    return yield* new CoordinatorSetupError({ reason: "authority_required" });
  return yield* (
    expectedRevision === undefined
      ? executeConnectedEnvironmentHttpRequest({
          group: "auth",
          method: "GET",
          url: (urls) => urls.coordinatorStatus(),
          timeoutMs: 6_000,
          request: ({ client, headers }) => client.coordinatorStatus({ headers }),
        })
      : executeConnectedEnvironmentHttpRequest({
          group: "auth",
          method: "POST",
          url: (urls) => urls.coordinatorReverse(),
          timeoutMs: 6_000,
          request: ({ client, headers }) =>
            client.coordinatorReverse({ headers, payload: { expectedRevision } }),
        })
  ).pipe(Effect.provideService(HttpClient.HttpClient, http.value));
});

export function coordinatorRecoveryAvailable(
  prepared: PreparedConnection | null,
  state: SupervisorConnectionState | null,
  session: AsyncResult.AsyncResult<AuthSessionState, unknown>,
) {
  if (
    sessionDeniesScope(session, "access:write") ||
    sessionDeniesScope(session, "orchestration:operate") ||
    (session._tag === "Success" &&
      session.value.coordinatorBootstrap?.currentSessionIsOwner === false)
  )
    return null;
  return prepared?.descriptor?.capabilities.coordinatorSetup === true &&
    state?.desired &&
    state.coordinatorAccess?.enforcement === "pending" &&
    state.coordinatorAccess.status === "blocked"
    ? prepared
    : null;
}

export function bindCoordinatorRecovery(
  registry: AtomRegistry.AtomRegistry,
  controller: CoordinatorSetupController,
  available: Atom.Atom<PreparedConnection | null>,
) {
  const stop = registry.subscribe(
    available,
    (prepared) => {
      controller.clear();
      if (prepared !== null) {
        controller.checking();
        void controller.refresh();
      }
    },
    { immediate: true },
  );
  return () => {
    stop();
    controller.clear();
  };
}

export function createCoordinatorRecoveryRuntime<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry.EnvironmentRegistry | R, E>,
) {
  const sessions = createEnvironmentSessionAtoms(runtime);
  const command = createEnvironmentCommand(runtime, {
    label: "coordinator-setup:recovery",
    execute: (input: { expectedRevision?: number }) =>
      coordinatorRecoveryRequest(input.expectedRevision),
  });
  const available = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const prepared = get(sessions.preparedConnectionValueAtom(environmentId));
      const connection = get(environmentConnectionAtom(runtime, environmentId));
      return coordinatorRecoveryAvailable(
        Option.getOrNull(prepared),
        AsyncResult.isSuccess(connection) && connection.value !== null ? connection.value[0] : null,
        get(sessions.sessionStateAtom(environmentId)),
      );
    }),
  );
  const controllers = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const run = async (expectedRevision?: number) => {
        if (get.registry.get(available(environmentId)) === null)
          throw new CoordinatorSetupError({ reason: "authority_required" });
        const result = await runAtomCommand(
          get.registry,
          command,
          {
            environmentId,
            input: expectedRevision === undefined ? {} : { expectedRevision },
          },
          { reportFailure: false, reportDefect: false },
        );
        if (result._tag !== "Success") throw Cause.squash(result.cause);
        return result.value;
      };
      const controller = new CoordinatorSetupController(
        {
          status: () => run(),
          reverse: run,
          activate: async () => {
            throw new CoordinatorSetupError({ reason: "authority_required" });
          },
        },
        true,
      );
      get.addFinalizer(bindCoordinatorRecovery(get.registry, controller, available(environmentId)));
      return controller;
    }).pipe(Atom.keepAlive),
  );
  return {
    coordinatorRecoveryAvailableAtom: available,
    coordinatorRecoveryController: (
      registry: AtomRegistry.AtomRegistry,
      environmentId: EnvironmentId,
    ) => registry.get(controllers(environmentId)),
  };
}
