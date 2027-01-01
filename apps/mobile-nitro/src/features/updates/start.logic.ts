import type { NativeUpdates } from "./nativeUpdates.ts";

// Every update has to get a screen up, or make room by itself: it starts once more, and after that the one before it
// runs. The native side has the same rule, for code that is too broken to get here and with a limit of 20 seconds. But
// a restart of its own covers the app in builds 9 and 10 (see `nativeUpdates.ts`), so this one has to come first.

/**
 * Seconds that a start may go without a screen, and the second one of the same update, which could just be slow. After 8
 * the native side drops an update if the app is left.
 */
const PATIENCE = 6;
const SECOND_PATIENCE = 7;
/** The same on the clock, for code so busy that it misses seconds. The native side waits for 20. */
const PATIENCE_MS = 12_000;
/** Seconds that the first screen has to stay before the app counts as started. */
const SETTLED_AFTER = 10;
/** After this many, the native side too has seen that the update works. Like it, this counts anew whenever the app becomes active. */
const PROVEN_AFTER = 13;
/** So long without a frame, an app in the background is not on its way back. Soon after, iOS may stop it. */
const AWAY_MS = 150;
/** For an app that a frame or a late timer showed to be on its way back, to get there. */
const RETURN_MS = 1000;
const TRIES = 2;
/** For the report to leave the phone before its runtime ends, and at most for what is still under way. */
const REPORT_TIME_MS = 300;
const LAST_TIME_MS = 2000;
const LAST_BUILD_THAT_COVERS = 10;

/** An update that came up without a screen. */
interface FailedStart {
  /** When that update was made, which names it. Nothing for the code that the app was built with. */
  readonly update?: string;
  readonly times: number;
  readonly why: string;
}

/** What one start tells the next one in the same process. */
interface Note {
  readonly restarts: number;
  readonly failed?: FailedStart;
  readonly page?: string;
}

/** What a start needs of the phone. */
export interface StartHost {
  /** Nothing where the app was built without them. */
  readonly updates: NativeUpdates | null;
  readonly build: number;
  readonly appState: () => string;
  readonly onAppState: (listener: (state: string) => void) => void;
  readonly closeWindow: () => void;
  readonly reloadRuntime: () => void;
  /** Calls back with the next frame, which only comes while the app is on the display. */
  readonly onNextFrame: (listener: () => void) => void;
  readonly endProcess: () => void;
  readonly tellServer: (facts: Readonly<Record<string, unknown>>) => Promise<unknown>;
}

export interface Start {
  /** How often the JavaScript started anew in this process. */
  readonly restarts: number;
  /** What the last start left for `restart`. */
  readonly page: string | undefined;
  /** Starts the JavaScript anew, with the newest update that works. `page` is for that start. */
  readonly restart: (page?: string) => void;
  /** The first screen is on the display. */
  readonly succeeded: () => void;
  /** The app can't show itself. Later than right after its start, that is no fault of an update. */
  readonly failed: (why: unknown) => void;
  /** What a start that fails has to save. Its screen can have been there for some seconds, with somebody typing. */
  readonly saveFirst: (save: () => Promise<unknown>) => void;
}

function readNote(updates: NativeUpdates | null): Note {
  try {
    const note = JSON.parse(updates?.readHandoff() ?? "null") as Partial<Note> | null;
    // Updates from before this note left a page alone, in another form.
    if (typeof note?.restarts === "number") return { ...note, restarts: note.restarts };
  } catch {
    // Somebody else's text says nothing about this start.
  }
  return { restarts: 0 };
}

function describe(cause: unknown): string {
  try {
    // By whole characters: half of one doesn't fit into an address.
    return [...String(cause)].slice(0, 200).join("");
  } catch {
    return "an error without a text";
  }
}

