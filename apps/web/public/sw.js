// LineCamp's service worker. It shows the alerts this server sends and opens what they point at.
// It handles no requests, so the app loads and updates exactly as it does without it.

// The same sentences as alertText.ts, for a browser whose saved copy is gone.
const ENGLISH = {
  finished: "{a} finished",
  failed: "{a} failed",
  approval: "{a} needs your approval",
  input: "{a} is waiting for your answer",
  "room-answer": "{a} answered in {r}",
  "room-task": "{a} finished a task in {r}",
  "room-failed": "{a} failed in {r}",
  test: "Alerts work on this device",
  agent: "An agent",
  other: "LineCamp needs you",
};
const TEXT_CACHE = "linecamp-alerts";
const TEXT_URL = "/alert-text.json";
// Safari takes push away from a page that gets a message and shows nothing.
const MUST_ALWAYS_SHOW = !/Chrome|Chromium|Firefox|Android/.test(self.navigator.userAgent);

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

async function readText() {
  try {
    const cache = await self.caches.open(TEXT_CACHE);
    const saved = await cache.match(TEXT_URL);
    const text = saved ? await saved.json() : null;
    return text && typeof text === "object" ? text : {};
  } catch {
    return {};
  }
}

function pathOnThisServer(url) {
  try {
    const parsed = new URL(String(url || "/"), self.location.origin);
    // "//host" is a path here and another site once a window opens it.
    if (parsed.origin !== self.location.origin || parsed.pathname.startsWith("//")) return "/";
    return parsed.pathname + parsed.search + parsed.hash;
  } catch {
    return "/";
  }
}

const windows = () => self.clients.matchAll({ type: "window", includeUncontrolled: true });

async function showAlert(event) {
  let message = null;
  try {
    message = event.data ? event.data.json() : null;
  } catch {
    message = null;
  }
  if (message === null || typeof message !== "object") message = { k: "other" };
  // Someone looking at LineCamp sees the change there.
  if (
    message.k !== "test" &&
    !MUST_ALWAYS_SHOW &&
    (await windows()).some((client) => client.focused)
  ) {
    return;
  }
  const text = await readText();
  const sentence = (key) => (typeof text[key] === "string" && text[key]) || ENGLISH[key];
  const values = {
    a: typeof message.a === "string" && message.a ? message.a : sentence("agent"),
    r: typeof message.r === "string" ? message.r : "",
  };
  const title = (sentence(message.k) || sentence("other")).replace(
    /\{([ar])\}/g,
    (_, key) => values[key],
  );
  await self.registration.showNotification(title, {
    body: typeof message.t === "string" ? message.t : "",
    tag: typeof message.g === "string" && message.g ? message.g : "linecamp",
    renotify: true,
    icon: "/icon-192x192.png",
    data: { url: pathOnThisServer(message.u) },
  });
}

async function openAlert(notification) {
  const url = pathOnThisServer(notification.data && notification.data.url);
  const open = await windows();
  const target = open.find((client) => client.focused) || open[0];
  if (!target) {
    await self.clients.openWindow(url);
    return;
  }
  // The page moves itself, which keeps what it has loaded.
  const focused = await target.focus().catch(() => target);
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a worker's client takes no origin: it is always a page of this server
  (focused || target).postMessage({ type: "linecamp-alert-open", url });
}

self.addEventListener("push", (event) => event.waitUntil(showAlert(event)));
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(openAlert(event.notification));
});
