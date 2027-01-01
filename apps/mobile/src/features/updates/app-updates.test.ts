import type { NavigationState } from "@react-navigation/native";
import {
  cancelReloadPosition,
  registerReloadCapture,
  registerReloadReader,
  reloadPosition,
  reloadWithPage,
} from "@t3tools/client-runtime/reload-page";
import {
  registerReloadTab,
  reloadNavigationState,
  saveReloadPage,
  takeReloadPage,
} from "./reload-page";

import { getMessages } from "gt-react-native";
import { AppState } from "react-native";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  createAppUpdateDeferral,
  type AppUpdateCheckState,
  type AppUpdateClient,
  type AppUpdateEnvironment,
} from "@t3tools/client-runtime/app-updates";
import { installAppUpdateChecks, runAppUpdateCheck } from "./app-updates";

vi.mock("expo-updates", () => ({
  runtimeVersion: null,
  isEnabled: true,
  checkForUpdateAsync: vi.fn(),
  fetchUpdateAsync: vi.fn(),
  reloadAsync: vi.fn(),
}));

vi.mock("react-native", () => ({
  AppState: {
    currentState: "active",
    addEventListener: vi.fn(() => ({ remove: vi.fn() })),
  },
}));

function makeUpdateClient(overrides: Partial<AppUpdateClient> = {}): AppUpdateClient {
  return {
    isEnabled: true,
    checkForUpdateAsync: vi.fn(async () => ({
      isAvailable: false,
      isRollBackToEmbedded: false,
    })),
    fetchUpdateAsync: vi.fn(async () => ({
      isNew: true,
      isRollBackToEmbedded: false,
    })),
    reloadAsync: vi.fn(async () => {}),
    ...overrides,
  };
}

function makeUpdateEnvironment(overrides: Partial<AppUpdateEnvironment> = {}): {
  readonly backgroundCallbacks: Array<() => void>;
  readonly environment: AppUpdateEnvironment;
  readonly foregroundStayCallbacks: Array<() => void>;
} {
  const backgroundCallbacks: Array<() => void> = [];
  const foregroundStayCallbacks: Array<() => void> = [];
  return {
    backgroundCallbacks,
    foregroundStayCallbacks,
    environment: {
      getMessages,
      confirmInstallNow: vi.fn(async () => true),
      flushPendingWrites: vi.fn(async () => {}),
      isSafeToRestartInBackground: vi.fn(async () => true),
      onNextBackground: vi.fn((apply: () => void, _includeCurrent: boolean) => {
        backgroundCallbacks.push(apply);
      }),
      onForegroundStay: vi.fn((apply: () => void) => {
        foregroundStayCallbacks.push(apply);
      }),
      ...overrides,
    },
  };
}

function makeAvailableUpdateClient(overrides: Partial<AppUpdateClient> = {}): AppUpdateClient {
  return makeUpdateClient({
    checkForUpdateAsync: vi.fn(async () => ({
      isAvailable: true,
      isRollBackToEmbedded: false,
    })),
    ...overrides,
  });
}

