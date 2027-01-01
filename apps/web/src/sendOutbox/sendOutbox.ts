import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { StartThreadTurnInput } from "@t3tools/client-runtime/operations";
import { answerInMessage, type ThreadAnswer } from "@t3tools/client-runtime/state/thread-answers";
import { threadOutboxRetryDelayMs } from "@t3tools/client-runtime/state/thread-outbox";
import type { CommandId, EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { create } from "zustand";

import type {
  ComposerFileAttachment,
  ComposerImageAttachment,
  ComposerThreadTarget,
  DraftId,
} from "../composerDraftStore";
import type { SendOutboxStorage } from "./sendOutboxStorage";

/** Thread settings the message needs in place before it runs. */
export interface OutboxThreadSettings {
  readonly branch?: string;
  readonly runtimeMode?: RuntimeMode;
  readonly interactionMode?: ProviderInteractionMode;
}

export interface OutboxSend {
  /** The server answers a repeated command from its receipt, so a resend never sends twice. */
  readonly commandId: CommandId;
  /** Its context names attachments by their ids in the composer; delivery rebinds them. */
  readonly input: Omit<StartThreadTurnInput, "commandId" | "message" | "onSent"> & {
    readonly message: Omit<StartThreadTurnInput["message"], "attachments">;
  };
  readonly attachments: ReadonlyArray<ComposerImageAttachment | ComposerFileAttachment>;
  readonly settings: OutboxThreadSettings;
  /** Compacts the thread first, as its own message. */
  readonly compact: { readonly commandId: CommandId; readonly messageId: MessageId } | null;
  readonly draft: {
    readonly target: ComposerThreadTarget;
    readonly text: string;
    /** Set when the message starts the draft's thread. */
    readonly draftId: DraftId | null;
  };
}

export interface OutboxFailure {
  readonly reason: string;
  /** False when the server may have the message all the same, so a retry repeats the command. */
  readonly refused: boolean;
}

export interface OutboxEntry {
  readonly id: MessageId;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly createdAt: string;
  readonly text: string;
  /** Null for a message the server already queued, kept here only to take it back. */
  readonly send: OutboxSend | null;
  /** Set before the message first leaves. Until then removing it here is enough. */
  readonly attempted: boolean;
  readonly removing: boolean;
  readonly failure: OutboxFailure | null;
}

/**
 * What the user answers with messages that wait for their server. One that failed or that they take
 * back answers nothing.
 */
export const answersOnTheWay = (entries: ReadonlyArray<OutboxEntry>): ReadonlyArray<ThreadAnswer> =>
  entries.flatMap(({ id, environmentId, threadId, createdAt, send, failure, removing }) => {
    if (send === null || failure !== null || removing) return [];
    const { text, context } = send.input.message;
    return (
      answerInMessage({ environmentId, threadId, messageId: id, text, context, createdAt }) ?? []
    );
  });

export type OutboxAttempt =
  | { readonly status: "delivered" }
  /** The connection got in the way. */
  | { readonly status: "retry"; readonly failure: OutboxFailure }
  | { readonly status: "failed"; readonly failure: OutboxFailure; readonly cause: unknown }
  /** Another tab removed or delivered it. */
  | { readonly status: "gone" };

export type OutboxOutcome =
  | { readonly status: "delivered" }
  | { readonly status: "removed" }
  | { readonly status: "waiting" }
  | { readonly status: "failed"; readonly failure: OutboxFailure; readonly cause: unknown };

export interface SendOutboxDeps {
  readonly storage: SendOutboxStorage;
  readonly newCommandId: () => CommandId;
  readonly isConnected: (environmentId: EnvironmentId) => boolean;
  /** Calls back on every change of the environment's connection. */
  readonly watchConnection: (environmentId: EnvironmentId, changed: () => void) => () => void;
  /** `claim` marks the message as attempted, right before it leaves. False when it is gone. */
  readonly deliver: (
    entry: OutboxEntry & { readonly send: OutboxSend },
    claim: () => Promise<boolean>,
  ) => Promise<OutboxAttempt>;
  /** Takes back a message the server may have. */
  readonly withdraw: (
    entry: OutboxEntry,
  ) => Promise<"withdrawn" | "started" | { readonly retry: boolean; readonly reason: string }>;
  /** One tab at a time works on a thread. */
  readonly exclusively: <A>(threadKey: string, work: () => Promise<A>) => Promise<A>;
  /** The message left the outbox. `attended` when its sender still waits for the outcome. */
  readonly released: (
    entry: OutboxEntry,
    outcome: "delivered" | "removed",
    attended: boolean,
  ) => void;
  /** The agent had the message before it could be removed. */
  readonly removedTooLate: (entry: OutboxEntry) => void;
  /** A message failed with nobody waiting for its outcome. */
  readonly failedUnattended: (entry: OutboxEntry, failure: OutboxFailure) => void;
  /** Gives an entry read from storage previews this page can show. */
  readonly withPreviews: (entry: OutboxEntry) => OutboxEntry;
  readonly announce: (event: OutboxEvent) => void;
  readonly delay?: (attempt: number) => number;
}

export type OutboxEvent =
  | { readonly type: "changed" }
  | {
      readonly type: "gone";
      readonly id: MessageId;
      readonly outcome: "delivered" | "removed";
    };

export interface SendOutboxState {
  /** Oldest first. */
  readonly entries: ReadonlyArray<OutboxEntry>;
  /** Messages the user sees as waiting; the others are on their way. */
  readonly waitingIds: ReadonlySet<MessageId>;
}

/** A server that keeps failing a message without refusing it gets this many tries while connected. */
const MAX_CONNECTED_ATTEMPTS = 6;
const RESTART_WINDOW_MS = 60_000;

const threadKeyOf = (entry: Pick<OutboxEntry, "environmentId" | "threadId">) =>
  scopedThreadKey(entry);

/**
 * Holds every message sent here until its server confirms it, across reconnects and reloads.
 * Each thread's messages go out in order, one at a time.
 */
export function createSendOutbox(deps: SendOutboxDeps) {
  const useStore = create<SendOutboxState>(() => ({ entries: [], waitingIds: new Set() }));
  // Messages storage refused; they live in this tab only.
  const memoryOnly = new Set<MessageId>();
  const busyThreads = new Set<string>();
  const wakeThread = new Map<string, () => void>();
  const listeners = new Map<MessageId, Set<(outcome: OutboxOutcome) => void>>();

  const find = (id: MessageId) => useStore.getState().entries.find((entry) => entry.id === id);
  // The stored copy of an attachment has no preview of its own, so the listed one stays.
  const keepPreviews = (next: OutboxEntry, listed: OutboxEntry): OutboxEntry =>
    next.send && listed.send
      ? { ...next, send: { ...next.send, attachments: listed.send.attachments } }
      : next;
  const setEntry = (next: OutboxEntry) =>
    useStore.setState((state) => ({
      entries: state.entries.some((entry) => entry.id === next.id)
        ? state.entries.map((entry) => (entry.id === next.id ? keepPreviews(next, entry) : entry))
        : [...state.entries, next],
    }));
  const setWaiting = (id: MessageId, waiting: boolean) =>
    useStore.setState((state) => {
      if (state.waitingIds.has(id) === waiting) return state;
      const waitingIds = new Set(state.waitingIds);
      if (waiting) waitingIds.add(id);
      else waitingIds.delete(id);
      return { waitingIds };
    });
  const tell = (id: MessageId, outcome: OutboxOutcome) => {
    const waiting = listeners.get(id);
    if (waiting === undefined) return false;
    for (const listener of waiting) listener(outcome);
    return true;
  };
  const drop = (id: MessageId, outcome: "delivered" | "removed") => {
    const entry = find(id);
    memoryOnly.delete(id);
    if (entry === undefined) return;
    useStore.setState((state) => ({
      entries: state.entries.filter((candidate) => candidate.id !== id),
    }));
    setWaiting(id, false);
    deps.released(entry, outcome, listeners.has(id));
    tell(id, { status: outcome });
    listeners.delete(id);
  };
  /** The entry before the change, or undefined when another tab already took it. */
  const change = async (id: MessageId, apply: (entry: OutboxEntry) => OutboxEntry | null) => {
    if (!memoryOnly.has(id)) {
      const changed = await deps.storage.change(id, apply);
      if (changed === undefined) return undefined;
      if (changed.after !== null) setEntry(changed.after);
      return changed.before;
    }
    const before = find(id);
    if (before === undefined) return undefined;
    const after = apply(before);
    if (after !== null) setEntry(after);
    return before;
  };
  const settle = async (id: MessageId, outcome: "delivered" | "removed") => {
    // A copy left behind only repeats a command the server has already answered.
    await change(id, () => null).catch(() => undefined);
    drop(id, outcome);
    deps.announce({ type: "gone", id, outcome });
  };

  /** A server that is stopping can answer that it does not know; once it is back, it does. */
  const retryAfterRestart = ({ id, environmentId }: OutboxEntry) => {
    const failedAt = Date.now();
    let dropped = !deps.isConnected(environmentId);
    const unwatch = deps.watchConnection(environmentId, () => {
      if (!deps.isConnected(environmentId)) {
        dropped = true;
      } else if (dropped) {
        unwatch();
        // Later, the user has seen it fail and decides.
        const stillFailed = find(id)?.failure?.refused === false;
        if (stillFailed && Date.now() - failedAt < RESTART_WINDOW_MS) void retry(id);
      }
    });
  };

  const fail = async (id: MessageId, failure: OutboxFailure, cause: unknown) => {
    await change(id, (entry) => ({ ...entry, failure, removing: false }));
    setWaiting(id, true);
    const entry = find(id);
    if (entry && !failure.refused) retryAfterRestart(entry);
    if (!tell(id, { status: "failed", failure, cause }) && entry) {
      deps.failedUnattended(entry, failure);
    }
  };

  const untilWorthRetrying = (
    threadKey: string,
    environmentId: EnvironmentId,
    connectedAttempts: number,
  ) =>
    new Promise<{ readonly reconnected: boolean }>((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const wasConnected = deps.isConnected(environmentId);
      const finish = (reconnected: boolean) => {
        clearTimeout(timer);
        unwatch();
        wakeThread.delete(threadKey);
        resolve({ reconnected });
      };
      let dropped = !wasConnected;
      const unwatch = deps.watchConnection(environmentId, () => {
        if (!deps.isConnected(environmentId)) dropped = true;
        else if (dropped) finish(true);
      });
      wakeThread.set(threadKey, () => finish(false));
      if (wasConnected) {
        timer = setTimeout(
          () => finish(false),
          (deps.delay ?? threadOutboxRetryDelayMs)(connectedAttempts),
        );
      }
    });

  const removeAtServer = async (entry: OutboxEntry): Promise<"done" | "retry"> => {
    const result = await deps.withdraw(entry);
    if (typeof result === "object") {
      if (result.retry) return "retry";
      await fail(entry.id, { reason: result.reason, refused: false }, undefined);
      return "done";
    }
    await settle(entry.id, result === "started" ? "delivered" : "removed");
    if (result === "started") deps.removedTooLate(entry);
    return "done";
  };

  const sendOnce = async (entry: OutboxEntry, connectedAttempts: number) => {
    if (entry.send === null) return "done" as const;
    const attempt = await deps.deliver({ ...entry, send: entry.send }, async () => {
      const before = await change(entry.id, (current) =>
        current.removing ? current : { ...current, attempted: true },
      );
      return before !== undefined && !before.removing;
    });
    // Taken back while it was leaving: the next pass takes it back at the server.
    if (find(entry.id)?.removing === true && attempt.status !== "retry") return "done" as const;
    switch (attempt.status) {
      case "delivered":
        await settle(entry.id, "delivered");
        return "done" as const;
      case "gone":
        drop(entry.id, "removed");
        return "done" as const;
      case "failed":
        await fail(entry.id, attempt.failure, attempt.cause);
        return "done" as const;
      case "retry":
        if (connectedAttempts < MAX_CONNECTED_ATTEMPTS || find(entry.id)?.removing === true)
          return "retry" as const;
        await fail(entry.id, attempt.failure, undefined);
        return "done" as const;
    }
  };

  const nextOf = (threadKey: string) =>
    useStore
      .getState()
      .entries.find((entry) => threadKeyOf(entry) === threadKey && entry.failure === null);

  const run = async (threadKey: string) => {
    if (busyThreads.has(threadKey)) return wakeThread.get(threadKey)?.();
    busyThreads.add(threadKey);
    try {
      let current: MessageId | null = null;
      let connectedAttempts = 0;
      for (let entry = nextOf(threadKey); entry !== undefined; entry = nextOf(threadKey)) {
        if (entry.id !== current) connectedAttempts = 0;
        current = entry.id;
        const { environmentId } = entry;
        if (deps.isConnected(environmentId)) {
          connectedAttempts += 1;
          const next = entry;
          const attempts = connectedAttempts;
          const result = await deps.exclusively(threadKey, () =>
            next.removing ? removeAtServer(next) : sendOnce(next, attempts),
          );
          if (result === "done") continue;
        }
        // Everything behind it waits as well.
        for (const waiting of useStore.getState().entries) {
          if (threadKeyOf(waiting) !== threadKey) continue;
          setWaiting(waiting.id, true);
          tell(waiting.id, { status: "waiting" });
        }
        const { reconnected } = await untilWorthRetrying(
          threadKey,
          environmentId,
          connectedAttempts,
        );
        if (reconnected) connectedAttempts = 0;
      }
    } finally {
      busyThreads.delete(threadKey);
    }
  };
  const start = (entry: OutboxEntry) => {
    run(threadKeyOf(entry)).catch((error: unknown) => {
      console.error("[send-outbox] could not work through a thread's messages", error);
      // Its message must not look like it is on its way.
      setWaiting(entry.id, true);
      tell(entry.id, { status: "waiting" });
      setTimeout(() => start(entry), 5_000);
    });
  };

  const watch = (id: MessageId, accept: (outcome: OutboxOutcome) => boolean) =>
    new Promise<OutboxOutcome>((resolve) => {
      const listener = (outcome: OutboxOutcome) => {
        if (!accept(outcome)) return;
        const waiting = listeners.get(id);
        waiting?.delete(listener);
        if (waiting?.size === 0) listeners.delete(id);
        resolve(outcome);
      };
      listeners.set(id, (listeners.get(id) ?? new Set()).add(listener));
    });

  const retry = async (id: MessageId) => {
    const before = await change(id, (entry) => ({
      ...entry,
      failure: null,
      // The server remembers a refused command, so only a new one can go through.
      ...(entry.failure?.refused && entry.send
        ? {
            attempted: false,
            send: {
              ...entry.send,
              commandId: deps.newCommandId(),
              compact: entry.send.compact && {
                ...entry.send.compact,
                commandId: deps.newCommandId(),
              },
            },
          }
        : {}),
    }));
    if (before === undefined) return drop(id, "removed");
    setWaiting(id, false);
    start(before);
  };

  const reload = async () => {
    const stored = await deps.storage.load();
    const known = useStore.getState().entries;
    const added = stored
      .filter((entry) => !known.some((candidate) => candidate.id === entry.id))
      .map(deps.withPreviews);
    // Another tab's change to an entry this tab also lists, such as its removal.
    const merged = known.map((entry) => {
      const other = stored.find((candidate) => candidate.id === entry.id);
      return other ? keepPreviews(other, entry) : entry;
    });
    useStore.setState((state) => ({
      entries: [...merged, ...added].toSorted((left, right) =>
        left.createdAt < right.createdAt ? -1 : left.createdAt > right.createdAt ? 1 : 0,
      ),
      waitingIds: new Set([...state.waitingIds, ...added.map((entry) => entry.id)]),
    }));
    for (const entry of useStore.getState().entries) start(entry);
    return added;
  };

  return {
    useStore,
    find,
    /** Loads what an earlier page left behind and sends it. Returns those messages. */
    start: reload,
    /**
     * Takes over a message. `saved` resolves to whether it survives a reload. `settled` resolves
     * once the message is delivered, removed or failed, and unless `untilDelivered` also once it
     * has to wait, after which the outbox shows it.
     */
    enqueue: (
      entry: OutboxEntry,
      options: { readonly untilDelivered: boolean; readonly onWaiting?: () => void },
    ) => {
      const settled = watch(entry.id, (outcome) => {
        if (outcome.status === "waiting") options.onWaiting?.();
        return !(options.untilDelivered && outcome.status === "waiting");
      });
      memoryOnly.add(entry.id);
      setEntry(entry);
      const saved = deps.storage.put(entry).then(
        () => {
          // Removed before it was saved.
          if (!memoryOnly.delete(entry.id)) {
            void deps.storage.change(entry.id, () => null).catch(() => undefined);
          }
          deps.announce({ type: "changed" });
          return true;
        },
        (error: unknown) => {
          console.warn("[send-outbox] could not save a message; it lasts until a reload", error);
          return false;
        },
      );
      void saved.then(() => start(entry));
      return { saved, settled };
    },
    /** Lets go of a message whose text and files return to the composer. */
    release: async (id: MessageId) => {
      await change(id, () => null).catch(() => undefined);
      memoryOnly.delete(id);
      useStore.setState((state) => ({ entries: state.entries.filter((entry) => entry.id !== id) }));
      setWaiting(id, false);
      deps.announce({ type: "gone", id, outcome: "removed" });
    },
    /** Takes a message back. It is gone at once unless it may have reached the server. */
    remove: async (id: MessageId) => {
      const before = await change(id, (entry) =>
        entry.attempted || entry.send === null ? { ...entry, removing: true, failure: null } : null,
      );
      if (before === undefined) return drop(id, "removed");
      if (!before.attempted && before.send !== null) {
        drop(id, "removed");
        deps.announce({ type: "gone", id, outcome: "removed" });
        return;
      }
      deps.announce({ type: "changed" });
      start(before);
    },
    /** Takes back a message the server queued, once the server can be reached. */
    removeQueued: async (
      entry: Pick<OutboxEntry, "id" | "environmentId" | "threadId" | "createdAt" | "text">,
    ) => {
      const removal: OutboxEntry = {
        ...entry,
        send: null,
        attempted: true,
        removing: true,
        failure: null,
      };
      memoryOnly.add(removal.id);
      setEntry(removal);
      setWaiting(removal.id, true);
      await deps.storage.put(removal).then(
        () => memoryOnly.delete(removal.id),
        () => undefined,
      );
      deps.announce({ type: "changed" });
      start(removal);
    },
    retry,
    /** Another tab changed something. */
    received: (event: OutboxEvent) => {
      if (event.type === "gone") return drop(event.id, event.outcome);
      void reload().catch(() => undefined);
    },
    clearEnvironment: async (environmentId: EnvironmentId) => {
      const stored = await deps.storage.load().catch(() => []);
      for (const entry of [...useStore.getState().entries, ...stored]) {
        if (entry.environmentId !== environmentId) continue;
        await deps.storage.change(entry.id, () => null).catch(() => undefined);
        drop(entry.id, "removed");
      }
    },
  };
}

export type SendOutbox = ReturnType<typeof createSendOutbox>;
