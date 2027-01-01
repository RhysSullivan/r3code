import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { Linking } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { isExternalLink, openExternalLink } from "./openExternalUrl";

vi.mock("react-native", () => ({
  Linking: { openURL: vi.fn() },
}));

const openURL = vi.mocked(Linking.openURL);

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("openExternalLink", () => {
  it("keeps provider sign-in URLs unchanged and out of failure logs", async () => {
    const url =
      "https://accounts.google.com/o/oauth2/v2/auth?state=private-state&code_challenge=private-challenge&redirect_uri=http%3A%2F%2F127.0.0.1%3A43123%2F";
    openURL.mockRejectedValue(new Error(`Cannot open ${url}`));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);

    await expect(openExternalLink(url, "provider-auth")).resolves.toBe(false);

    expect(openURL).toHaveBeenCalledWith(url);
    const diagnostics = JSON.stringify(consoleError.mock.calls);
    expect(diagnostics).toContain("accounts.google.com");
    expect(diagnostics).not.toContain("private-state");
    expect(diagnostics).not.toContain("private-challenge");
    expect(diagnostics).not.toContain("43123");
  });

  it("opens only web, mail and phone links", async () => {
    openURL.mockResolvedValue(undefined);
    for (const url of [
      "https://example.com/a",
      "HTTP://example.com",
      "mailto:a@example.com",
      "tel:+15550100",
    ]) {
      await expect(openExternalLink(url, "pull-request")).resolves.toBe(true);
    }
    for (const url of [
      "otherapp://open",
      "intent://x#Intent;end",
      "javascript:alert(1)",
      "file:///etc/passwd",
      "data:text/html,<script>alert(1)</script>",
      "/owner/repo",
      "//example.com",
    ]) {
      await expect(openExternalLink(url, "pull-request")).resolves.toBe(false);
    }
    expect(openURL).toHaveBeenCalledTimes(4);
  });

  it("refuses empty, broken and whitespace-only addresses", async () => {
    openURL.mockResolvedValue(undefined);
    for (const url of [
      "",
      "   ",
      "not a url",
      "https://",
      "http://[invalid",
      "https://exa mple.com",
      "https:example.com",
      "http:/example.com",
      "mailto:",
      "tel:",
      " java\nscript:alert(1)",
    ]) {
      await expect(openExternalLink(url)).resolves.toBe(false);
    }
    expect(openURL).not.toHaveBeenCalled();
  });

  it("trims surrounding spaces and keeps the address's own spaces intact", async () => {
    openURL.mockResolvedValue(undefined);
    await expect(openExternalLink("  https://example.com/a  ")).resolves.toBe(true);
    expect(openURL).toHaveBeenLastCalledWith("https://example.com/a");

    await expect(openExternalLink("https://example.com/a path")).resolves.toBe(true);
    expect(openURL).toHaveBeenLastCalledWith("https://example.com/a path");
  });

  it("opens a very long address without cutting it", async () => {
    openURL.mockResolvedValue(undefined);
    const url = `https://example.com/${"a".repeat(100_000)}?x=1#y`;
    await expect(openExternalLink(url)).resolves.toBe(true);
    expect(openURL).toHaveBeenCalledWith(url);
  });

  it("reports the scheme without leaking the address when the OS refuses to open", async () => {
    openURL.mockRejectedValue(new Error("no handler"));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(openExternalLink("mailto:private@example.com", "secret-request")).resolves.toBe(
      false,
    );
    expect(consoleError).toHaveBeenCalledWith(
      "Failed to open secret-request URL with the mailto scheme.",
      expect.objectContaining({ scheme: "mailto", host: undefined }),
    );
    expect(JSON.stringify(consoleError.mock.calls)).not.toContain("private@example.com");
  });

  it("agrees with isExternalLink about what may leave the app", () => {
    for (const url of ["https://example.com", "http://x.test", "mailto:a@b.co", "tel:+1"]) {
      expect(isExternalLink(url)).toBe(true);
    }
    for (const url of ["", "javascript:void(0)", "t3-thread://x", "intent://x", "ftp://x"]) {
      expect(isExternalLink(url)).toBe(false);
    }
  });
});

describe("no in-app browser in the phone app", () => {
  const sourceRoot = NodePath.join(__dirname, "..");
  const forbidden = [
    /expo-web-browser/,
    /\bWebBrowser\b/,
    /\bopenBrowserAsync\b/,
    /\bopenAuthSessionAsync\b/,
    /\bSFSafariViewController\b/,
    /\bSafariView\b/,
    /\bASWebAuthenticationSession\b/,
  ];

  function sourceFiles(dir: string, out: string[] = []): string[] {
    for (const entry of NodeFS.readdirSync(dir, { withFileTypes: true })) {
      const filePath = NodePath.join(dir, entry.name);
      if (entry.isDirectory()) sourceFiles(filePath, out);
      else if (/\.(?:[cm]?[jt]sx?)$/.test(entry.name) && !/\.(?:test|spec)\./.test(entry.name)) {
        out.push(filePath);
      }
    }
    return out;
  }

  it("never imports or calls an in-app browser", () => {
    const offenders = sourceFiles(sourceRoot).flatMap((file) => {
      const source = NodeFS.readFileSync(file, "utf8");
      const hits = forbidden.filter((pattern) => pattern.test(source));
      return hits.length > 0 ? [`${NodePath.relative(sourceRoot, file)}: ${hits.join(", ")}`] : [];
    });
    expect(offenders).toEqual([]);
  });

  it("opens external links only through openExternalLink", () => {
    const allowed = new Set([
      NodePath.join(sourceRoot, "lib", "openExternalUrl.ts"),
      // The Android usage widget reopens this app through its own scheme.
      NodePath.join(sourceRoot, "widgets", "publishSubscriptionUsage.android.ts"),
      // The dev-only behavior probe opens this app's own test scheme.
      NodePath.join(sourceRoot, "features", "development", "behavior-probe.ts"),
    ]);
    const offenders = sourceFiles(sourceRoot).filter(
      (file) =>
        !allowed.has(file) && /\bLinking\.openURL\(/.test(NodeFS.readFileSync(file, "utf8")),
    );
    expect(offenders.map((file) => NodePath.relative(sourceRoot, file))).toEqual([]);
  });
});
