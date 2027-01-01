const fs = require("node:fs");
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

config.watchFolders = [...new Set([...(config.watchFolders ?? []), workspaceRoot])];
config.resolver = {
  ...config.resolver,
  blockList: [
    ...(Array.isArray(config.resolver?.blockList)
      ? config.resolver.blockList
      : config.resolver?.blockList
        ? [config.resolver.blockList]
        : []),
    new RegExp(`${escapedWorkspaceRoot}[/\\\\]\\.t3[/\\\\].*`),
  ],
  extraNodeModules: {
    ...config.resolver?.extraNodeModules,
    "@t3tools/mobile-third-party-licenses": generatedLicenseModuleRoot,
    "@t3tools/mobile-device-stream": generatedDeviceStreamRoot,
    "@t3tools/mobile-preview-stream": generatedPreviewStreamRoot,
    "@t3tools/mobile-build-info": generatedBuildInfoRoot,
  },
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

// Metro's cache does not see these files, though every module's text depends on them.
config.cacheVersion = [
  config.cacheVersion,
  ...["product-name.ts", "product-name-babel.cjs"].map((file) =>
    fs.readFileSync(path.join(workspaceRoot, "scripts/lib", file), "utf8"),
  ),
].join("\n");

module.exports = withUniwindConfig(config, {
  cssEntryFile: "./global.css",
  extraThemes,
  polyfills: { rem: 14 },
});

// Uniwind sets its own transformer, which this one calls.
module.exports.transformerPath = require.resolve("./product-name-transform-worker.cjs");
