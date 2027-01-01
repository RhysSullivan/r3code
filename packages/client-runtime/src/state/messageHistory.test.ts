import * as DateTime from "effect/DateTime";
import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  loadMessageHistory,
  type MessageHistorySnapshot,
  createMessageHistoryAtom,
  messageHistorySnapshot,
} from "./messageHistory.ts";

function scriptedHistory(snapshots: ReadonlyArray<MessageHistorySnapshot | null>) {
  const controller = new AbortController();
  let reads = 0;
  let loads = 0;
  return {
    controller,
    get loads() {
      return loads;
    },
    run: (results: ReadonlyArray<"loaded" | "noop" | "error"> = []) =>
      loadMessageHistory({
        signal: controller.signal,
        pause: async () => {},
        readThread: async () => snapshots[Math.min(reads++, snapshots.length - 1)] ?? null,
        loadThrough: async () => {
          const result = results[loads++] ?? "loaded";
          return result === "error" ? { _tag: "error", message: "offline" } : { _tag: result };
        },
      }),
  };
}

const notLoaded = {
  message: null,
  hasMoreHistory: true,
  deferredTurnFolds: 0,
} satisfies MessageHistorySnapshot;

describe("loadMessageHistory", () => {
  it("pages history toward a response outside the loaded window", async () => {
    const history = scriptedHistory([notLoaded, notLoaded, { ...notLoaded, message: "assistant" }]);
    await expect(history.run()).resolves.toEqual({ _tag: "found" });
    expect(history.loads).toBe(2);
  });

  it("opens every newer deferred turn fold on the first click", async () => {
    // The store opens at most two folds per untargeted jump, newest first.
    const folds = Array.from({ length: 42 }, (_, index) => `fold-${index}`);
    const row = (id: string, deferredTurn: boolean) => ({
      position: 0,
      visibility: "local",
      sourceThreadId: "thread-1",
      sourceItemId: id,
      item: deferredTurn
        ? {
            id,
            type: "command_execution",
            deferredWork: { cursor: id, itemCount: 160, lastOrdinal: 161, deferredTurn: true },
          }
        : { id, type: "assistant_message", messageId: "cited" },
    });
    let opened = 0;
    const thread = () =>
      ({
        projection: {
          visibleTurnItems: [
            ...folds.slice(0, folds.length - opened).map((id) => row(id, true)),
            ...(opened === folds.length ? [row("item-cited", false)] : []),
          ],
        },
      }) as unknown as NonNullable<Parameters<typeof messageHistorySnapshot>[0]["thread"]>;
    const history = {
      historyCursor: null,
      hasMoreHistory: false,
      loading: false,
      error: null,
      expanded: false,
      latestLocalTurnOrdinal: null,
    };
    let loads = 0;
    const outcome = await loadMessageHistory({
      signal: new AbortController().signal,
      readThread: async () =>
        messageHistorySnapshot({
          thread: thread(),
          history,
          status: "live",
          messageId: "cited",
        }),
      loadThrough: async () => {
        loads += 1;
        opened = Math.min(opened + 2, folds.length);
        return { _tag: "loaded" };
      },
    });
    expect(outcome).toEqual({ _tag: "found" });
    expect(loads).toBe(21);
  });

  it("stops a jump that opens no fold and finds nothing after the page budget", async () => {
    const history = scriptedHistory([{ ...notLoaded, deferredTurnFolds: 3 }]);
    await expect(history.run()).resolves.toMatchObject({
      _tag: "failed",
      why: "load",
    });
    expect(history.loads).toBe(20);
  });

  it("asks again when the chat was not ready for it, instead of giving up", async () => {
    const history = scriptedHistory([
      notLoaded,
      notLoaded,
      notLoaded,
      { ...notLoaded, message: "assistant" },
    ]);
    await expect(history.run(["noop", "noop", "loaded"])).resolves.toEqual({ _tag: "found" });
    expect(history.loads).toBe(3);
  });

  it("keeps asking over a connection that fails, until the message is there", async () => {
    const waits: number[] = [];
    let loads = 0;
    const outcome = await loadMessageHistory({
      signal: new AbortController().signal,
      pause: async (ms) => void waits.push(ms),
      readThread: async () => (loads < 60 ? notLoaded : { ...notLoaded, message: "assistant" }),
      loadThrough: async () => {
        loads += 1;
        return loads % 2 === 0 ? { _tag: "noop" } : { _tag: "error", message: "offline" };
      },
    });
    expect(outcome).toEqual({ _tag: "found" });
    expect(waits[0]).toBe(100);
    expect(Math.max(...waits)).toBe(5_000);
  });

  it("does not call a message gone that is newer than everything loaded", async () => {
    const behind = { ...notLoaded, hasMoreHistory: false, isBehind: true } as const;
    const history = scriptedHistory([behind, behind, { ...notLoaded, message: "assistant" }]);
    await expect(history.run()).resolves.toEqual({ _tag: "found" });
    expect(history.loads).toBe(0);
  });

  it("reports an unavailable response once the thread has no more history", async () => {
    const history = scriptedHistory([notLoaded, { ...notLoaded, hasMoreHistory: false }]);
    await expect(history.run()).resolves.toMatchObject({
      _tag: "failed",
      why: "gone",
    });
  });
});

