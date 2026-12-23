import { DEFAULT_HOSTED_APP_URL } from "@linecamp/shared/connectAuth";
import { afterEach, expect, it, vi } from "vite-plus/test";

// Keep config parsing independent of local env files and build credentials.
vi.mock("../../scripts/lib/public-config.ts", () => ({
  loadRepoEnv: () => ({
    APP_VARIANT: process.env.APP_VARIANT,
    // The config copies these onto process.env, which would turn an unset one into "undefined".
    ...(process.env.LINECAMP_EXPO_PROJECT_ID
      ? { LINECAMP_EXPO_PROJECT_ID: process.env.LINECAMP_EXPO_PROJECT_ID }
      : {}),
    ...(process.env.LINECAMP_IOS_TEAM_ID
      ? { LINECAMP_IOS_TEAM_ID: process.env.LINECAMP_IOS_TEAM_ID }
      : {}),
  }),
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

async function loadConfig(variant: string | undefined) {
  vi.resetModules();
  vi.stubEnv("APP_VARIANT", variant);
  return (await import("./app.config.ts")).default;
}

it.each(["prod"])("rejects APP_VARIANT=%j before selecting production IDs", async (value) => {
  await expect(loadConfig(value)).rejects.toThrow(
    "APP_VARIANT must be development, preview, or production.",
  );
});

it.each([
  [undefined, "com.kylaira.linecamp"],
  ["production", "com.kylaira.linecamp"],
])("keeps the iOS and Android identifiers for APP_VARIANT=%j", async (value, identifier) => {
  const config = await loadConfig(value);
  expect(config.ios?.bundleIdentifier).toBe(identifier);
  expect(config.android?.package).toBe(identifier);
  const host = new URL(DEFAULT_HOSTED_APP_URL).host;
  expect(config.ios?.associatedDomains).toContain(`applinks:${host}`);
  expect(config.android?.intentFilters?.[0]?.data).toEqual([
    { scheme: "https", host, pathPrefix: "/threads/" },
  ]);
});

it("contacts no Expo project and names no Apple team until they are set", async () => {
  const bare = await loadConfig(undefined);
  expect(bare.updates?.enabled).toBe(false);
  expect(bare.updates?.url).toBeUndefined();
  expect(bare.extra?.eas).not.toHaveProperty("projectId");
  expect(bare.ios?.appleTeamId).toBeUndefined();

  vi.stubEnv("LINECAMP_EXPO_PROJECT_ID", "my-project");
  vi.stubEnv("LINECAMP_IOS_TEAM_ID", "MYTEAM1234");
  const own = await loadConfig(undefined);
  expect(own.updates).toMatchObject({ enabled: true, url: "https://u.expo.dev/my-project" });
  expect(own.extra?.eas).toMatchObject({ projectId: "my-project" });
  expect(own.ios?.appleTeamId).toBe("MYTEAM1234");
});
