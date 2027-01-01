import { DEFAULT_HOSTED_APP_URL } from "@t3tools/shared/connectAuth";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import appleAppSiteAssociation from "../web/public/.well-known/apple-app-site-association.json";
import assetLinks from "../web/public/.well-known/assetlinks.json";

// Keep config parsing independent of local env files and build credentials.
vi.mock("../../scripts/lib/public-config.ts", () => ({
  loadRepoEnv: () => ({
    APP_VARIANT: process.env.APP_VARIANT,
    T3CODE_RELAY_URL: "https://relay.example.com",
    EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: "example",
    T3CODE_PERSONAL_PAIRING: "test-config",
    T3CODE_PERSONAL_UPDATES_URL: process.env.T3CODE_PERSONAL_UPDATES_URL ?? "",
    T3CODE_MOBILE_BUNDLE_ID: process.env.T3CODE_MOBILE_BUNDLE_ID ?? "",
    T3CODE_IOS_TEAM_ID: process.env.T3CODE_IOS_TEAM_ID ?? "",
  }),
}));

beforeEach(() => {
  vi.stubEnv("T3CODE_PERSONAL_UPDATES_URL", "");
  vi.stubEnv("T3CODE_MOBILE_BUNDLE_ID", "");
  vi.stubEnv("T3CODE_IOS_TEAM_ID", "");
});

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
  [undefined, "com.t3tools.t3code"],
  ["production", "com.t3tools.t3code"],
])("keeps the iOS and Android identifiers for APP_VARIANT=%j", async (value, identifier) => {
  const config = await loadConfig(value);
  expect(config.extra?.personalPairing).toBeUndefined();
  expect(config.extra?.relay.url).toBe("https://relay.example.com");
  expect(config.ios?.bundleIdentifier).toBe(identifier);
  expect(config.android?.package).toBe(identifier);
  // Copied thread links open this app only while app.t3.codes lists it.
  const host = new URL(DEFAULT_HOSTED_APP_URL).host;
  expect(config.ios?.associatedDomains).toContain(`applinks:${host}`);
  expect(appleAppSiteAssociation.applinks.details[0]?.appIDs).toContain(
    `${config.ios?.appleTeamId}.${identifier}`,
  );
  expect(config.android?.intentFilters?.[0]?.data).toEqual([
    { scheme: "https", host, pathPrefix: "/threads/" },
  ]);
  expect(assetLinks.map((link) => link.target.package_name)).toContain(identifier);
});

it("isolates a fork's signed app, extensions, links and updates", async () => {
  const id = "com.example.t3";
  vi.stubEnv("T3CODE_MOBILE_BUNDLE_ID", id);
  vi.stubEnv("T3CODE_IOS_TEAM_ID", "EXAMPLE123");
  vi.stubEnv("T3CODE_PERSONAL_UPDATES_URL", "off");
  const config = await loadConfig("development");
  expect(config.ios?.bundleIdentifier).toBe(id);
  expect(config.android?.package).toBe(id);
  expect(config.ios?.appleTeamId).toBe("EXAMPLE123");
  expect(config.ios?.entitlements?.["keychain-access-groups"]).toEqual([
    "$(AppIdentifierPrefix)com.example.t3",
  ]);
  expect(config.scheme).toBe(id);
  expect(config.extra?.personalPairing).toBe("test-config");
  expect(config.extra?.relay.url).toBeNull();
  expect(config.extra?.clerk.publishableKey).toBeNull();
  expect(config.extra?.eas.observe.endpointUrl).toBe("https://observe.invalid");
  expect(config.ios?.associatedDomains).toBeUndefined();
  expect(config.android?.intentFilters).toBeUndefined();
  expect(config.updates).toEqual({ enabled: false });
  expect(config.owner).toBeUndefined();
  expect(config.extra?.eas?.projectId).toBeUndefined();
  expect(config.plugins).toContainEqual([
    "expo-widgets",
    expect.objectContaining({
      bundleIdentifier: id + ".widgets",
      groupIdentifier: "group." + id,
    }),
  ]);
  expect(config.plugins).toContainEqual([
    "expo-sharing",
    expect.objectContaining({
      ios: expect.objectContaining({
        extensionBundleIdentifier: id + ".sharing",
        appGroupId: "group." + id,
      }),
    }),
  ]);
});

it("rejects a fork bundle without an explicit Apple team", async () => {
  vi.stubEnv("T3CODE_MOBILE_BUNDLE_ID", "com.example.t3");
  vi.stubEnv("T3CODE_IOS_TEAM_ID", "");
  await expect(loadConfig("development")).rejects.toThrow(/T3CODE_IOS_TEAM_ID/);
});

it("only opts a signed fork into signed updates on its private channel", async () => {
  vi.stubEnv("T3CODE_MOBILE_BUNDLE_ID", "com.example.t3");
  vi.stubEnv("T3CODE_IOS_TEAM_ID", "EXAMPLE123");
  await expect(loadConfig("development")).rejects.toThrow(/T3CODE_PERSONAL_UPDATES_URL/);
  vi.stubEnv("T3CODE_PERSONAL_UPDATES_URL", "https://public.example/manifest");
  await expect(loadConfig("development")).rejects.toThrow(/tailnet/);
  const url = "https://updates.test.ts.net:4443/manifest";
  vi.stubEnv("T3CODE_PERSONAL_UPDATES_URL", url);
  const config = await loadConfig("development");
  expect(config.runtimeVersion).toBe(`t3-personal-ios-${config.ios?.buildNumber}`);
  expect(config.updates).toMatchObject({
    enabled: true,
    url,
    codeSigningCertificate: "./personal-update.crt",
    codeSigningMetadata: { keyid: "root", alg: "rsa-v1_5-sha256" },
  });
});