/** To call before anything else of an update runs. It throws if this update has failed to start before. */
export function beginStart(host: StartHost): Start {
  const { updates } = host;
  const note = readNote(updates);
  const update = updates?.runningSince();
  let isDrawn = false;
  // Without updates, nothing here could help a start that fails.
  let isOver = updates?.isEnabled() !== true;
  let isLeaving = false;
  /** An error that came up in the background. */
  let unseen: { readonly why: string } | undefined;
  const isAway = () => host.appState() === "background";
  /** Seconds in the foreground, and when they began. Control Center above the app is no reason to stop counting. */
  let seconds = 0;
  let since = Date.now();

  if (update !== undefined && note.failed?.update === update && note.failed.times >= TRIES) {
    // An update whose code ends with an error is dropped for good, and the one before it starts in its place, in this
    // very turn and with the same note. Nothing else here can choose an older one.
    throw new Error(`This update did not start: ${note.failed.why}`);
  }
  updates?.writeHandoff(undefined);

  const report = async (failed: FailedStart, gaveUp = failed.times >= TRIES) => {
    try {
      await host.tellServer({
        failed: failed.update ?? "built in",
        times: failed.times,
        gaveUp,
        why: failed.why,
        runs: updates?.runningCommit(),
      });
    } catch {
      // The way back matters more.
    }
  };
  // Once more, because the first report may not have left the phone.
  if (note.failed !== undefined) void report(note.failed);

  // The code that builds 9 and 10 were built with still starts an update the native way, which covers the app until its
  // process ends. So it ends: in the background, or once the update is proven, because before that the native side holds
  // it against the update. That is right for one that fails. It never restarts in place: the built-in code may be next,
  // which knows nothing of this.
  const isCovered = (updates?.restartCount() ?? 0) > 0 && host.build <= LAST_BUILD_THAT_COVERS;

  const tick = () => {
    if (isAway()) return;
    // The native side doesn't count behind Control Center. Ending before it is through counts against the update.
    if (isCovered && isDrawn && host.appState() !== "active") return;
    seconds += 1;
    if (!isDrawn) {
      const patience = timesFailed() === 0 ? PATIENCE : SECOND_PATIENCE;
      if (seconds >= patience || Date.now() - since >= PATIENCE_MS) {
        giveUp(`no screen after ${seconds} s`);
      }
    } else if (isCovered) {
      if (seconds >= PROVEN_AFTER) host.endProcess();
    } else if (seconds >= SETTLED_AFTER) finish();
  };
  const clock = isOver ? undefined : setInterval(tick, 1000);
  if (!isOver) {
    // An app that ends while it comes back loses its unproven update. The state only says so once the app is there, some
    // tenths of a second later, but the first frame comes at once. Nothing in these builds tells it sooner than that.
    const endOnceAway = (afterMs = AWAY_MS) => {
      const begun = Date.now();
      let isShown = false;
      host.onNextFrame(() => {
        isShown = true;
      });
      setTimeout(() => {
        if (!isAway()) return;
        // Late: iOS had stopped the app, and may go on with it because somebody opens it.
        if (isShown || Date.now() - begun > afterMs * 1.5) endOnceAway(RETURN_MS);
        else host.endProcess();
      }, afterMs);
    };
    let wasAway = isAway();
    host.onAppState((state) => {
      if (state === "background") {
        if (isCovered) endOnceAway();
      } else {
        if (wasAway) since = Date.now();
        if (isDrawn) seconds = 0;
        if (unseen !== undefined) {
          if (isCovered) giveUp(unseen.why);
          else recover(note.failed === undefined ? {} : { failed: note.failed });
        }
      }
      wasAway = state === "background";
    });
    if (isCovered && wasAway) endOnceAway();
  }
  const finish = () => {
    isOver = true;
    clearInterval(clock);
  };

  const leave = (next: Omit<Note, "restarts">, go: () => void) => {
    if (isLeaving) return;
    isLeaving = true;
    finish();
    updates?.writeHandoff(JSON.stringify({ restarts: note.restarts + 1, ...next }));
    try {
      // First, so that the native side doesn't take the old tab bar for that of the app that comes up.
      host.closeWindow();
    } catch {
      // It goes with the old runtime, only later.
    }
    go();
  };
  const startAnew = (next: Omit<Note, "restarts">) => leave(next, host.reloadRuntime);
  let save: () => Promise<unknown> = async () => undefined;
  const recover = (next: Omit<Note, "restarts">, told?: Promise<unknown>) =>
    leave(next, () => {
      let isGone = false;
      const go = () => {
        if (isGone) return;
        isGone = true;
        if (isCovered) host.endProcess();
        else host.reloadRuntime();
      };
      const saved = (async () => save())().catch(() => undefined);
      // The next start in this process would say it again.
      const done = Promise.all([saved, isCovered ? told : undefined]);
      setTimeout(() => void done.then(go), REPORT_TIME_MS);
      setTimeout(go, LAST_TIME_MS);
    });

  const timesFailed = () => (note.failed?.update === update ? (note.failed?.times ?? 0) : 0);
  const giveUp = (why: string) => {
    const now = { ...(update === undefined ? {} : { update }), times: timesFailed() + 1, why };
    const told = report(now, isCovered || now.times >= TRIES);
    if (update !== undefined || now.times < TRIES) {
      // Without the page: it may be what the start failed at.
      recover({ failed: now }, told);
      return;
    }
    // There is nothing before the built-in code. Its error stays on the screen until an update mends it.
    finish();
    const look = setInterval(() => {
      if (isAway()) return;
      void updates?.fetch().then(
        (isHere) => {
          if (!isHere) return;
          clearInterval(look);
          startAnew({});
        },
        () => undefined,
      );
    }, 20_000);
  };

  return {
    restarts: note.restarts,
    page: note.page,
    restart: (page) => startAnew(page === undefined ? {} : { page }),
    succeeded: () => {
      if (isLeaving) return;
      updates?.markDrawn();
      isDrawn = true;
      seconds = 0;
    },
    failed: (cause) => {
      if (isOver) return;
      // A locked phone keeps files from an app that a message starts. What counts is the start that somebody sees.
      if (isAway()) unseen = { why: describe(cause) };
      else giveUp(describe(cause));
    },
    saveFirst: (next) => {
      save = next;
    },
  };
}
