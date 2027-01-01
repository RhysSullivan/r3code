// Looks for the package exactly as loadSpeech.raw.mjs does.
import * as NodeModule from "node:module";

const SUPPORTED_PLATFORMS = new Set([
  "darwin-arm64",
  "darwin-x64",
  "win32-x64",
  "linux-x64",
  "linux-arm64",
]);

export function isSpeechPlatformSupported(
  platform: string,
  architecture: string,
  libc: "gnu" | "musl" | undefined,
): boolean {
  return (
    (platform !== "linux" || libc === "gnu") &&
    SUPPORTED_PLATFORMS.has(`${platform}-${architecture}`)
  );
}

/** A build can leave the native package out, and then has no dictation of its own to offer. */
export function hasSpeechPackage(name = "transcribe-cpp"): boolean {
  try {
    return NodeModule.findPackageJSON(name, import.meta.url) !== undefined;
  } catch {
    return false;
  }
}
