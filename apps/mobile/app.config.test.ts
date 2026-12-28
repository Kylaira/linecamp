import * as NodeFS from "node:fs";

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
    ...(process.env.LINECAMP_HOSTED_APP_URL
      ? { LINECAMP_HOSTED_APP_URL: process.env.LINECAMP_HOSTED_APP_URL }
      : {}),
    ...(process.env.EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY
      ? { EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: process.env.EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY }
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
});

it("claims web domains only for services that are set", async () => {
  const bare = await loadConfig(undefined);
  expect(bare.ios).not.toHaveProperty("associatedDomains");
  expect(bare.android?.intentFilters).toEqual([]);

  vi.stubEnv("LINECAMP_HOSTED_APP_URL", "https://app.example.com");
  vi.stubEnv("EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY", `pk_test_${btoa("clerk.example.com$")}`);
  const own = await loadConfig(undefined);
  expect(own.ios?.associatedDomains).toEqual([
    "applinks:clerk.example.com",
    "webcredentials:clerk.example.com",
    "applinks:app.example.com",
  ]);
  expect(own.android?.intentFilters?.[0]?.data).toEqual([
    { scheme: "https", host: "app.example.com", pathPrefix: "/threads/" },
  ]);
});

it("leaves the sign-in and reporting packages out of the native app", async () => {
  const bare = await loadConfig(undefined);
  const plugins = bare.plugins?.map((plugin) => (Array.isArray(plugin) ? plugin[0] : plugin));
  expect(plugins).not.toContain("@clerk/expo");
  expect(bare.extra?.eas).not.toHaveProperty("observe");
  const { expo } = JSON.parse(
    NodeFS.readFileSync(new URL("./package.json", import.meta.url), "utf8"),
  );
  for (const excluded of [expo.autolinking.exclude, expo.autolinking.ios.exclude])
    expect(excluded).toEqual(
      expect.arrayContaining(["@clerk/expo-native-components", "expo-observe", "expo-app-metrics"]),
    );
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