describe("runAppUpdateCheck", () => {
  it("flushes pending writes before restarting", async () => {
    const client = makeAvailableUpdateClient();
    const { environment } = makeUpdateEnvironment();

    await runAppUpdateCheck({
      applyMode: "immediate",
      client,
      deferral: createAppUpdateDeferral(),
      environment,
    });

    const flushOrder = vi.mocked(environment.flushPendingWrites).mock.invocationCallOrder[0]!;
    const reloadOrder = vi.mocked(client.reloadAsync).mock.invocationCallOrder[0]!;
    expect(flushOrder).toBeLessThan(reloadOrder);
  });

  it("restarts into an already-downloaded update when the user asks to install", async () => {
    const client = makeUpdateClient();
    const { environment } = makeUpdateEnvironment();
    const deferral = createAppUpdateDeferral();
    deferral.pendingInstall = true;

    await runAppUpdateCheck({ applyMode: "immediate", client, deferral, environment });

    expect(client.checkForUpdateAsync).not.toHaveBeenCalled();
    expect(client.reloadAsync).toHaveBeenCalledOnce();
  });

  it("restarts into the embedded bundle for a rollback directive", async () => {
    const client = makeUpdateClient({
      checkForUpdateAsync: vi.fn(async () => ({
        isAvailable: false,
        isRollBackToEmbedded: true,
      })),
      fetchUpdateAsync: vi.fn(async () => ({
        isNew: false,
        isRollBackToEmbedded: true,
      })),
    });
    const { environment } = makeUpdateEnvironment();

    await runAppUpdateCheck({ client, deferral: createAppUpdateDeferral(), environment });

    expect(client.fetchUpdateAsync).toHaveBeenCalledOnce();
    expect(environment.confirmInstallNow).not.toHaveBeenCalled();
    expect(client.reloadAsync).toHaveBeenCalledOnce();
  });

  it("coalesces overlapping launch and manual checks", async () => {
    let resolveCheck!: (result: {
      readonly isAvailable: boolean;
      readonly isRollBackToEmbedded: boolean;
    }) => void;
    const checkResult = new Promise<{
      readonly isAvailable: boolean;
      readonly isRollBackToEmbedded: boolean;
    }>((resolve) => {
      resolveCheck = resolve;
    });
    const client = makeUpdateClient({
      checkForUpdateAsync: vi.fn(() => checkResult),
    });
    const manualStates: AppUpdateCheckState[] = [];

    const launchCheck = runAppUpdateCheck({ client });
    const manualCheck = runAppUpdateCheck({
      client,
      onStateChange: (state) => manualStates.push(state),
    });

    expect(client.checkForUpdateAsync).toHaveBeenCalledOnce();
    expect(manualStates).toEqual(["checking"]);

    resolveCheck({
      isAvailable: false,
      isRollBackToEmbedded: false,
    });
    await Promise.all([launchCheck, manualCheck]);

    expect(manualStates).toEqual(["checking", "current"]);

    await runAppUpdateCheck({ client });
    expect(client.checkForUpdateAsync).toHaveBeenCalledTimes(2);
  });
});

describe("installAppUpdateChecks", () => {
  it("checks a personal build while active and pauses once a download is ready", async () => {
    vi.useFakeTimers();
    const client = makeUpdateClient();
    const deferral = createAppUpdateDeferral();
    const dispose = installAppUpdateChecks(client, deferral, true);
    try {
      await vi.advanceTimersByTimeAsync(20_000);
      expect(client.checkForUpdateAsync).toHaveBeenCalledTimes(2);
      deferral.pendingInstall = true;
      await vi.advanceTimersByTimeAsync(20_000);
      expect(client.checkForUpdateAsync).toHaveBeenCalledTimes(2);
    } finally {
      dispose();
      vi.useRealTimers();
    }
  });
  it("checks once at launch and stops listening for foregrounds when disposed", () => {
    const remove = vi.fn();
    vi.mocked(AppState.addEventListener).mockReturnValueOnce({ remove });
    const client = makeUpdateClient();

    const dispose = installAppUpdateChecks(client);
    expect(client.checkForUpdateAsync).toHaveBeenCalledOnce();
    dispose();

    expect(remove).toHaveBeenCalledOnce();
  });
});

function simulatedReload() {
  let raw: string | undefined;
  const file = {
    get exists() {
      return raw !== undefined;
    },
    textSync: () => raw!,
    write: (value: string) => {
      raw = value;
    },
    delete: () => {
      raw = undefined;
    },
  };
  const context = { restartCount: 0, file: () => file };
  const thread = { environmentId: "env-a", threadId: "mcp:thread" };
  const route = { name: "Thread", params: { ...thread, prompt: "secret", title: "secret" } };
  const state = (page: object = route) => ({ index: 0, routes: [page] }) as NavigationState;
  return { file, context, thread, state };
}

