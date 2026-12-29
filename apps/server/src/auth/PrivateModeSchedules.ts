import * as Effect from "effect/Effect";

import type * as ServerSettings from "../serverSettings.ts";
import * as CoordinatorPolicy from "./CoordinatorPolicy.ts";

/** Whether work on a timer may start. Webhooks and wakeups keep `requireAutomaticRootsAllowed`. */
export const make = (
  policy: CoordinatorPolicy.CoordinatorPolicy["Service"],
  settings: ServerSettings.ServerSettingsService["Service"] | undefined,
) => {
  const allowedInPrivateMode =
    settings === undefined
      ? Effect.succeed(false)
      : settings.getSettings.pipe(
          Effect.map((current) => current.privateModeSchedulesEnabled),
          Effect.orElseSucceed(() => false),
        );
  /** Private mode is on and its owner has not let schedules run. */
  const held = Effect.gen(function* () {
    if (!(yield* policy.status).enabled) return false;
    return !(yield* allowedInPrivateMode);
  });
  const require = Effect.gen(function* () {
    yield* policy.requireNewWorkAllowed;
    if (yield* held) return yield* new CoordinatorPolicy.AutomaticRootDisabled({});
  });
  return { held, require };
};
