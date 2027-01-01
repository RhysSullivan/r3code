import { iOS, type HybridObject } from "nitro-core";

export * from "#nitro/T3Updates";

/**
 * Over-the-air updates of the app's JavaScript. `Core/` decides which one runs, checks its signature and
 * drops one that can't start. An update applies when the runtime restarts, so JavaScript says when.
 */
@iOS({ language: "swift", implementation: { className: "HybridT3Updates" } })
export declare class T3Updates extends HybridObject {
  public constructor();

  /** Whether this build takes updates. A Debug build and one without build info don't. */
  isEnabled(): boolean;

  /** When the update that runs was made, as an ISO date, or `undefined` for the built-in JavaScript. */
  runningSince(): string | undefined;

  /** The commit the running update was built from, or `undefined` for the built-in JavaScript. */
  runningCommit(): string | undefined;

  /** Whether the server has an update for this app. */
  check(): Promise<boolean>;

  /** Fetches it and makes it the next one to run. Whether one is waiting now. */
  fetch(): Promise<boolean>;

  /** Starts the JavaScript anew, with the newest update. */
  restart(): void;

  /** How often {@linkcode restart} ran in this process. */
  restartCount(): number;

  /** Text that outlives {@linkcode restart}, but not the process. */
  readHandoff(): string | undefined;
  writeHandoff(text: string | undefined): void;

  /** Whether something covers the app: a sheet, an alert, a picker, a sign-in. */
  isPresenting(): boolean;

  /** Whether the keyboard writes into a field. */
  isTyping(): boolean;

  /** The first screen is up. An update that never says so is dropped at the next start. */
  markDrawn(): void;

  /** The app can't show itself. An unproven update makes room for the one before it right away. */
  markFailed(): void;
}
