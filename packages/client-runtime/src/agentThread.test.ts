import { expect, it } from "@effect/vitest";
import type { AgentProfile } from "@linecamp/contracts/agentProfile";
import type { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import type { LiveAgent } from "@linecamp/contracts/liveAgent";
import type { ServerProvider } from "@linecamp/contracts/server";

import { agentThreadStart } from "./agentThread.ts";

const here = "here" as EnvironmentId;
const profile = (fields: Partial<AgentProfile>) =>
  ({
    id: "nova",
    environmentId: here,
    archivedAt: null,
    purpose: " Review code. ",
    modelSelection: { instanceId: "codex", model: "gpt" },
    ...fields,
  }) as AgentProfile;
const live = { profileId: "nova", status: "online" } as LiveAgent;
const providers = [
  { instanceId: "live", models: [{ slug: "nova" }] },
] as unknown as ServerProvider[];

it("starts a thread on a connected agent's own session while it is online", () => {
  const nova = profile({ live: true });
  expect(agentThreadStart(nova, here, live, providers)).toEqual({
    modelSelection: { instanceId: "live", model: "nova" },
    prompt: "",
  });
  expect(agentThreadStart(nova, here, { ...live, status: "offline" }, providers)).toBeNull();
  expect(agentThreadStart(nova, here, live, [])).toBeNull();
});

it("starts a thread with an agent's model and instructions when LineCamp runs it", () => {
  expect(agentThreadStart(profile({}), here, undefined, [])).toEqual({
    modelSelection: { instanceId: "codex", model: "gpt" },
    prompt: "Review code.\n\n",
  });
  expect(agentThreadStart(profile({}), "other" as EnvironmentId, undefined, [])).toBeNull();
  expect(agentThreadStart(profile({ archivedAt: "2026-01-01" }), here, undefined, [])).toBeNull();
});
