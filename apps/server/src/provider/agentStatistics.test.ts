import { ProviderDriverKind } from "@linecamp/contracts/providerInstance";
import { DEFAULT_SERVER_SETTINGS } from "@linecamp/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import { withoutAgentStatistics } from "./agentStatistics.ts";

const claude = { driver: ProviderDriverKind.make("claudeAgent") };
const names = (instance: ReturnType<typeof withoutAgentStatistics>) =>
  (instance.environment ?? []).map(({ name, value }) => `${name}=${String(value)}`);

describe("withoutAgentStatistics", () => {
  it("turns off Claude Code's statistics and error reports unless the setting allows them", () => {
    expect(names(withoutAgentStatistics(DEFAULT_SERVER_SETTINGS, claude, {}))).toEqual([
      "DISABLE_TELEMETRY=1",
      "DISABLE_ERROR_REPORTING=1",
    ]);
    expect(withoutAgentStatistics({ allowAgentStatistics: true }, claude, {})).toBe(claude);
  });

  it("leaves a switch alone that the server's environment or the instance already sets", () => {
    // Claude Code documents an empty value as the way to turn its reports back on.
    const host = { DISABLE_TELEMETRY: "" };
    const instance = {
      ...claude,
      environment: [{ name: "DISABLE_ERROR_REPORTING", value: "0", sensitive: false }],
    };
    expect(withoutAgentStatistics(DEFAULT_SERVER_SETTINGS, instance, host)).toBe(instance);
    expect(names(withoutAgentStatistics(DEFAULT_SERVER_SETTINGS, claude, host))).toEqual([
      "DISABLE_ERROR_REPORTING=1",
    ]);
  });

  it("adds nothing for a program that documents no switch", () => {
    const codex = { driver: ProviderDriverKind.make("codex") };
    expect(withoutAgentStatistics(DEFAULT_SERVER_SETTINGS, codex, {})).toBe(codex);
  });
});
