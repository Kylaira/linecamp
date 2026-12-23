import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { buildNewThreadLink, promptLinkAppPath } from "@linecamp/shared/promptLinks";
import { hostedThreadLink, threadLinkRefs } from "@linecamp/shared/threadLinks";
import { EnvironmentId, ThreadId } from "@linecamp/contracts";

import {
  buildHostedPairingUrl,
  configuredHostedAppUrl,
  hasHostedPairingRequest,
  readHostedPairingRequest,
} from "./hostedPairing";

describe("hostedPairing", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("opens copied desktop links in the native app and keeps browser links on their server", () => {
    vi.stubEnv("VITE_HOSTED_APP_URL", "");
    vi.stubGlobal("window", { location: new URL("linecamp://app/") });
    const ref = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("task:a/b") };
    const origin = configuredHostedAppUrl();
    const thread = hostedThreadLink(ref, origin);
    expect(thread).toBe("linecamp://threads/env/task%3Aa%2Fb");
    expect(promptLinkAppPath(thread)).toBe("/env/task%3Aa%2Fb");
    expect(threadLinkRefs(`[Read](${thread})`, ref.environmentId)).toEqual([ref]);
    const prompt = buildNewThreadLink({ prompt: "a & b", origin });
    expect(prompt).toBe("linecamp://new?prompt=a+%26+b");
    expect(promptLinkAppPath(prompt)).toBe("/new?prompt=a+%26+b");
    vi.stubGlobal("window", { location: new URL("http://server.test:13773/rooms") });
    expect(hostedThreadLink(ref, configuredHostedAppUrl())).toBe(
      "http://server.test:13773/threads/env/task%3Aa%2Fb",
    );
  });

  it("reads hosted pairing host and query token parameters", () => {
    const url = new URL("https://app.linecamp.invalid/pair?host=100.64.1.2:3773&token=ABCD1234");

    expect(readHostedPairingRequest(url)).toEqual({
      host: "100.64.1.2:3773",
      token: "ABCD1234",
      label: "",
    });
    expect(hasHostedPairingRequest(url)).toBe(true);
  });

  it("prefers hash tokens so generated hosted links do not put credentials in search params", () => {
    vi.stubEnv("VITE_HOSTED_APP_URL", "https://preview.linecamp.invalid");

    const url = new URL(
      buildHostedPairingUrl({
        host: "https://backend.example.com:3773",
        token: "pairing-token",
        label: "Workstation",
      }),
    );

    expect(url.origin).toBe("https://preview.linecamp.invalid");
    expect(url.pathname).toBe("/pair");
    expect(url.searchParams.get("host")).toBe("https://backend.example.com:3773");
    expect(url.searchParams.get("label")).toBe("Workstation");
    expect(url.searchParams.has("token")).toBe(false);
    expect(url.hash).toBe("#token=pairing-token");
  });
});
