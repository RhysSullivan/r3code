import {
  type AppUpdateClient,
  createAppUpdateDeferral,
  deferredInstallTriggers,
  installAppUpdateChecks,
} from "@t3tools/client-runtime/app-updates";
import type { M } from "gt-i18n";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { NativeUpdates } from "./nativeUpdates.ts";
import { beginStart, type Start } from "./start.logic.ts";

type Kind =
  | "works"
  | "works unlocked"
  | "hangs"
  | "can't load"
  | "stumbles once"
  | "throws at once"
  /** What builds 9 and 10 were built with: it knows nothing of a start that fails, or of an app that is covered. */
  | "knows nothing";
/** `since` names it. The code that the app was built with has none. */
interface Release {
  readonly since?: string;
  readonly kind: Kind;
}

/**
 * A phone: its native side (T3AppUpdates.swift, UpdateStore.swift, NitroUIAppDelegate.swift) around the code that decides
 * about a start, and around the updating that both phone apps share. Like there, the timers of an old runtime live on.
 */
class Phone {
  state = "active";
  onServer: Release | undefined;
  running: Release | undefined;
  /** What started, in order. */
  readonly starts: Array<string> = [];
  hasEnded = false;
  /** Restarts that the native side did itself. In builds 9 and 10 they leave the app covered. */
  nativeRestarts = 0;
  openWindows = 0;
  page = "Chats";
  /** How long the code takes to its first screen. */
  slowness = 0;
  installNow = false;
  readonly reports: Array<Readonly<Record<string, unknown>>> = [];
  tellServer = async (facts: Readonly<Record<string, unknown>>): Promise<unknown> =>
    this.reports.push(facts);
  start: Start | undefined;

  #drawn: string | undefined;
  #isCovered = false;
  #isArmed = false;
  #activeSince = 0;
  #nativeTimer: ReturnType<typeof setTimeout> | undefined;
  readonly #proven = new Set<string>();
  readonly #dropped = new Set<string>();
  readonly #stored: Array<Release>;
  readonly #build: number;
  readonly #takesUpdates: boolean;
  #handoff: string | undefined;
  #hasStumbled = false;
  #listeners = new Set<(state: string) => void>();
  /** On the display, which the app is a moment before JavaScript hears that it is active. */
  #isShown = false;
  #frames: Array<() => void> = [];
  /** How long the display takes to each of the next frames, where that isn't the usual time. */
  frameTimes: Array<number> = [];
  #stopChecks: () => void = () => {};

  constructor(
    releases: ReadonlyArray<Release>,
    options: { build?: number; builtIn?: Kind; takesUpdates?: boolean } = {},
  ) {
    this.#takesUpdates = options.takesUpdates ?? true;
    this.#stored = [...releases, { kind: options.builtIn ?? "works" }];
    this.#build = options.build ?? 10;
  }

  readonly #updates = {
    isEnabled: () => this.#takesUpdates,
    runningSince: () => this.running?.since,
    runningCommit: () => this.running?.since,
    fetch: async () => {
      if (this.onServer === undefined) return false;
      if (!this.#stored.includes(this.onServer)) this.#stored.unshift(this.onServer);
      return this.#stored[0] !== this.running;
    },
    restartCount: () => this.nativeRestarts,
    readHandoff: () => this.#handoff,
    writeHandoff: (text: string | undefined) => {
      this.#handoff = text;
    },
    markDrawn: () => {
      this.#drawn = this.running?.since ?? "built in";
      if (this.state === "active") this.#waitNatively();
    },
  } as NativeUpdates;

  /** What can be seen. */
  get screen(): string | undefined {
    return this.#isCovered ? "black" : this.#drawn;
  }

