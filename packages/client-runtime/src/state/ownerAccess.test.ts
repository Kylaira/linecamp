import { AuthSessionId } from "@linecamp/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { clientConnectionLabel, clientDeviceDetails, workspaceDeviceRows } from "./ownerAccess.ts";

describe("clientDeviceDetails", () => {
  it("tells the phone app from a browser on the same phone", () => {
    expect(clientDeviceDetails({ deviceType: "mobile", os: "iOS" })).toEqual([
      "Mobile",
      "iOS",
      "LineCamp app",
    ]);
    expect(clientDeviceDetails({ deviceType: "mobile", os: "iOS", browser: "Safari" })).toEqual([
      "Mobile",
      "iOS",
      "Safari",
    ]);
  });

  it("names the desktop app and claims nothing about an unknown client", () => {
    expect(
      clientDeviceDetails({ deviceType: "desktop", os: "macOS", browser: "Electron" }),
    ).toEqual(["Desktop", "macOS", "LineCamp app"]);
    expect(clientDeviceDetails({ deviceType: "unknown" })).toEqual([]);
  });
});

describe("clientConnectionLabel", () => {
  const label = (connected: boolean, lastConnectedAt: string | null) =>
    clientConnectionLabel({ connected, lastConnectedAt }, (isoDate) => isoDate.slice(0, 10));

  it("says when a device last connected, unless it is connected now", () => {
    expect(label(true, "2026-01-02T03:04:05.000Z")).toBe("Connected");
    expect(label(false, "2026-01-02T03:04:05.000Z")).toBe("Last connected at 2026-01-02");
    expect(label(false, null)).toBe("Not connected yet.");
  });
});

describe("workspaceDeviceRows", () => {
  const client = (id: string, lastConnectedAt: string | null, live?: "current" | "connected") => ({
    sessionId: AuthSessionId.make(id),
    label: "Phone",
    current: live === "current",
    bound: true,
    role: "owner" as const,
    expiresAt: "2026-02-01T00:00:00.000Z",
    device: { deviceType: "mobile" as const, connected: live !== undefined, lastConnectedAt },
  });

  it("puts live devices first and abandoned pairings last", () => {
    const rows = workspaceDeviceRows([
      client("never", null),
      client("old", "2026-01-01T00:00:00.000Z"),
      client("recent", "2026-01-05T00:00:00.000Z"),
      client("live", "2026-01-02T00:00:00.000Z", "connected"),
      client("this", "2026-01-01T00:00:00.000Z", "current"),
    ]);
    expect(rows.map((row) => row.sessionId)).toEqual(["this", "live", "recent", "old", "never"]);
  });
});
