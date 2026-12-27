import { expect, it } from "vite-plus/test";

import { type AlertBrowser, alertSupport, alertSyncStep } from "./alertSupport.ts";

const chrome: AlertBrowser = {
  secureContext: true,
  serviceWorker: true,
  pushManager: true,
  notification: true,
  ios: false,
  standalone: false,
};

it("says why a browser cannot get alerts, with the cause a person can fix first", () => {
  expect(alertSupport(chrome)).toBe("ready");
  // Over plain http a browser has no service worker at all, which must not read as "unsupported".
  expect(
    alertSupport({ ...chrome, secureContext: false, serviceWorker: false, pushManager: false }),
  ).toBe("insecure");
  expect(alertSupport({ ...chrome, ios: true, secureContext: false })).toBe("insecure");
  expect(alertSupport({ ...chrome, ios: true, pushManager: false, notification: false })).toBe(
    "needs-home-screen",
  );
  expect(alertSupport({ ...chrome, ios: true, standalone: true })).toBe("ready");
  expect(alertSupport({ ...chrome, pushManager: false })).toBe("unsupported");
});

it("brings a browser and the server back in step when the page loads", () => {
  const status = { publicKey: "key", endpoint: "https://push.example/a" };
  const local = { endpoint: status.endpoint, publicKey: "key" };
  const step = (input: Partial<Parameters<typeof alertSyncStep>[0]>) =>
    alertSyncStep({ status, permission: "granted", local, ...input });
  expect(step({})).toBe("keep");
  expect(step({ status: { ...status, endpoint: null }, local: null })).toBe("keep");
  // The server forgot this device: unpaired, role taken away, or the push service said gone.
  expect(step({ status: { ...status, endpoint: null } })).toBe("drop-local");
  expect(step({ permission: "denied" })).toBe("drop-server");
  expect(step({ permission: "default", local: null })).toBe("drop-server");
  // The browser replaced its subscription, lost it, or the server has a new key.
  expect(step({ local: { ...local, endpoint: "https://push.example/b" } })).toBe("resubscribe");
  expect(step({ local: null })).toBe("resubscribe");
  expect(step({ local: { ...local, publicKey: "old" } })).toBe("resubscribe");
});
