// oxlint-disable-next-line effecttsgo/node-builtin-import -- reads the worker's source, which no module imports
import * as NodeFS from "node:fs";

import { mSource } from "gt-react";
import { expect, it } from "vite-plus/test";

import { alertText } from "./alertText";

const source = NodeFS.readFileSync(new URL("../../public/sw.js", import.meta.url), "utf8");
const ORIGIN = "https://linecamp.example";

interface Shown {
  readonly title: string;
  readonly body: string;
  readonly tag: string;
  readonly data: { readonly url: string };
}

/** The worker as a browser runs it, with the parts of a browser it touches. */
function startWorker(options: {
  readonly userAgent?: string;
  readonly savedText?: Record<string, string>;
  readonly focused?: boolean;
  readonly windows?: number;
}) {
  const listeners = new Map<string, (event: never) => void>();
  const shown: Array<Shown> = [];
  const opened: Array<string> = [];
  const posted: Array<unknown> = [];
  const client = {
    focused: options.focused === true,
    focus: () => Promise.resolve(client),
    postMessage: (message: unknown) => void posted.push(message),
  };
  const self = {
    navigator: { userAgent: options.userAgent ?? "Mozilla/5.0 Chrome/140.0" },
    location: { origin: ORIGIN },
    skipWaiting: () => undefined,
    addEventListener: (type: string, listener: (event: never) => void) =>
      void listeners.set(type, listener),
    caches: {
      open: () =>
        Promise.resolve({
          match: () =>
            Promise.resolve(
              options.savedText ? { json: () => Promise.resolve(options.savedText) } : undefined,
            ),
        }),
    },
    clients: {
      claim: () => Promise.resolve(),
      matchAll: () => Promise.resolve(Array.from({ length: options.windows ?? 0 }, () => client)),
      openWindow: (url: string) => Promise.resolve(void opened.push(url)),
    },
    registration: {
      showNotification: (title: string, details: Omit<Shown, "title">) =>
        Promise.resolve(void shown.push({ title, ...details })),
    },
  };
  new Function("self", source)(self);
  const dispatch = async (type: string, event: object) => {
    let done: Promise<unknown> = Promise.resolve();
    listeners.get(type)?.({
      ...event,
      waitUntil: (work: Promise<unknown>) => (done = work),
    } as never);
    await done;
  };
  return {
    shown,
    opened,
    posted,
    push: (message: unknown) =>
      dispatch("push", {
        data: {
          json: () => {
            if (typeof message !== "object") throw new Error("not JSON");
            return message;
          },
        },
      }),
    click: (url: unknown) =>
      dispatch("notificationclick", { notification: { close: () => undefined, data: { url } } }),
  };
}

const finished = {
  k: "finished",
  a: "Claude",
  t: "Fix login test",
  u: "/threads/e/t",
  g: "thread:t",
};

it("keeps the worker's English the same as the page's", () => {
  const english = /const ENGLISH = (\{[\s\S]*?\});/.exec(source)?.[1];
  expect(new Function(`return ${english}`)()).toEqual(alertText(mSource));
});

it("shows who and what in the page's language, and English when none was saved", async () => {
  const worker = startWorker({});
  await worker.push(finished);
  await worker.push({
    k: "room-task",
    r: "Operations",
    t: "Fix it",
    u: "/rooms?room=r",
    g: "room:r",
  });
  await worker.push("not an alert");
  expect(worker.shown).toEqual([
    {
      title: "Claude finished",
      body: "Fix login test",
      tag: "thread:t",
      renotify: true,
      icon: "/icon-192x192.png",
      data: { url: "/threads/e/t" },
    },
    {
      title: "An agent finished a task in Operations",
      body: "Fix it",
      tag: "room:r",
      renotify: true,
      icon: "/icon-192x192.png",
      data: { url: "/rooms?room=r" },
    },
    {
      title: "LineCamp needs you",
      body: "",
      tag: "linecamp",
      renotify: true,
      icon: "/icon-192x192.png",
      data: { url: "/" },
    },
  ]);

  const german = startWorker({ savedText: { finished: "{a} ist fertig" } });
  // A name that looks like a placeholder is a name.
  await german.push({ ...finished, a: "{r}" });
  expect(german.shown.map((alert) => alert.title)).toEqual(["{r} ist fertig"]);
});

it("stays quiet while LineCamp is being looked at, except where the browser forbids it", async () => {
  const looking = startWorker({ windows: 1, focused: true });
  await looking.push(finished);
  expect(looking.shown).toEqual([]);
  await looking.push({ k: "test", u: "/", g: "test" });
  expect(looking.shown.map((alert) => alert.title)).toEqual(["Alerts work on this device"]);

  const background = startWorker({ windows: 1 });
  await background.push(finished);
  expect(background.shown).toHaveLength(1);

  const safari = startWorker({
    windows: 1,
    focused: true,
    userAgent: "Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile/15E148",
  });
  await safari.push(finished);
  expect(safari.shown).toHaveLength(1);
});

it("opens an alert at its thread or room, and never anywhere but this server", async () => {
  const closed = startWorker({});
  await closed.click("/threads/e/t");
  await closed.click("https://elsewhere.example/steal");
  await closed.click("//elsewhere.example/steal");
  await closed.click("/.//elsewhere.example/steal");
  await closed.click("/x/..//elsewhere.example/steal");
  await closed.click(undefined);
  expect(closed.opened).toEqual(["/threads/e/t", "/", "/", "/", "/", "/"]);

  const open = startWorker({ windows: 2 });
  await open.click("/rooms?env=e&room=r");
  expect(open.opened).toEqual([]);
  expect(open.posted).toEqual([{ type: "linecamp-alert-open", url: "/rooms?env=e&room=r" }]);
});
