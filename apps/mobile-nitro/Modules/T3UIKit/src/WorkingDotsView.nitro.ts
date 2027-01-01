import { Android, iOS } from "nitro-core";
import type { View } from "nitro-ui-renderer/hybrids";

export * from "#nitro/WorkingDotsView";

/**
 * apps/mobile's WorkingDots: four 4 pt dots that light up one after the other, 220 ms each. They
 * move only on screen, in the foreground and without Reduce Motion. A thread can work for hours,
 * so on iOS Core Animation moves them and the app itself does nothing meanwhile.
 */
@iOS({ language: "swift", implementation: { className: "HybridWorkingDotsView" } })
@Android({ language: "kotlin", implementation: { className: "HybridWorkingDotsView" } })
export declare class WorkingDotsView extends View {
  public constructor();
  /** A CSS color. */
  color: string;
}