describe("personal OTA handoff", () => {
  it.each(["immediate", "background"] as const)(
    "resumes the live chat viewport after %s install",
    async (applyMode) => {
      const { context, file, thread, state } = simulatedReload();
      const anchor = { rowId: "row", offsetWithinRow: 61.5, throughEntryId: "message" };
      const unregister = registerReloadReader({ ...thread, read: () => anchor });
      const clearTab = registerReloadTab(() => "threads");
      registerReloadCapture(() => saveReloadPage(context, state));
      try {
        const { environment, backgroundCallbacks } = makeUpdateEnvironment();
        const done = Promise.withResolvers<void>();
        const client = makeAvailableUpdateClient({
          reloadAsync: async () => {
            context.restartCount++;
            done.resolve();
          },
        });
        await runAppUpdateCheck({
          client,
          environment,
          applyMode,
          deferral: createAppUpdateDeferral(),
        });
        if (applyMode === "background") {
          expect(file.exists).toBe(false);
          backgroundCallbacks[0]!();
        }
        await done.promise;
        expect(file.textSync()).not.toContain("secret");
        const page = takeReloadPage(context, null)!;
        expect(takeReloadPage(context, null)).toBeUndefined();
        const restored = reloadNavigationState(page);
        expect(restored.routes).toEqual([
          { name: "Home", reloadTab: "threads" },
          { name: "Thread", params: thread },
        ]);
        expect(reloadPosition("env-b", thread.threadId)).toBeUndefined();
        expect(reloadPosition(thread.environmentId, thread.threadId)).toEqual(anchor);
        cancelReloadPosition();
        expect(reloadPosition(thread.environmentId, thread.threadId)).toBeUndefined();
      } finally {
        unregister();
        clearTab();
        cancelReloadPosition();
        registerReloadCapture(undefined);
      }
    },
  );

  it("keeps a chat open under Chats when updating from the retired Inbox", () => {
    const { context, file, state, thread } = simulatedReload();
    saveReloadPage(context, state);
    const saved = JSON.parse(file.textSync());
    saved.page.tab = "inbox";
    file.write(JSON.stringify(saved));
    const restored = takeReloadPage({ ...context, restartCount: 1 }, null);
    expect(restored).toEqual({ name: "Thread", tab: "threads", ...thread });
  });

  it("clears the handoff when native reload rejects", async () => {
    const { context, state, file } = simulatedReload();
    registerReloadCapture(() => saveReloadPage(context, state));
    try {
      await expect(
        reloadWithPage(async () => {
          expect(file.exists).toBe(true);
          throw new Error("reload failed");
        }),
      ).rejects.toThrow("reload failed");
      expect(file.exists).toBe(false);
    } finally {
      registerReloadCapture(undefined);
    }
  });

  it("discards on a cold start, mismatched restart, explicit link, expired or invalid data", () => {
    const { context, state, file } = simulatedReload();
    saveReloadPage(context, state);
    const saved = file.textSync();
    for (const [count, link] of [
      [0, null],
      [2, null],
      [1, "t3code://threads/other/t"],
    ] as const) {
      file.write(saved);
      expect(takeReloadPage({ ...context, restartCount: count }, link)).toBeUndefined();
      expect(file.exists).toBe(false);
    }
    context.restartCount = 1;
    for (const bad of [
      "{",
      "null",
      saved.replace("env-a", "../env"),
      saved.replace("Thread", "Pairing"),
      JSON.stringify({ ...JSON.parse(saved), time: 0 }),
    ]) {
      file.write(bad);
      expect(takeReloadPage(context, null)).toBeUndefined();
    }
    const unavailable = {
      ...context,
      file: () => {
        throw new Error("no cache");
      },
    };
    expect(saveReloadPage(unavailable, state)).toBeUndefined();
    expect(takeReloadPage(unavailable, null)).toBeUndefined();
  });

  it("keeps ordinary chats, lists and safe settings, skips drafts, overlays and host-mismatched anchors", () => {
    const { context, thread, state, file } = simulatedReload();
    const read = vi.fn();
    const unregister = registerReloadReader({ ...thread, environmentId: "env-b", read });
    const clearTab = registerReloadTab(() => "threads");
    try {
      const roundTrip = (route?: object) => {
        saveReloadPage(context, () => state(route));
        const page = takeReloadPage({ ...context, restartCount: 1 }, null);
        return page && reloadNavigationState(page).routes;
      };
      expect(roundTrip()?.at(-1)).toEqual({ name: "Thread", params: thread });
      expect(read).not.toHaveBeenCalled();
      expect(roundTrip({ name: "Home" })).toEqual([{ name: "Home", reloadTab: "threads" }]);
      expect(roundTrip({ name: "SettingsAbout" })?.map((r) => r.name)).toEqual([
        "Home",
        "Settings",
        "SettingsAbout",
      ]);
      expect(roundTrip({ name: "Thread", params: { ...thread, draft: {} } })).toBeUndefined();
      expect(roundTrip({ name: "ThreadFile" })).toBeUndefined();
      expect(file.exists).toBe(false);
    } finally {
      unregister();
      clearTab();
    }
  });
});
