import type { ConnectionCatalogEntry } from "@linecamp/client-runtime/connection";
import { createRelaySessionRestore } from "@linecamp/client-runtime/relay";

import { lcPlatform } from "../platform/native.ts";
import { markPerf } from "../platform/startupTrace.ts";
import { appAtomRegistry } from "./registry.ts";

const RELAY_ACCOUNT_KEY = "linecamp.cloud.relay-account";

const session = createRelaySessionRestore(appAtomRegistry, {
  get: () => lcPlatform().getSecureItem(RELAY_ACCOUNT_KEY),
  set: (accountId) => lcPlatform().setSecureItem(RELAY_ACCOUNT_KEY, accountId),
  remove: () => lcPlatform().removeSecureItem(RELAY_ACCOUNT_KEY),
});

export function restoreRelaySession(entries: Iterable<ConnectionCatalogEntry>): void {
  if (session.restore(entries)) markPerf("relay-session-active");
}

export const rememberRelayAccount = session.remember;
export const forgetRelayAccount = session.forget;
