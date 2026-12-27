import type { AlertStatus } from "@linecamp/contracts/alerts";

export interface AlertBrowser {
  /** `window.isSecureContext`: https, or the same machine as the server. */
  readonly secureContext: boolean;
  readonly serviceWorker: boolean;
  readonly pushManager: boolean;
  readonly notification: boolean;
  readonly ios: boolean;
  /** Opened from the Home Screen or as an installed app, not in a browser tab. */
  readonly standalone: boolean;
}

export type AlertSupport =
  | "ready"
  /** The page came over plain http from another machine, where browsers allow no push. */
  | "insecure"
  /** An iPhone or iPad gives push only to a page added to the Home Screen. */
  | "needs-home-screen"
  | "unsupported";

export function alertSupport(browser: AlertBrowser): AlertSupport {
  // Over plain http a browser hides its push parts, so this has to be asked first.
  if (!browser.secureContext) return "insecure";
  if (browser.ios && !browser.standalone) return "needs-home-screen";
  return browser.serviceWorker && browser.pushManager && browser.notification
    ? "ready"
    : "unsupported";
}

/** What to do so the browser and the server agree again, when the page loads. */
export type AlertSyncStep =
  /** Both agree: alerts are on, or off. */
  | "keep"
  /** The server no longer sends here, so the browser's subscription is dropped. */
  | "drop-local"
  /** The browser can no longer show alerts, so the server is told to stop. */
  | "drop-server"
  /** The browser changed its subscription, or the server its key: subscribe again. */
  | "resubscribe";

export function alertSyncStep(input: {
  readonly status: AlertStatus;
  readonly permission: "default" | "denied" | "granted";
  /** The browser's own subscription, with the server key it was made for. */
  readonly local: { readonly endpoint: string; readonly publicKey: string | null } | null;
}): AlertSyncStep {
  const { status, permission, local } = input;
  if (status.endpoint === null) return local === null ? "keep" : "drop-local";
  if (permission !== "granted") return "drop-server";
  return local !== null &&
    local.endpoint === status.endpoint &&
    local.publicKey === status.publicKey
    ? "keep"
    : "resubscribe";
}
