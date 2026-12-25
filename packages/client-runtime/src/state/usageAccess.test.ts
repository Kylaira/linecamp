import { AuthOrchestrationReadScope } from "@linecamp/contracts/auth";
import { ProviderDriverKind, ProviderInstanceId } from "@linecamp/contracts/providerInstance";
import type { ServerConfig } from "@linecamp/contracts/server";
import { describe, expect, it } from "vite-plus/test";

import {
  deniedUsageAccessAgents,
  resolveUsageAccess,
  unansweredUsageAccessRequests,
} from "./usageAccess.ts";

describe("resolveUsageAccess", () => {
  it.each(["offline"] as const)(
    "reports %s connections without a session instead of keeping totals pending",
    (connectionPhase) => {
      expect(
        resolveUsageAccess({ connectionPhase, session: null, hasSessionError: false }),
      ).toEqual({
        canReadDiagnostics: false,
        isPending: false,
        error: "This environment is not connected.",
      });
    },
  );

  it.each(["connected"] as const)("waits for a session check while %s", (connectionPhase) => {
    expect(resolveUsageAccess({ connectionPhase, session: null, hasSessionError: false })).toEqual({
      canReadDiagnostics: false,
      isPending: true,
      error: null,
    });
  });

  it("distinguishes a failed check from a resolved grant without diagnostics access", () => {
    const denied = resolveUsageAccess({
      connectionPhase: "connected",
      session: {
        authenticated: true,
        scopes: [AuthOrchestrationReadScope],
        auth: { serverUpdateScope: "environment:maintain" },
      },
      hasSessionError: false,
    });
    const failed = resolveUsageAccess({
      connectionPhase: "connected",
      session: null,
      hasSessionError: true,
    });

    expect(denied).toEqual({
      canReadDiagnostics: false,
      isPending: false,
      error: "This connection does not have access to diagnostics and usage.",
    });
    expect(failed).toEqual({
      canReadDiagnostics: false,
      isPending: false,
      error: "Could not check this connection's access to diagnostics and usage.",
    });
  });
});

describe("unansweredUsageAccessRequests", () => {
  const codex = ProviderInstanceId.make("codex");
  const custom = ProviderInstanceId.make("codex_work");
  const request = (instanceId: ProviderInstanceId) => ({
    instanceId,
    driver: ProviderDriverKind.make("codex"),
    provider: "codex" as const,
    paths: [],
  });
  const summary = { accessRequests: [request(codex), request(custom)] };
  const config = (
    providerInstances: Record<string, { driver: string; usageAccess?: "allowed" | "denied" }>,
    providers: ReadonlyArray<{ instanceId: ProviderInstanceId; enabled: boolean }>,
  ) => ({ settings: { providerInstances }, providers }) as unknown as ServerConfig;
  const live = [
    { instanceId: codex, enabled: true },
    { instanceId: custom, enabled: true },
  ];

  it("asks about live agents that have no saved answer", () => {
    expect(
      unansweredUsageAccessRequests({ canAnswer: true, summary, config: config({}, live) }).map(
        (entry) => entry.instanceId,
      ),
    ).toEqual([codex, custom]);
  });

  it("drops an agent answered since the summary was scanned", () => {
    const answered = config({ codex: { driver: "codex", usageAccess: "denied" } }, live);
    expect(
      unansweredUsageAccessRequests({ canAnswer: true, summary, config: answered }).map(
        (entry) => entry.instanceId,
      ),
    ).toEqual([custom]);
  });
});

describe("deniedUsageAccessAgents", () => {
  const codex = ProviderInstanceId.make("codex");
  const claude = ProviderInstanceId.make("claudeAgent");
  const config = (codexAccess?: string, claudeAccess?: string, claudeEnabled = true) =>
    ({
      settings: {
        providerInstances: {
          codex: { driver: "codex", usageAccess: codexAccess },
          claudeAgent: { driver: "claudeAgent", usageAccess: claudeAccess },
        },
      },
      providers: [
        { instanceId: codex, driver: "codex", enabled: true },
        { instanceId: claude, driver: "claudeAgent", enabled: claudeEnabled },
      ],
    }) as unknown as ServerConfig;
  const offered = (value: ServerConfig, canAnswer = true) =>
    deniedUsageAccessAgents({ canAnswer, config: value }).map((agent) => agent.instanceId);

  it("offers every denied agent when none is allowed", () => {
    expect(offered(config("denied", "denied"))).toEqual([codex, claude]);
    expect(offered(config("denied", "denied", false))).toEqual([codex]);
  });

  it("offers nothing once one is allowed, before an answer, or to someone who can't answer", () => {
    expect(offered(config("allowed", "denied"))).toEqual([]);
    expect(offered(config())).toEqual([]);
    expect(offered(config("denied", "denied"), false)).toEqual([]);
  });
});
