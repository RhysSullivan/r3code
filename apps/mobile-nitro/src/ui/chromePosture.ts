import { useSyncExternalStore } from "react";
import { Platform } from "nitro-ui-core";

import {
  type IOSChromePosture,
  isDuoUnfoldedPosture,
  parseIOSChromePosture,
  usesLargeIOSComposerControls,
} from "./chromePosture.logic.ts";
import { getChromePosture, setOnChromePostureChanged } from "./uikit.ts";

export { isDuoUnfoldedPosture, usesLargeIOSComposerControls };

const listeners = new Set<() => void>();
let currentPosture: IOSChromePosture | null = null;
let subscribedNative = false;

/** As it is right now, for what happens while the phone turns or folds. */
export function readIOSChromePosture(): IOSChromePosture {
  if (Platform.OS !== "ios") return "phone";
  try {
    return parseIOSChromePosture(getChromePosture());
  } catch {
    return "phone";
  }
}

function getSnapshot(): IOSChromePosture {
  if (currentPosture === null) {
    currentPosture = readIOSChromePosture();
  }
  return currentPosture;
}

function ensureNativeSubscription(): void {
  if (subscribedNative || Platform.OS !== "ios") return;
  subscribedNative = true;
  try {
    setOnChromePostureChanged((raw) => {
      const next = parseIOSChromePosture(raw);
      if (next === currentPosture) return;
      currentPosture = next;
      for (const listener of listeners) listener();
    });
  } catch {
    // Non-fatal on stub runtimes.
  }
}

function subscribe(listener: () => void): () => void {
  ensureNativeSubscription();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useIOSChromePosture(): IOSChromePosture {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
