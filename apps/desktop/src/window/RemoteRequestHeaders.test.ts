import { assert, describe, it } from "@effect/vitest";

import {
  rewriteMainWindowRequestHeaders,
  type MainWindowRequestHeaderPolicy,
} from "./RemoteRequestHeaders.ts";

const packagedPolicy: MainWindowRequestHeaderPolicy = {
  desktopOrigin: "linecamp://app",
  mainWebContentsId: 42,
  appVersion: "0.1.18",
  clerkFrontendApiHostname: "clerk.linecamp.invalid",
  isDevelopment: false,
};

describe("RemoteRequestHeaders", () => {
  it.each(["https://remote.example.com/.well-known/linecamp/environment"])(
    "strips Origin and Sec-Fetch-* on outbound main-window %s requests",
    (url) => {
      const headers = rewriteMainWindowRequestHeaders(packagedPolicy, {
        url,
        webContentsId: 42,
        frame: { parent: null },
        requestHeaders: {
          Origin: "linecamp://app",
          "Sec-Fetch-Site": "cross-site",
          "Sec-Fetch-Mode": "cors",
          "Sec-Fetch-Dest": "empty",
          "sec-fetch-user": "?1",
          Authorization: "Bearer secret",
          DPoP: "proof-jwt",
        },
      });

      assert.deepEqual(headers, {
        Authorization: "Bearer secret",
        DPoP: "proof-jwt",
      });
    },
  );

  it("strips lowercase origin headers and allows null frames (WebSocket upgrades and workers)", () => {
    const headers = rewriteMainWindowRequestHeaders(packagedPolicy, {
      url: "wss://remote.example.com/ws",
      webContentsId: 42,
      frame: null,
      requestHeaders: {
        origin: "linecamp://app",
        "Sec-Fetch-Site": "cross-site",
        Upgrade: "websocket",
      },
    });

    assert.deepEqual(headers, {
      Upgrade: "websocket",
    });
  });

  it("names LineCamp to Clerk's frontend API and keeps its other headers", () => {
    const originHeaders = { Origin: "linecamp://app", "Sec-Fetch-Site": "cross-site" };
    for (const [url, otherHeaders] of [
      ["https://clerk.linecamp.invalid/v1/client", originHeaders],
      ["https://CLERK.LineCamp.INVALID./v1/client", originHeaders],
      // Chromium sends no Origin on simple GETs.
      ["https://clerk.linecamp.invalid/v1/environment", {}],
    ] as const) {
      const headers = rewriteMainWindowRequestHeaders(packagedPolicy, {
        url,
        webContentsId: 42,
        frame: { parent: null },
        requestHeaders: {
          ...otherHeaders,
          "User-Agent":
            "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) LineCamp/0.1.18 Chrome/146.0.0.0 Electron/44.0.0 Safari/537.36",
        },
      });
      assert.deepEqual(headers, {
        ...otherHeaders,
        "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) Gecko/20100101 LineCamp/0.1.18",
      });
    }
  });

  it("never touches sandboxed iframes (Origin: null), subframes, or other webContents", () => {
    assert.isUndefined(
      rewriteMainWindowRequestHeaders(packagedPolicy, {
        url: "https://remote.example.com/api/test",
        webContentsId: 42,
        frame: { parent: null },
        requestHeaders: {
          Origin: "null",
          "Sec-Fetch-Site": "cross-site",
        },
      }),
    );

    assert.isUndefined(
      rewriteMainWindowRequestHeaders(packagedPolicy, {
        url: "https://remote.example.com/api/test",
        webContentsId: 42,
        frame: { parent: {} },
        requestHeaders: {
          Origin: "linecamp://app",
          "Sec-Fetch-Site": "cross-site",
        },
      }),
    );

    assert.isUndefined(
      rewriteMainWindowRequestHeaders(packagedPolicy, {
        url: "https://remote.example.com/api/test",
        webContentsId: 99,
        frame: { parent: null },
        requestHeaders: {
          Origin: "linecamp://app",
          "Sec-Fetch-Site": "cross-site",
        },
      }),
    );

    assert.isUndefined(
      rewriteMainWindowRequestHeaders(packagedPolicy, {
        url: "https://remote.example.com/api/test",
        webContentsId: undefined,
        frame: null,
        requestHeaders: {
          Origin: "linecamp://app",
          "Sec-Fetch-Site": "cross-site",
        },
      }),
    );

    assert.isUndefined(
      rewriteMainWindowRequestHeaders(packagedPolicy, {
        url: "https://remote.example.com/api/test",
        webContentsId: 42,
        frame: { parent: null },
        requestHeaders: {
          "Sec-Fetch-Site": "cross-site",
        },
      }),
    );
  });
});
