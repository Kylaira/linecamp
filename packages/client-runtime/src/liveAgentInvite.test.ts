import { expect, it } from "@effect/vitest";
import type { LiveAgent } from "@linecamp/contracts/liveAgent";
import type { M } from "gt-i18n";

import { invitedAgentStatus, liveAgentInvite } from "./liveAgentInvite.ts";

it("writes one line that a person can paste after typing !", () => {
  const { text, thisComputerOnly } = liveAgentInvite("https://camp.example/", "abc");
  expect(text).toBe(
    "! curl -fsSL https://camp.example/api/live-agents/invite.sh | sh -s -- https://camp.example abc",
  );
  expect(thisComputerOnly).toBe(false);
  expect(liveAgentInvite("http://127.0.0.1:1234", "abc").thisComputerOnly).toBe(true);
  expect(liveAgentInvite("http://[::1]:1234", "abc").text).toContain("-- 'http://[::1]:1234' abc");
  expect(liveAgentInvite("http://192.168.1.20:1234", "abc").unencrypted).toBe(true);
  expect(liveAgentInvite("https://camp.example", "abc").unencrypted).toBe(false);
});

it("names the step that is left for an agent that cannot answer yet", () => {
  const resolve = ((text: unknown) => JSON.stringify(text)) as unknown as M;
  const status = (agent: Partial<LiveAgent>) =>
    invitedAgentStatus(
      {
        profileId: "nova",
        name: "Nova",
        status: "offline",
        tool: "pi",
        host: null,
        session: null,
        lastSeenAt: null,
        ...agent,
      },
      resolve,
    );
  expect(status({ status: "online" })).toContain("is in the room");
  expect(status({})).toContain("type /reload in");
  expect(status({ tool: "claude" })).toContain("/reload-plugins");
  expect(status({ tool: "opencode" })).toContain("open that session again");
  expect(status({ tool: "other", toolName: "Antigravity" })).toContain("Antigravity");
  expect(status({ lastSeenAt: "2026-01-01" })).toContain("its session is closed");
});