  /** T3AppUpdates.wait: twenty seconds for a screen, then ten for it to stay. */
  #waitNatively(): void {
    clearTimeout(this.#nativeTimer);
    const name = this.running?.since;
    if (name === undefined) return;
    if (this.#drawn === undefined) this.#activeSince = now();
    this.#arm();
    this.#nativeTimer =
      this.#drawn === undefined
        ? setTimeout(() => {
            this.#dropped.add(name);
            this.restartNatively();
          }, 20_000)
        : setTimeout(() => {
            this.#proven.add(name);
            this.#isArmed = false;
          }, 10_000);
  }

  /** It is on the phone now, for the next start. */
  receive(release: Release): void {
    this.#stored.unshift(release);
  }

  /** T3AppUpdates.restart, which builds 9 and 10 follow with paint above the app. */
  restartNatively(): void {
    this.nativeRestarts += 1;
    this.#isCovered = this.#build <= 10;
    this.openWindows = 0;
    this.begin();
  }

  /** NitroUIAppDelegate.runJavaScript: code that throws gives way to what the store has next. */
  begin(): void {
    this.#listeners = new Set();
    this.#frames = [];
    this.#isShown = this.state !== "background";
    this.#stopChecks();
    clearTimeout(this.#nativeTimer);
    this.#drawn = undefined;
    this.page = "Chats";
    for (;;) {
      const release = this.#stored.find(({ since }) => !this.#dropped.has(since ?? ""))!;
      this.running = release;
      this.#isArmed = false;
      this.#arm();
      this.starts.push(release.since ?? "built in");
      try {
        if (release.kind === "throws at once") throw new Error("no such function");
        if (release.kind === "knows nothing") this.#drawn = "built in";
        else this.#run();
        // Nothing counts against an update that iOS may end at any time.
        if (this.state === "background") this.#isArmed = false;
        else if (this.state === "active") this.#waitNatively();
        if (release.kind !== "knows nothing") this.#show(release);
        return;
      } catch (error) {
        if (release.since === undefined) throw error;
        this.#dropped.add(release.since);
      }
    }
  }

  #run(): void {
    const start = beginStart({
      updates: this.#updates,
      build: this.#build,
      appState: () => this.state,
      onAppState: (listener) => void this.#listeners.add(listener),
      closeWindow: () => {
        this.openWindows -= 1;
      },
      // The old runtime is gone when the new one begins, and its timers with it.
      reloadRuntime: () => void Promise.resolve().then(() => this.begin()),
      onNextFrame: (listener) => {
        this.#frames.push(listener);
        this.#showFrame();
      },
      endProcess: () => this.#end(),
      tellServer: (facts) => this.tellServer(facts),
    });
    this.start = start;
  }

  /** UpdateStore.judgeLastRun: whoever dies before it came through has lost. */
  #end(): void {
    this.hasEnded = true;
    vi.clearAllTimers();
    const name = this.running?.since;
    if (this.#isArmed && name !== undefined) this.#dropped.add(name);
  }

  #show(release: Release): void {
    const start = this.start!;
    this.openWindows += 1;
    const works =
      release.kind === "works" ||
      (release.kind === "stumbles once" && this.#hasStumbled) ||
      (release.kind === "works unlocked" && this.state !== "background");
    this.#hasStumbled ||= release.kind === "stumbles once";
    if (release.kind === "hangs") return;
    if (!works) start.failed(new TypeError("x is undefined"));
    else if (this.slowness === 0) this.#open(start);
    else
      setTimeout(() => {
        if (this.start === start) this.#open(start);
      }, this.slowness * 1000);
  }

  #open(start: Start): void {
    this.page = start.page ?? "Chats";
    start.succeeded();
    const appState = {
      current: () => this.state,
      subscribe: (listener: (state: string) => void) => {
        this.#listeners.add(listener);
        return () => void this.#listeners.delete(listener);
      },
    };
    const client: AppUpdateClient = {
      isEnabled: true,
      checkForUpdateAsync: async () => ({
        isAvailable: this.onServer !== undefined && this.onServer !== this.running,
        isRollBackToEmbedded: false,
      }),
      fetchUpdateAsync: async () => ({
        isNew: await this.#updates.fetch(),
        isRollBackToEmbedded: false,
      }),
      reloadAsync: async () => start.restart(this.page),
    };
    this.#stopChecks = installAppUpdateChecks({
      appState,
      client,
      deferral: createAppUpdateDeferral(),
      personal: true,
      environment: {
        getMessages: async () => ((text: unknown) => text) as M,
        confirmInstallNow: async () => this.installNow,
        flushPendingWrites: async () => {},
        isSafeToRestartInBackground: async () => this.state === "background",
        ...deferredInstallTriggers(appState, 1500),
      },
    });
  }

  async goTo(state: "active" | "inactive" | "background", seconds = 0.5): Promise<void> {
    if (state === "active" && this.state === "background") {
      // The native side knows at once that the app comes back, and JavaScript only when it is there.
      this.#arm();
      this.#isShown = true;
      this.#showFrame();
      await pass(0.3);
      if (this.hasEnded) return;
    }
    this.state = state;
    this.#isShown = state !== "background";
    // The scene is left before the app, so JavaScript hears of it first.
    for (const listener of this.#listeners) listener(state);
    if (state === "active") this.#waitNatively();
    if (state === "background") {
      clearTimeout(this.#nativeTimer);
      // UpdateStore.enteredBackground: whoever leaves after this long had seen nothing.
      const name = this.running?.since;
      if (this.#isArmed && this.#drawn === undefined && now() - this.#activeSince >= 8000)
        this.#dropped.add(name!);
      this.#isArmed = false;
    }
    await pass(seconds);
  }

  /** iOS stops an app in the background. What was due meanwhile comes as it goes on, before its first frame. */
  async openAfter(seconds: number): Promise<void> {
    vi.setSystemTime(Date.now() + seconds * 1000);
    this.#arm();
    await pass(0.15);
    if (!this.hasEnded) await this.goTo("active");
  }

  #showFrame(): void {
    setTimeout(() => {
      if (!this.#isShown) return;
      for (const listener of this.#frames.splice(0)) listener();
    }, this.frameTimes.shift() ?? 16);
  }

  #arm(): void {
    const name = this.running?.since;
    this.#isArmed ||= name !== undefined && !this.#proven.has(name);
  }

  /** The app is opened after its process ended. */
  async openFresh(state = "active"): Promise<void> {
    this.#handoff = undefined;
    this.#isCovered = false;
    this.nativeRestarts = 0;
    this.openWindows = 0;
    this.hasEnded = false;
    this.state = state;
    this.begin();
    await pass(0.1);
  }
}

/** The made-up time. */
const now = () => Number(vi.getMockedSystemTime());
const pass = (seconds: number) => vi.advanceTimersByTimeAsync(seconds * 1000);
const old: Release = { since: "10:00", kind: "works" };
const next = (kind: Kind): Release => ({ since: "11:00", kind });

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("an update that comes while the app is open", () => {
  it("is there when the app is opened again, on the same page", async () => {
    const phone = new Phone([old]);
    await phone.openFresh();
    phone.page = "A chat";
    phone.onServer = next("works");
    await pass(25);
    expect(phone.starts).toEqual(["10:00"]);

    await phone.goTo("background");
    await phone.goTo("active");
    expect(phone).toMatchObject({ screen: "11:00", page: "A chat", openWindows: 1 });
    expect(phone.nativeRestarts).toBe(0);
  });

  it("starts at once on request, and so does the next one", async () => {
    const phone = new Phone([old]);
    phone.installNow = true;
    await phone.openFresh();
    phone.onServer = next("works");
    await pass(25);
    phone.onServer = { since: "12:00", kind: "works" };
    await pass(25);
    expect(phone.starts).toEqual(["10:00", "11:00", "12:00"]);
    expect(phone).toMatchObject({ screen: "12:00", openWindows: 1, nativeRestarts: 0 });
  });
});

describe("an update that gets no screen up", () => {
  it.each([
    { kind: "can't load", after: 1, why: "TypeError: x is undefined" },
    { kind: "hangs", after: 14, why: "no screen after 7 s" },
  ] as const)("starts once more and then makes room: $kind", async ({ kind, after, why }) => {
    const phone = new Phone([old]);
    phone.installNow = true;
    await phone.openFresh();
    phone.onServer = next(kind);
    await pass(22 + after);
    // The third time it only says that it gives up.
    expect(phone.starts).toEqual(["10:00", "11:00", "11:00", "11:00", "10:00"]);
    expect(phone).toMatchObject({ screen: "10:00", openWindows: 1, nativeRestarts: 0 });
    expect(phone.reports).toContainEqual({
      failed: "11:00",
      times: 2,
      gaveUp: true,
      why,
      runs: "11:00",
    });
    await phone.openFresh();
    expect(phone.screen).toBe("10:00");
  });

  it("makes room at once where its code ends with an error", async () => {
    const phone = new Phone([next("throws at once"), old]);
    await phone.openFresh();
    expect(phone).toMatchObject({ starts: ["11:00", "10:00"], screen: "10:00" });
  });

  it("stays if it works the second time", async () => {
    const phone = new Phone([next("stumbles once"), old]);
    await phone.openFresh();
    await pass(20);
    expect(phone).toMatchObject({ starts: ["11:00", "11:00"], screen: "11:00" });
  });

  it("makes room for what the app was built with", async () => {
    const phone = new Phone([next("hangs")]);
    await phone.openFresh();
    await pass(17);
    expect(phone.screen).toBe("built in");
  });

  it("makes room before the native side does, also with Control Center open", async () => {
    const phone = new Phone([next("hangs"), old]);
    await phone.openFresh();
    await phone.goTo("inactive");
    await pass(25);
    await phone.goTo("active");
    expect(phone).toMatchObject({ screen: "10:00", nativeRestarts: 0 });
  });

  it("keeps its place if it is only slow", async () => {
    const phone = new Phone([next("works"), old]);
    phone.slowness = 6.05;
    await phone.openFresh();
    await pass(30);
    expect(phone).toMatchObject({ starts: ["11:00", "11:00"], screen: "11:00", openWindows: 1 });
  });

  it("keeps its place if it fails where nobody sees it", async () => {
    const phone = new Phone([next("works unlocked"), old]);
    await phone.openFresh("background");
    await pass(60);
    expect(phone.starts).toEqual(["11:00"]);
    await phone.goTo("active");
    await pass(1);
    expect(phone).toMatchObject({ screen: "11:00", openWindows: 1 });
  });

  it("makes room although the server can't be told, and whatever the error is", async () => {
    const phone = new Phone([next("hangs"), old]);
    phone.tellServer = () => {
      throw new URIError("URI malformed");
    };
    await phone.openFresh();
    phone.start?.failed(`${"x".repeat(199)}😀`);
    await pass(1);
    phone.start?.failed(Object.create(null));
    await pass(1);
    expect(phone.screen).toBe("10:00");
  });

  it("is no matter for an app that takes none, which still reports its screen", async () => {
    const phone = new Phone([], { builtIn: "hangs", takesUpdates: false });
    await phone.openFresh();
    await pass(30);
    expect(phone).toMatchObject({ starts: ["built in"], reports: [], screen: undefined });
    phone.start?.succeeded();
    expect(phone.screen).toBe("built in");
  });

  it("has no more time if it is too busy to count", async () => {
    const phone = new Phone([next("hangs"), old]);
    await phone.openFresh();
    await pass(2);
    vi.setSystemTime(Date.now() + 10_000);
    await pass(1.5);
    expect(phone.starts).toEqual(["11:00", "11:00"]);
  });

  it("saves what was typed before its error, if that works and doesn't take long", async () => {
    const phone = new Phone([next("works"), old]);
    await phone.openFresh();
    const saved = Promise.withResolvers<void>();
    phone.start?.saveFirst(() => saved.promise);
    phone.start?.failed(new Error("no such message"));
    await pass(0.7);
    expect(phone.starts).toEqual(["11:00"]);
    saved.resolve();
    await pass(0);
    expect(phone.starts).toEqual(["11:00", "11:00"]);

    phone.start?.saveFirst(() => Promise.withResolvers<void>().promise);
    phone.start?.failed(new Error("no such message"));
    await pass(2.1);
    expect(phone.screen).toBe("10:00");
  });

  it("has its time only while somebody looks", async () => {
    const phone = new Phone([next("hangs"), old]);
    await phone.openFresh();
    await phone.goTo("background");
    await pass(60);
    expect(phone.starts).toEqual(["11:00"]);
    await phone.goTo("active");
    await pass(4);
    expect(phone.starts).toEqual(["11:00"]);
    await pass(14);
    expect(phone.screen).toBe("10:00");
  });
});

it("leaves an error alone that comes long after the start", async () => {
  const phone = new Phone([next("works"), old]);
  await phone.openFresh();
  await pass(11);
  phone.start?.failed(new Error("a bad reply"));
  await pass(5);
  expect(phone.starts).toEqual(["11:00"]);
});

it("keeps looking for an update where even the built-in code can't start", async () => {
  const phone = new Phone([], { builtIn: "can't load" });
  await phone.openFresh();
  await pass(15);
  expect(phone.starts).toEqual(["built in", "built in"]);
  phone.onServer = next("works");
  await pass(21);
  expect(phone.screen).toBe("11:00");
});

describe("after a restart by the native side, which the built-in code of builds 9 and 10 asks for", () => {
  async function covered(state = "active", build = 10, kind: Kind = "works"): Promise<Phone> {
    const phone = new Phone([], { build, builtIn: "knows nothing" });
    await phone.openFresh();
    phone.receive(next(kind));
    phone.state = state;
    phone.restartNatively();
    await pass(0.1);
    return phone;
  }

  it.each([9, 10])("build %i ends once it is left, and is opened anew", async (build) => {
    const phone = await covered("active", build);
    expect(phone.screen).toBe("black");
    await phone.goTo("background");
    await pass(0.5);
    expect(phone.hasEnded).toBe(true);
    await phone.openFresh();
    expect(phone.screen).toBe("11:00");
  });

  it("ends in the background, where the update came up", async () => {
    const phone = await covered("background");
    await pass(1);
    expect(phone.hasEnded).toBe(true);
    await phone.openFresh();
    expect(phone.screen).toBe("11:00");
  });

  /** Comes back so many seconds after it got into the background, and is opened anew once it has ended. */
  async function returnAfter(seconds: number, from: "active" | "background") {
    const phone = await covered(from);
    if (from === "active") await phone.goTo("background", 0);
    await pass(from === "active" ? seconds : seconds - 0.1);
    await phone.goTo("active");
    await pass(20);
    expect(phone.hasEnded).toBe(true);
    await phone.openFresh();
    vi.clearAllTimers();
    return phone.screen;
  }

  it.each(["active", "background"] as const)(
    "keeps the update, whenever somebody comes back: covered while %s",
    async (from) => {
      for (let seconds = from === "active" ? 0 : 0.12; seconds < 1; seconds += 0.04)
        expect(await returnAfter(seconds, from), `after ${seconds} s`).toBe("11:00");
    },
  );

  it("keeps it, although the frames after the first one are late", async () => {
    const phone = await covered("background");
    phone.frameTimes = [16, 185];
    await phone.goTo("active");
    await pass(20);
    await phone.openFresh();
    expect(phone.screen).toBe("11:00");
  });

  it("loses it at worst in the very last frame, and isn't covered then either", async () => {
    expect(await returnAfter(0.14, "background")).toBe("built in");
  });

  it("doesn't end when it goes on after iOS had stopped it", async () => {
    const phone = await covered("background");
    await phone.openAfter(60);
    expect(phone.hasEnded).toBe(false);
    await pass(14);
    await phone.openFresh();
    expect(phone.screen).toBe("11:00");
  });

  it.each(["hangs", "can't load"] as const)(
    "ends with an update that doesn't work, because the code behind it stays covered: %s",
    async (kind) => {
      const phone = await covered("active", 10, kind);
      await pass(8);
      expect(phone).toMatchObject({ starts: ["built in", "11:00"], hasEnded: true });
      expect(phone.reports).toMatchObject([{ failed: "11:00", gaveUp: true }]);
      await phone.openFresh();
      expect(phone.screen).toBe("built in");
    },
  );

  it("ends by itself once the update is proven, however often Control Center opens", async () => {
    const phone = await covered();
    await pass(9);
    await phone.goTo("inactive");
    await phone.goTo("active");
    await pass(8);
    expect(phone.hasEnded).toBe(false);
    await pass(6);
    expect(phone.hasEnded).toBe(true);
    await phone.openFresh();
    expect(phone.screen).toBe("11:00");
  });

  it("waits as long as the native side does behind Control Center", async () => {
    const phone = await covered("inactive");
    await pass(30);
    expect(phone.hasEnded).toBe(false);
    await phone.goTo("active");
    await pass(14);
    expect(phone.hasEnded).toBe(true);
    await phone.openFresh();
    expect(phone.screen).toBe("11:00");
  });

  it("never comes to the built-in code, whenever somebody leaves while it fails", async () => {
    for (let seconds = 5; seconds < 9; seconds += 0.1) {
      const phone = await covered("active", 10, "hangs");
      await pass(4);
      // Too busy to count for a while, so that the native side may have given up on it first.
      vi.setSystemTime(Date.now() + 2100);
      await pass(seconds - 4);
      if (!phone.hasEnded) await phone.goTo("background", 3);
      expect(phone, `left after ${seconds} s`).toMatchObject({
        starts: ["built in", "11:00"],
        hasEnded: true,
      });
      vi.clearAllTimers();
    }
  });

  it("says why it ends, also if that came up where nobody saw it", async () => {
    const phone = await covered("background", 10, "can't load");
    await phone.goTo("active");
    await pass(1);
    expect(phone.hasEnded).toBe(true);
    expect(phone.reports).toMatchObject([{ gaveUp: true, why: "TypeError: x is undefined" }]);
  });

  it("later builds go on", async () => {
    const phone = await covered("active", 11);
    await pass(15);
    await phone.goTo("background");
    expect(phone).toMatchObject({ hasEnded: false, screen: "11:00" });
  });
});
