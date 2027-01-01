import type { ViewController } from "nitro-ui-renderer";

import { readOpenScreen } from "../../navigation/rootNavigation.ts";
import { currentAppState } from "../../platform/deviceSignals.ts";
import { readIOSChromePosture } from "../../ui/chromePosture.ts";
import { nativeUpdates } from "./nativeUpdates.ts";
import { rootController } from "./rootWindow.ts";
import { tellServer } from "./serverReport.ts";
import { start } from "./start.ts";

const LOOKS_AFTER_MS = [500, 4000];

const begunAt = performance.now();
let screen: ViewController | undefined;
let frames = 0;

/** The page that came up first. */
export function noteFirstScreen(controller: ViewController): void {
  if (screen !== undefined) return;
  screen = controller;
  const count = () => {
    frames += 1;
    if (frames < 240) requestAnimationFrame(count);
  };
  requestAnimationFrame(count);
}

/**
 * Sizes and counts of what is on the display after this start, and no names of anything. What covers the app from the
 * outside doesn't show in them: nothing in the app can see that.
 */
export function reportStart(): void {
  const updates = nativeUpdates();
  if (updates === null || !updates.isEnabled()) return;
  const mountedAt = Math.round(performance.now() - begunAt);
  for (const after of LOOKS_AFTER_MS) {
    setTimeout(() => {
      try {
        const root = rootController();
        tellServer({
          runs: updates.runningCommit(),
          restarts: start.restarts,
          nativeRestarts: updates.restartCount(),
          look: after,
          mounted: mountedAt,
          state: currentAppState(),
          posture: readIOSChromePosture(),
          root: root && describe(root),
          page: readOpenScreen()?.name,
          screen: screen && describe(screen),
          frames,
        });
      } catch {
        // Only a report. Nothing may depend on it.
      }
    }, after);
  }
}

function describe(controller: ViewController): string {
  const { view } = controller;
  const own = view.getFrame();
  const there = view.getFrameInWindow();
  const { top, bottom } = view.safeAreaInsets;
  const numbers = [own.width, own.height, there.x, there.y, there.width, there.height, top, bottom];
  return `${numbers.map(Math.round).join(",")},o${view.opacity}`;
}
