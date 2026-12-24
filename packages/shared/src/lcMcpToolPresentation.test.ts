import { describe, expect, it } from "vite-plus/test";

import {
  LINECAMP_MCP_TOOL_NAMES,
  resolveLCMcpSummaryAction,
  resolveLCMcpToolPresentation,
} from "./lcMcpToolPresentation.ts";

describe("resolveLCMcpToolPresentation", () => {
  it("recognizes every LineCamp tool across provider prefixes and completion suffixes", () => {
    for (const tool of LINECAMP_MCP_TOOL_NAMES) {
      const presentation = resolveLCMcpToolPresentation(tool);
      for (const prefix of [
        "mcp__linecamp__",
        "LineCamp.",
        "linecamp.",
        "linecamp-direct.",
        "mcp__linecamp_direct__",
        "linecamp/",
        "linecamp:",
        "mcp_linecamp_",
        "LineCamp ",
        "linecamp · ",
      ]) {
        expect(resolveLCMcpToolPresentation(`${prefix}${tool} completed`), tool).toEqual(
          presentation,
        );
      }
      expect(resolveLCMcpToolPresentation(`mcp__another-server__${tool}`), tool).toBeNull();
    }
  });

  it.each(["linecamp.json", "linecamp.service"])("does not read the file %s as a tool", (file) => {
    expect(resolveLCMcpToolPresentation(file)).toBeNull();
  });
});

describe("resolveLCMcpSummaryAction", () => {
  it("summarizes an action tool by the action each call ran", () => {
    expect(resolveLCMcpSummaryAction("mcp__linecamp__lc_queue", { action: "list" })).toBe(
      "queue-list",
    );
    expect(resolveLCMcpSummaryAction("lc_queue", { action: "edit" })).toBe("queue-edit");
    expect(resolveLCMcpSummaryAction("lc_thread_transfer", { action: "status" })).toBe(
      "thread-transfers",
    );
    expect(resolveLCMcpSummaryAction("lc_thread_configure", {})).toBe("thread-configuration");
    expect(
      resolveLCMcpSummaryAction("lc_thread_configure", {
        toolName: "lc_thread_configure",
        args: { modelSelection: { provider: "codex", model: "gpt-5" } },
      }),
    ).toBe("thread-configure");
    expect(resolveLCMcpSummaryAction("schedule_task", { scheduledTaskId: "task-1" })).toBe(
      "schedule-update",
    );
    expect(resolveLCMcpSummaryAction("delegate_task", { task: "x" })).toBe("delegate");
  });
});
