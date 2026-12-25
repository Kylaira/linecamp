import { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@linecamp/contracts/providerInstance";
import { USAGE_CONTRACT_VERSION, UsageDay, type UsageSummary } from "@linecamp/contracts/usage";
import { describe, expect, it } from "vite-plus/test";

import { isAllUsageDenied, type EnvironmentUsageStatus } from "./usageSelection.ts";

const day = UsageDay.make("2026-09-05");
const summary: UsageSummary = {
  contractVersion: USAGE_CONTRACT_VERSION,
  readAt: "2026-09-05T12:00:00Z",
  timeZone: "UTC",
  sinceDay: day,
  untilDay: day,
  buckets: [],
  sources: [],
  pricing: { status: "fresh", source: "test", fetchedAt: null, knownModels: 1 },
  scanDurationMs: 1,
};
const allowed: EnvironmentUsageStatus = {
  environmentId: EnvironmentId.make("allowed"),
  label: "allowed",
  pinned: false,
  isPending: false,
  canReadDiagnostics: true,
  accessRequests: [],
  deniedAgents: [],
  isConnected: true,
  error: null,
  summary,
};
const denied: EnvironmentUsageStatus = {
  ...allowed,
  environmentId: EnvironmentId.make("denied"),
  deniedAgents: [
    { instanceId: ProviderInstanceId.make("codex"), driver: ProviderDriverKind.make("codex") },
  ],
};

describe("isAllUsageDenied", () => {
  it("holds when every connected environment denies its agents", () => {
    expect(isAllUsageDenied([denied])).toBe(true);
    const offline = { ...allowed, isConnected: false, summary: null, error: "Not connected." };
    expect(isAllUsageDenied([denied, offline])).toBe(true);
  });

  it("does not hold while another environment allows, loads or fails", () => {
    expect(isAllUsageDenied([])).toBe(false);
    expect(isAllUsageDenied([denied, allowed])).toBe(false);
    expect(isAllUsageDenied([{ ...denied, summary: null, isPending: true }])).toBe(false);
    expect(isAllUsageDenied([denied, { ...denied, summary: null, error: "Failed." }])).toBe(false);
  });
});
