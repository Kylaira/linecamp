import { forkParked } from "../serverActivation.ts";
import * as CoordinatorPolicy from "../auth/CoordinatorPolicy.ts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

import * as CloudManagedEndpointRuntime from "../cloud/ManagedEndpointRuntime.ts";
import { readHoldWebhooksWhileOffline, readRelayConnection } from "../cloud/config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { makeRelayEnvironmentClient } from "./relayEnvironmentClient.ts";

export const wakeHeldHooks = Effect.fn("HeldHooksWaker.wake")(
  function* () {
    if (!(yield* readHoldWebhooksWhileOffline)) return false;
    const connection = yield* readRelayConnection;
    if (connection === null) return false;
    const environmentId = yield* (yield* ServerEnvironment.ServerEnvironment).getEnvironmentId;
    const client = yield* makeRelayEnvironmentClient(connection);
    yield* (yield* CoordinatorPolicy.CoordinatorPolicy).requireAutomaticRootsAllowed;
    const { pending } = yield* client.server.wakeHeldHooks({ params: { environmentId } });
    yield* Effect.annotateCurrentSpan({ "relay.inbox.pending": pending });
    return pending;
  },
  Effect.catchTags({ AutomaticRootDisabled: () => Effect.succeed(false) }),
);

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const runtime = yield* CloudManagedEndpointRuntime.CloudManagedEndpointRuntime;
    const wake = wakeHeldHooks().pipe(
      Effect.timeout("10 seconds"),
      Effect.retry({ schedule: Schedule.exponential("2 seconds"), times: 3 }),
      Effect.tap((pending) =>
        pending
          ? Effect.logInfo("LineCamp Connect is delivering held webhook requests")
          : Effect.void,
      ),
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not ask LineCamp Connect to deliver held webhook requests", {
          cause,
        }),
      ),
    );
    yield* runtime.tunnelConnected.pipe(
      // Coalesce cloudflared's several connections per reconnect into one wake.
      Stream.debounce("3 seconds"),
      Stream.runForEach(() => wake),
      forkParked,
    );
  }),
);
