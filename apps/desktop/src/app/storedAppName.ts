import type { DesktopAppBranding } from "@t3tools/contracts/ipc";

/**
 * What Electron calls the app internally. The Mac keychain entry that encrypts saved sign-ins is
 * found by it, so it keeps this name whatever the app shows.
 */
export const storedAppName = (stageLabel: DesktopAppBranding["stageLabel"]): string =>
  `T3 Code ${stageLabel}`;
