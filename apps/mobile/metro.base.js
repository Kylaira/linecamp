const path = require("node:path");
const { getDefaultConfig } = require("expo/metro-config");
const { withUniwindConfig } = require("uniwind/metro");
const extraThemes = require("./generated-uniwind-theme-names.json");

/** @type {import("expo/metro-config").MetroConfig} */
const config = getDefaultConfig(__dirname);
const workspaceRoot = path.resolve(__dirname, "../..");
const generatedLicenseModuleRoot = path.join(__dirname, ".generated", "third-party-licenses");
const escapedWorkspaceRoot = workspaceRoot.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const generatedDeviceStreamRoot = path.join(__dirname, ".generated", "device-stream");
const generatedPreviewStreamRoot = path.join(__dirname, ".generated", "preview-stream");
const generatedBuildInfoRoot = path.join(__dirname, ".generated", "build-info");

// LineCamp has no account sign-in and sends no reports, so these packages stay out of the app:
// their native code is excluded in package.json (`expo.autolinking`), and without it the real
// JavaScript would fail at launch. Their privacy manifests would also declare collected data.
const leftOutModules = {
  "@clerk/expo": "clerk.tsx",
  "@clerk/expo/native-components": "clerk.tsx",
  "@clerk/expo/resource-cache": "clerk.tsx",
  "@clerk/expo/token-cache": "clerk.tsx",
  "expo-observe": "observe.ts",
};

const resolveUpstream = config.resolver?.resolveRequest;

config.watchFolders = [...new Set([...(config.watchFolders ?? []), workspaceRoot])];
config.resolver = {
  ...config.resolver,
  blockList: [
    ...(Array.isArray(config.resolver?.blockList)
      ? config.resolver.blockList
      : config.resolver?.blockList
        ? [config.resolver.blockList]
        : []),
    new RegExp(`${escapedWorkspaceRoot}[/\\\\]\\.linecamp[/\\\\].*`),
  ],
  extraNodeModules: {
    ...config.resolver?.extraNodeModules,
    "@linecamp/mobile-third-party-licenses": generatedLicenseModuleRoot,
    "@linecamp/mobile-device-stream": generatedDeviceStreamRoot,
    "@linecamp/mobile-preview-stream": generatedPreviewStreamRoot,
    "@linecamp/mobile-build-info": generatedBuildInfoRoot,
  },
  resolveRequest: (context, moduleName, platform) =>
    Object.hasOwn(leftOutModules, moduleName)
      ? {
          type: "sourceFile",
          filePath: path.join(__dirname, "src", "left-out", leftOutModules[moduleName]),
        }
      : (resolveUpstream ?? context.resolveRequest)(context, moduleName, platform),
};

// Load a module where it is first used, so a launch evaluates what Home needs and no other screen.
// What acts when it loads needs a bare import (`import "./x"`) in a file that imports nothing else
// from it, or Metro joins the two. Packages load as before: some depend on it, and a lookup at each
// use slows Effect's hot loops by 40%.
const installedPackages = `${path.sep}node_modules${path.sep}`;
const { getTransformOptions } = config.transformer;
config.transformer = {
  ...config.transformer,
  getTransformOptions: async (...args) => {
    const options = await getTransformOptions(...args);
    return {
      ...options,
      transform: {
        ...options.transform,
        // Metro only asks whether a file's path is in the list.
        inlineRequires: {
          blockList: new Proxy({}, { has: (_list, file) => file.includes(installedPackages) }),
        },
      },
    };
  },
};

module.exports = withUniwindConfig(config, {
  cssEntryFile: "./global.css",
  extraThemes,
  polyfills: { rem: 14 },
});
