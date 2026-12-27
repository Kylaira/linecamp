import {
  alertSupport,
  alertSyncStep,
  type AlertSupport,
} from "@linecamp/client-runtime/alertSupport";
import {
  type AtomCommand,
  type AtomCommandResult,
  runAtomCommand,
  settlePromise,
} from "@linecamp/client-runtime/state/runtime";
import type { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import type { AnyRouter } from "@tanstack/react-router";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import { getMessages, onLocaleChange } from "gt-react";

import { isElectron } from "../env";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { alertsStatus, alertsSubscribe, alertsTest, alertsUnsubscribe } from "../state/alerts";
import { readEnvironment, readPrimaryEnvironmentId } from "../state/environments";
import { environmentPresentations } from "../state/presentation";
import { alertText } from "./alertText";

const WORKER_URL = "/sw.js";
// The names sw.js reads the saved sentences under.
const TEXT_CACHE = "linecamp-alerts";
const TEXT_URL = "/alert-text.json";

export type AlertProblem =
  /** The person, or the browser's settings, said no to notifications. */
  | "blocked"
  /** The browser could not subscribe to its push service. */
  | "browser"
  /** This browser's push service is not one the server sends to. */
  | "push-service"
  /** The device's role does not let it get alerts. */
  | "not-allowed"
  /** The push service did not take the test alert. */
  | "delivery"
  | "server";
export type AlertOutcome =
  | { readonly on: boolean; readonly problem?: undefined }
  | { readonly on: boolean; readonly problem: AlertProblem };

export function readAlertSupport(): AlertSupport {
  const { userAgent, platform, maxTouchPoints } = navigator;
  return alertSupport({
    secureContext: window.isSecureContext,
    serviceWorker: "serviceWorker" in navigator,
    pushManager: "PushManager" in window,
    notification: "Notification" in window,
    // An iPad says it is a Mac, but a Mac has no touch screen.
    ios: /iPad|iPhone|iPod/.test(userAgent) || (platform === "MacIntel" && maxTouchPoints > 1),
    standalone:
      window.matchMedia("(display-mode: standalone)").matches ||
      (navigator as { readonly standalone?: boolean }).standalone === true,
  });
}

const base64Url = (bytes: ArrayBuffer | null) =>
  bytes === null
    ? null
    : btoa(String.fromCharCode(...new Uint8Array(bytes)))
        .replaceAll("+", "-")
        .replaceAll("/", "_")
        .replace(/=+$/, "");

function problemOf(result: AtomCommandResult<unknown, unknown>): AlertProblem | undefined {
  if (result._tag !== "Failure") return undefined;
  const error = Option.getOrUndefined(Cause.findErrorOption(result.cause));
  if (typeof error !== "object" || error === null || !("reason" in error)) return "server";
  switch (error.reason) {
    case "unsupported_push_service":
      return "push-service";
    case "not_allowed":
      return "not-allowed";
    case "delivery_failed":
      return "delivery";
    default:
      return "server";
  }
}

const run = <A, E>(
  command: AtomCommand<{ environmentId: EnvironmentId; input: never }, A, E>,
  environmentId: EnvironmentId,
  input: unknown = {},
) =>
  runAtomCommand(
    appAtomRegistry,
    command,
    { environmentId, input: input as never },
    {
      reportFailure: false,
    },
  );

const worker = async () => {
  await navigator.serviceWorker.register(WORKER_URL, { scope: "/" });
  return navigator.serviceWorker.ready;
};

async function saveAlertText() {
  const cache = await caches.open(TEXT_CACHE);
  await cache.put(
    TEXT_URL,
    new Response(JSON.stringify(alertText(await getMessages())), {
      headers: { "Content-Type": "application/json" },
    }),
  );
}

/** Subscribes this browser with the server's key and tells the server where its alerts go. */
async function subscribe(
  environmentId: EnvironmentId,
  publicKey: string | null,
): Promise<AlertOutcome> {
  if (publicKey === null) return { on: false, problem: "server" };
  const subscribed = await settlePromise(async () => {
    const registration = await worker();
    const existing = await registration.pushManager.getSubscription();
    // A subscription made for another key cannot be reused, and blocks a new one.
    if (existing && base64Url(existing.options.applicationServerKey) !== publicKey) {
      await existing.unsubscribe();
    }
    const subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: publicKey,
    });
    await saveAlertText();
    return subscription;
  });
  if (subscribed._tag === "Failure") return { on: false, problem: "browser" };
  const { endpoint, keys } = subscribed.value.toJSON();
  if (!endpoint || !keys?.p256dh || !keys.auth) return { on: false, problem: "browser" };
  const saved = await run(alertsSubscribe, environmentId, {
    endpoint,
    p256dh: keys.p256dh,
    auth: keys.auth,
  });
  const problem = problemOf(saved);
  if (problem === undefined) return { on: true };
  await settlePromise(() => subscribed.value.unsubscribe());
  return { on: false, problem };
}

