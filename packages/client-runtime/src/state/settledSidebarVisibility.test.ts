import { EnvironmentId, ThreadId } from "@linecamp/contracts/baseSchemas";
import { ProviderInstanceId } from "@linecamp/contracts/providerInstance";
import { DEFAULT_CLIENT_SETTINGS } from "@linecamp/contracts/settings";
import { describe, expect, it } from "vite-plus/test";
import { previewThreads } from "../threadRowPreviewThreads.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import {
  buildThreadListItems,
  filterClearedSettledThreads,
  settledSidebarCutoff,
} from "./threadList.ts";
const NOW = "2026-12-22T12:00:00.000Z";
const OLD = "2026-12-10T12:00:00.000Z";
const RECENT = "2026-12-21T12:00:00.000Z";
const sample = previewThreads({
  environmentId: EnvironmentId.make("env"),
  providerInstanceId: ProviderInstanceId.make("codex"),
  now: Date.parse(NOW),
  random: null,
})[0]!.thread;
function settled(patch: Partial<EnvironmentThreadShell> = {}): EnvironmentThreadShell {
  return {
    ...sample,
    id: ThreadId.make("settled"),
    title: "Find this cleared thread",
    archivedAt: null,
    settledOverride: "settled",
    settledAt: OLD,
    pinnedAt: null,
    snoozedUntil: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    pendingSubagentRequest: null,
    pendingGuestMessageCount: 0,
    pendingBackgroundTasks: [],
    runningSubagentCount: 0,
    latestUserMessageAt: OLD,
    runtime: null,
    latestRun: null,
    remoteWorking: false,
    source: { ...sample.source, pendingRuntimeRequest: null },
    ...patch,
  };
}
const cutoff = settledSidebarCutoff(DEFAULT_CLIENT_SETTINGS, NOW);
describe("settled sidebar visibility", () => {
  it("defaults to seven days while Off disables automatic hiding", () => {
    expect(DEFAULT_CLIENT_SETTINGS.sidebarSettledAutoClearDays).toBe(7);
    expect(cutoff).toBe(Date.parse("2026-12-15T12:00:00.000Z"));
    expect(
      settledSidebarCutoff(
        { sidebarSettledAutoClearDays: null, sidebarSettledClearedThrough: null },
        NOW,
      ),
    ).toBeNull();
  });
  it("uses settlement time, keeps recent settlements and ignores invalid timestamps", () => {
    const old = settled({ updatedAt: NOW });
    const recent = settled({ settledAt: RECENT });
    const unknown = settled({ settledAt: null });
    const invalid = settled({ settledAt: "invalid" });
    expect(filterClearedSettledThreads([old, recent, unknown, invalid], cutoff, NOW)).toEqual([
      recent,
      unknown,
      invalid,
    ]);
  });
  it("clears the watermark including pages loaded later, but keeps newly settled threads", () => {
    const manual = settledSidebarCutoff(
      { sidebarSettledAutoClearDays: null, sidebarSettledClearedThrough: NOW },
      NOW,
    );
    expect(
      filterClearedSettledThreads([settled(), settled({ settledAt: RECENT })], manual, NOW),
    ).toEqual([]);
    expect(
      filterClearedSettledThreads(
        [settled({ settledAt: "2026-12-01T00:00:00.000Z" })],
        manual,
        NOW,
      ),
    ).toEqual([]);
    const next = settled({ settledAt: "2026-12-22T12:00:01.000Z" });
    expect(filterClearedSettledThreads([next], manual, NOW)).toEqual([next]);
  });
  it("show all restores visibility without changing thread or workspace data", () => {
    const thread = settled();
    const before = JSON.stringify(thread);
    const rows = [thread];
    expect(filterClearedSettledThreads(rows, cutoff, NOW)).toEqual([]);
    const restored = settledSidebarCutoff(
      { sidebarSettledAutoClearDays: null, sidebarSettledClearedThrough: null },
      NOW,
    );
    expect(filterClearedSettledThreads(rows, restored, NOW)).toBe(rows);
    expect(JSON.stringify(thread)).toBe(before);
  });
  it.each([
    ["active", { settledOverride: "active" }],
    ["pinned", { pinnedAt: OLD }],
    ["working", { remoteWorking: true }],
    ["approval", { hasPendingApprovals: true }],
    ["question", { hasPendingUserInput: true }],
    ["guest message", { pendingGuestMessageCount: 1 }],
    ["running subagent", { runningSubagentCount: 1 }],
    ["plan", { hasActionableProposedPlan: true }],
    ["snoozed", { snoozedUntil: "2026-12-23T00:00:00.000Z", snoozedAt: OLD }],
    ["queued start", { latestUserMessageAt: NOW }],
  ] as const)("never hides a %s thread with a stale settled flag", (_label, patch) => {
    const thread = settled(patch);
    expect(filterClearedSettledThreads([thread], cutoff, NOW)).toEqual([thread]);
  });
  it("hides only the settled shelf while search rediscovers the same thread", () => {
    const thread = settled();
    const base = {
      threads: [thread],
      environmentId: null,
      now: NOW,
      settledShelfExpanded: true,
      settledClearBefore: cutoff,
    };
    expect(buildThreadListItems({ ...base, searchQuery: "" }).items).toEqual([]);
    expect(
      buildThreadListItems({ ...base, searchQuery: "Find this" }).items.map(
        (item) => item.thread.id,
      ),
    ).toEqual([thread.id]);
  });
  it("uses real time for queued-start safeguards even when layout time is compressed", () => {
    const thread = settled({ latestUserMessageAt: NOW });
    expect(
      buildThreadListItems({
        threads: [thread],
        environmentId: null,
        now: "1970-01-01T00:00:00.000Z",
        settledVisibilityNow: NOW,
        settledShelfExpanded: true,
        settledClearBefore: cutoff,
        searchQuery: "",
      }).items.map((item) => item.thread.id),
    ).toEqual([thread.id]);
  });
});