describe("createMessageHistoryAtom", () => {
  it("waits through a lost connection and finds the message once it is back", async () => {
    vi.useFakeTimers();
    try {
      const registry = AtomRegistry.make();
      const row = (id: string) => ({ item: { id, type: "assistant_message", messageId: id } });
      const threadAtom = Atom.make({ projection: { visibleTurnItems: [row("last")] } });
      const statusAtom = Atom.make("live");
      const errorAtom = Atom.make<unknown>(null);
      let isOnline = false;
      type Input = Parameters<typeof createMessageHistoryAtom>[0];
      const atom = createMessageHistoryAtom({
        details: {
          quietThreadAtom: () => threadAtom,
          historyAtom: () => Atom.make({ hasMoreHistory: true, loading: false }),
          statusAtom: () => statusAtom,
          errorAtom: () => errorAtom,
        } as unknown as Input["details"],
        loadEarlierHistory: {
          label: "load",
          run: () =>
            Effect.sync(() => {
              if (!isOnline) return { _tag: "error", message: "Environment is not connected." };
              registry.set(threadAtom, {
                projection: { visibleTurnItems: [row("sought"), row("last")] },
              });
              return { _tag: "loaded" };
            }),
        } as unknown as Input["loadEarlierHistory"],
      })({
        key: "jump",
        environmentId: EnvironmentId.make("environment-1"),
        threadId: ThreadId.make("thread-1"),
        messageId: MessageId.make("sought"),
        anyAuthor: true,
      });
      registry.mount(atom);
      await vi.advanceTimersByTimeAsync(2_000);
      registry.set(statusAtom, "cached");
      registry.set(errorAtom, new Error("The connection dropped."));
      await vi.advanceTimersByTimeAsync(120_000);
      expect(registry.get(atom)).toEqual({ _tag: "loading" });
      isOnline = true;
      registry.set(errorAtom, null);
      registry.set(statusAtom, "live");
      await vi.advanceTimersByTimeAsync(5_000);
      expect(registry.get(atom)).toEqual({ _tag: "found" });
      registry.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("pages after a while for a message that only seemed newer than the chat", async () => {
    vi.useFakeTimers();
    try {
      const registry = AtomRegistry.make();
      const loaded = vi.fn(() => Effect.succeed({ _tag: "error", message: "stop" } as const));
      const thread = {
        projection: {
          visibleTurnItems: [
            {
              item: {
                id: "last",
                type: "reasoning",
                startedAt: DateTime.makeUnsafe("2026-12-29T20:42:50.000Z"),
              },
            },
          ],
        },
      };
      const history = { hasMoreHistory: true, loading: false };
      type Input = Parameters<typeof createMessageHistoryAtom>[0];
      const atom = createMessageHistoryAtom({
        details: {
          quietThreadAtom: () => Atom.make(thread),
          historyAtom: () => Atom.make(history),
          statusAtom: () => Atom.make("live"),
        } as unknown as Input["details"],
        loadEarlierHistory: {
          label: "load",
          run: loaded,
        } as unknown as Input["loadEarlierHistory"],
      })({
        key: "jump",
        environmentId: EnvironmentId.make("environment-1"),
        threadId: ThreadId.make("thread-1"),
        messageId: MessageId.make("sought"),
        anyAuthor: true,
        sentAt: "2026-12-29T20:43:30.000Z",
      });
      registry.mount(atom);
      await vi.advanceTimersByTimeAsync(2_900);
      expect(loaded).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(200);
      expect(loaded).toHaveBeenCalled();
      registry.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("messageHistorySnapshot", () => {
  const settledHistory = {
    historyCursor: null,
    hasMoreHistory: false,
    loading: false,
    error: null,
    expanded: false,
    latestLocalTurnOrdinal: null,
  };
  const unloaded = {
    thread: null,
    history: settledHistory,
    status: "synchronizing",
    messageId: "cited",
  } satisfies Parameters<typeof messageHistorySnapshot>[0];

  it("treats loaded deferredTurn anchors as unloaded history for missing cited messages", () => {
    const threadWithAnchor = (deferredTurn: boolean) =>
      ({
        projection: {
          visibleTurnItems: [
            {
              position: 0,
              visibility: "local",
              sourceThreadId: "thread-1",
              sourceItemId: "item-work-1",
              item: {
                id: "item-work-1",
                type: "command_execution",
                deferredWork: {
                  cursor: "work-cursor",
                  itemCount: 160,
                  lastOrdinal: 161,
                  ...(deferredTurn ? { deferredTurn: true as const } : {}),
                },
              },
            },
          ],
        },
      }) as unknown as NonNullable<Parameters<typeof messageHistorySnapshot>[0]["thread"]>;

    expect(
      messageHistorySnapshot({
        ...unloaded,
        status: "live",
        thread: threadWithAnchor(true),
      }),
    ).toEqual({ message: null, hasMoreHistory: true, deferredTurnFolds: 1 });
    expect(
      messageHistorySnapshot({
        ...unloaded,
        status: "live",
        thread: threadWithAnchor(false),
      }),
    ).toEqual({ message: null, hasMoreHistory: false, deferredTurnFolds: 0 });
  });

  it("does not take the copy kept from last time for the whole chat", () => {
    const kept = {
      ...unloaded,
      thread: { projection: { visibleTurnItems: [] } } as unknown as NonNullable<
        Parameters<typeof messageHistorySnapshot>[0]["thread"]
      >,
    };
    expect(messageHistorySnapshot({ ...kept, status: "cached" })).toBeNull();
    expect(messageHistorySnapshot({ ...kept, status: "synchronizing" })).toBeNull();
    // It may also know that more came before it. The message can be newer than all of it, so paging
    // back from there would read the whole chat while the message waits at its end.
    const paged = { ...kept, history: { ...settledHistory, hasMoreHistory: true } };
    expect(messageHistorySnapshot({ ...paged, status: "cached" })).toBeNull();
    expect(messageHistorySnapshot({ ...paged, status: "synchronizing" })).toBeNull();
    expect(messageHistorySnapshot({ ...paged, status: "live" })).toMatchObject({
      message: null,
      hasMoreHistory: true,
    });
    // A chat left a moment ago calls its copy live before it has caught up.
    const at = (startedAt: string) => ({
      ...paged,
      status: "live" as const,
      thread: {
        projection: {
          visibleTurnItems: [
            { item: { id: "last", type: "reasoning", startedAt: DateTime.makeUnsafe(startedAt) } },
          ],
        },
      } as unknown as (typeof kept)["thread"],
      sentAt: "2026-12-29T20:43:30.000Z",
      isPatient: true,
    });
    expect(
      messageHistorySnapshot({ ...at("2026-12-29T20:42:50.000Z"), isPatient: false }),
    ).toMatchObject({ message: null, isBehind: true });
    expect(messageHistorySnapshot(at("2026-12-29T20:42:50.000Z"))).toBeNull();
    expect(messageHistorySnapshot(at("2026-12-29T20:44:00.000Z"))).toMatchObject({
      message: null,
      hasMoreHistory: true,
    });
    expect(messageHistorySnapshot({ ...kept, status: "live" })).toMatchObject({
      message: null,
      hasMoreHistory: false,
    });
  });
});
