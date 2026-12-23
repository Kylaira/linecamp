import {
  WS_METHODS,
  type AuthSessionId,
  type AuthEnvironmentScope,
  type CoordinatorSetupChange,
} from "@linecamp/contracts";
import * as Effect from "effect/Effect";
import * as CoordinatorSetup from "./CoordinatorSetup.ts";
export const coordinatorSetupRpcHandlers = Effect.fn("coordinatorSetupRpc.handlers")(
  function* (caller: {
    readonly sessionId: AuthSessionId;
    readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
  }) {
    const setup = yield* CoordinatorSetup.CoordinatorSetup;
    return {
      [WS_METHODS.coordinatorSetupStatus]: () => setup.status(caller),
      [WS_METHODS.coordinatorSetupActivate]: (input: CoordinatorSetupChange) =>
        setup.activate(caller, input.expectedRevision),
      [WS_METHODS.coordinatorSetupReverse]: (input: CoordinatorSetupChange) =>
        setup.reverse(caller, input.expectedRevision),
    };
  },
);
