import { msg } from "gt-i18n";
import { translatableMessage } from "../errors/translatable.ts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as RemoteEnvironmentAuthorization from "../authorization/service.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import * as ManagedRelay from "../relay/managedRelay.ts";
import { makeEnvironmentHttpApiGroupClient, RemoteEnvironmentAuthFetchError } from "../rpc/http.ts";

import { executeAuthenticatedEnvironmentHttpRequest as executeTransportRequest } from "../rpc/httpAuth.ts";
export {
  withOrchestrationProtocolHeader,
  type EnvironmentHttpAuthHeaders,
} from "../rpc/httpAuth.ts";

export const executeAuthenticatedEnvironmentHttpRequest = Effect.fnUntraced(function* <
  Group extends Parameters<typeof makeEnvironmentHttpApiGroupClient>[1],
  A,
  E,
  R,
>(input: Parameters<typeof executeTransportRequest<Group, A, E, R>>[0]) {
  const supervisor = yield* Effect.serviceOption(EnvironmentSupervisor.EnvironmentSupervisor);
  const registry = yield* Effect.serviceOption(EnvironmentRegistry.EnvironmentRegistry);
  const reportHttpOriginTransportFailure = (failedOrigin: string) => {
    const checkForSupervisor = (
      candidate: EnvironmentSupervisor.EnvironmentSupervisor["Service"],
    ) =>
      candidate.target.environmentId === input.prepared.environmentId &&
      candidate.checkHttpOrigin !== undefined
        ? SubscriptionRef.get(candidate.prepared).pipe(
            Effect.flatMap((current) =>
              Option.isSome(current) && current.value.httpBaseUrl === failedOrigin
                ? candidate.checkHttpOrigin!
                : Effect.void,
            ),
          )
        : Effect.void;
    if (
      Option.isSome(supervisor) &&
      supervisor.value.target.environmentId === input.prepared.environmentId
    ) {
      return checkForSupervisor(supervisor.value);
    }
    if (Option.isSome(registry) && typeof registry.value.run === "function") {
      return Effect.forkDetach(
        registry.value
          .run(
            input.prepared.environmentId,
            EnvironmentSupervisor.EnvironmentSupervisor.pipe(Effect.flatMap(checkForSupervisor)),
          )
          .pipe(Effect.timeoutOption(HTTP_ORIGIN_REPORT_TIMEOUT_MS), Effect.ignore),
        { startImmediately: true },
      ).pipe(Effect.asVoid);
    }
    return Effect.void;
  };

  return yield* executeTransportRequest({ ...input, reportHttpOriginTransportFailure });
});

const HTTP_ORIGIN_REPORT_TIMEOUT_MS = 5_000;

/** Sends the request with this client's own credentials on the supervised environment. */
export const executeConnectedEnvironmentHttpRequest = Effect.fn(
  "clientRuntime.state.executeConnectedEnvironmentHttpRequest",
)(function* <Group extends Parameters<typeof makeEnvironmentHttpApiGroupClient>[1], A, E, R>(
  input: Omit<
    Parameters<typeof executeTransportRequest<Group, A, E, R>>[0],
    "prepared" | "signer" | "remoteAuthorization"
  >,
) {
  const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
  const prepared = yield* SubscriptionRef.get(supervisor.prepared);
  if (Option.isNone(prepared)) {
    return yield* new RemoteEnvironmentAuthFetchError({
      ...translatableMessage(msg("The environment is not connected.")),
      cause: supervisor.target._tag,
    });
  }
  return yield* executeAuthenticatedEnvironmentHttpRequest({
    ...input,
    prepared: prepared.value,
    signer: yield* Effect.serviceOption(ManagedRelay.ManagedRelayDpopSigner),
    remoteAuthorization: yield* Effect.serviceOption(
      RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization,
    ),
  });
});