async function dropLocalSubscription() {
  await settlePromise(async () => {
    const registration = await navigator.serviceWorker.getRegistration("/");
    await (await registration?.pushManager.getSubscription())?.unsubscribe();
  });
}

/**
 * Asks for permission and turns alerts on. A browser shows its question only while handling a
 * click, so this has to be the first thing the click does.
 */
export async function turnOnAlerts(environmentId: EnvironmentId): Promise<AlertOutcome> {
  const permission = await settlePromise(() => Notification.requestPermission());
  if (permission._tag === "Failure" || permission.value !== "granted") {
    return { on: false, problem: "blocked" };
  }
  const status = await run(alertsStatus, environmentId, { toSubscribe: true });
  if (status._tag === "Failure") return { on: false, problem: problemOf(status) ?? "server" };
  return subscribe(environmentId, status.value.publicKey);
}

export async function turnOffAlerts(environmentId: EnvironmentId): Promise<AlertOutcome> {
  const removed = await run(alertsUnsubscribe, environmentId);
  // The server is what sends, so alerts are off only once it says so.
  if (removed._tag === "Failure") return { on: true, problem: "server" };
  await dropLocalSubscription();
  return { on: false };
}

export async function sendTestAlert(environmentId: EnvironmentId): Promise<AlertProblem | null> {
  return problemOf(await run(alertsTest, environmentId)) ?? null;
}

/**
 * Brings the browser and the server back in step: a browser may replace its subscription, and the
 * server forgets a device that was unpaired or whose push service said it is gone.
 */
export async function syncAlerts(environmentId: EnvironmentId): Promise<AlertOutcome> {
  if (readAlertSupport() !== "ready") return { on: false };
  const status = await run(alertsStatus, environmentId);
  if (status._tag === "Failure") return { on: false, problem: "server" };
  const local = await settlePromise(async () => {
    const registration = await navigator.serviceWorker.getRegistration("/");
    const subscription = await registration?.pushManager.getSubscription();
    return subscription
      ? {
          endpoint: subscription.endpoint,
          publicKey: base64Url(subscription.options.applicationServerKey),
        }
      : null;
  });
  const step = alertSyncStep({
    status: status.value,
    permission: Notification.permission,
    local: local._tag === "Success" ? local.value : null,
  });
  switch (step) {
    case "keep":
      if (status.value.endpoint !== null) await settlePromise(saveAlertText);
      return { on: status.value.endpoint !== null };
    case "drop-local":
      await dropLocalSubscription();
      return { on: false };
    case "drop-server":
      return turnOffAlerts(environmentId);
    case "resubscribe":
      return subscribe(environmentId, status.value.publicKey);
  }
}

/** Opens what a tapped alert points at, and keeps this browser's subscription in step. */
export function startDeviceAlerts(router: AnyRouter): void {
  if (isElectron || typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  navigator.serviceWorker.addEventListener("message", (event) => {
    const data: unknown = event.data;
    if (typeof data !== "object" || data === null) return;
    const { type, url } = data as { readonly type?: unknown; readonly url?: unknown };
    if (type !== "linecamp-alert-open" || typeof url !== "string") return;
    // Only a path on this server: nothing else can come from the worker's own check.
    if (!url.startsWith("/") || url.startsWith("//")) return;
    router.history.push(url);
  });
  let synced = false;
  const syncOnceConnected = () => {
    const environmentId = readPrimaryEnvironmentId();
    if (synced || environmentId === null) return;
    if (readEnvironment(environmentId)?.connection.phase !== "connected") return;
    synced = true;
    void syncAlerts(environmentId);
  };
  appAtomRegistry.subscribe(environmentPresentations.presentationsAtom, syncOnceConnected, {
    immediate: true,
  });
  onLocaleChange(() => {
    const environmentId = readPrimaryEnvironmentId();
    if (synced && environmentId !== null) void syncAlerts(environmentId);
  });
}
