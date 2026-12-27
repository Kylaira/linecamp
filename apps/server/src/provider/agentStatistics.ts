import type {
  ProviderInstanceConfig,
  ProviderInstanceEnvironmentVariable,
} from "@linecamp/contracts/providerInstance";
import type { ServerSettings } from "@linecamp/contracts/settings";

/**
 * The environment switches an agent program documents for the usage statistics and error reports
 * it sends its maker. A program not listed here documents no such variable. Claude Code reads only
 * whether each is set, so `0` and `false` turn its reports off too.
 */
const STATISTICS_SWITCHES: Readonly<Record<string, ReadonlyArray<string>>> = {
  claudeAgent: ["DISABLE_TELEMETRY", "DISABLE_ERROR_REPORTING"],
};

/**
 * Adds the switches to an instance's own variables, which every launch of its program reads. A
 * name the server's environment or the instance already carries is the user's choice and is left
 * alone, whatever its value.
 */
export const withoutAgentStatistics = (
  settings: Pick<ServerSettings, "allowAgentStatistics">,
  instance: ProviderInstanceConfig,
  hostEnvironment: NodeJS.ProcessEnv,
): ProviderInstanceConfig => {
  if (settings.allowAgentStatistics) return instance;
  const own = new Set((instance.environment ?? []).map((variable) => variable.name));
  const switches = (STATISTICS_SWITCHES[instance.driver] ?? [])
    .filter((name) => hostEnvironment[name] === undefined && !own.has(name))
    .map((name): ProviderInstanceEnvironmentVariable => ({ name, value: "1", sensitive: false }));
  return switches.length === 0
    ? instance
    : { ...instance, environment: [...switches, ...(instance.environment ?? [])] };
};
