import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { RELAY_URL_SECRET, RELAY_ENVIRONMENT_CREDENTIAL_SECRET } from "../cloud/config.ts";

// The relay API only offers a mutating wake, not read-only inspection. Even hold=false
// cannot prove that earlier held deliveries are gone. Never wake them to count them.
export const heldHooksActivationBlocker = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const linked = yield* Effect.all([
    secrets.get(RELAY_URL_SECRET),
    secrets.get(RELAY_ENVIRONMENT_CREDENTIAL_SECRET),
  ]);
  return linked.some(Option.isSome) ? ["relay_held_work_unverified"] : [];
}).pipe(Effect.orElseSucceed(() => ["relay_link_inspection_failed"]));
