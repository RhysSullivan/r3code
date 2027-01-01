// oxlint-disable effecttsgo/global-timers -- Runs in the clients' own event loop, outside an Effect runtime.
import type { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import type * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { isMessageItem } from "../messageOpenings.ts";
import type { MissedMessageReason } from "../threadMessageJump.ts";
import { runAtomCommand } from "./runtime.ts";
import type { createThreadEnvironmentAtoms } from "./threadCommands.ts";
import type { createEnvironmentThreadDetailAtoms } from "./threadDetail.ts";

type ThreadDetails = ReturnType<typeof createEnvironmentThreadDetailAtoms>;
type LoadEarlierHistory = ReturnType<typeof createThreadEnvironmentAtoms>["loadEarlierHistory"];
type HistoryPageResult = Effect.Success<ReturnType<LoadEarlierHistory["run"]>>;

/** Whether the message a chat is to show is in its loaded history, after paging toward it. */
export type MessageHistory =
  | { readonly _tag: "loading" }
  | { readonly _tag: "found" }
  | { readonly _tag: "failed"; readonly why: MissedMessageReason | "notAssistant" };

export interface MessageHistorySnapshot {
  readonly message: "assistant" | "other" | null;
  readonly hasMoreHistory: boolean;
  /** Loaded deferred turn folds; a page that opens one made progress toward the message. */
  readonly deferredTurnFolds: number;
  /** The message was sent after everything loaded, so the end of the chat is still on its way. */
  readonly isBehind?: true;
}

const MAX_PAGES = 20;
const FIRST_PAUSE_MS = 100;
const LONGEST_PAUSE_MS = 5_000;
/** How long a chat that calls itself live may take to bring a message newer than all it has. */
const CATCH_UP_MS = 3_000;
const HISTORY_LOAD_ERROR = "Could not load history.";

/**
 * Pages history toward a message until it is loaded or the thread runs out of history. A page that
 * does not arrive is asked for again: a slow or lost connection says nothing about the message.
 * `readThread` resolves once the thread detail is settled (loaded and no history page in flight),
 * or with null when the signal aborts.
 */
export async function loadMessageHistory(input: {
  readonly signal: AbortSignal;
  readonly readThread: () => Promise<MessageHistorySnapshot | null>;
  readonly loadThrough: () => Promise<HistoryPageResult>;
  /** The user's own messages count too. */
  readonly anyAuthor?: boolean;
  readonly pause?: (ms: number) => Promise<void>;
}): Promise<Exclude<MessageHistory, { readonly _tag: "loading" }> | { readonly _tag: "aborted" }> {
  const { pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = input;
  let attempts = 0;
  let pauses = 0;
  const waitLonger = () =>
    pause(Math.min(FIRST_PAUSE_MS * 2 ** Math.min(pauses++, 10), LONGEST_PAUSE_MS));
  let folds = Number.POSITIVE_INFINITY;
  while (true) {
    if (input.signal.aborted) return { _tag: "aborted" };
    const thread = await input.readThread();
    if (thread === null || input.signal.aborted) return { _tag: "aborted" };
    if (thread.message === "assistant" || (thread.message === "other" && input.anyAuthor === true))
      return { _tag: "found" };
    if (thread.message === "other") return { _tag: "failed", why: "notAssistant" };
    if (!thread.hasMoreHistory) {
      if (!thread.isBehind) return { _tag: "failed", why: "gone" };
      await waitLonger();
      continue;
    }
    // A jump opens a couple of folds at a time, so newer folds would use up the budget. Steps
    // that open folds only shrink the count and end on their own; only the rest count.
    if (thread.deferredTurnFolds >= folds) attempts += 1;
    folds = thread.deferredTurnFolds;
    if (attempts >= MAX_PAGES) return { _tag: "failed", why: "load" };
    const result = await input.loadThrough();
    if (input.signal.aborted) return { _tag: "aborted" };
    if (result._tag === "error" || result._tag === "noop") {
      // The connection is gone or slow. Or there is more, but the store was not ready for it: the
      // thread has only just opened, or a newer copy replaced the one this page was asked for.
      attempts -= 1;
      await waitLonger();
    } else pauses = 0;
  }
}

type ThreadDetail<K extends "quietThreadAtom" | "historyAtom" | "statusAtom"> = Atom.Type<
  ReturnType<ThreadDetails[K]>
>;

/**
 * The thread as `loadMessageHistory` reads it, or null while it is still settling. One that failed
 * to load is: its stream tries again by itself.
 */
export function messageHistorySnapshot(input: {
  readonly thread: ThreadDetail<"quietThreadAtom">;
  readonly history: ThreadDetail<"historyAtom">;
  readonly status: ThreadDetail<"statusAtom">;
  readonly messageId: string;
  readonly sentAt?: string | undefined;
  /** Wait for a message newer than the copy, rather than page back from there. */
  readonly isPatient?: boolean;
}): MessageHistorySnapshot | null {
  if (input.history.loading) return null;
  if (input.thread === null) {
    return input.status === "deleted"
      ? { message: null, hasMoreHistory: false, deferredTurnFolds: 0 }
      : null;
  }
  // Older pages merge into the visible turn items, not the message list.
  const item = input.thread.projection.visibleTurnItems.find(({ item }) =>
    isMessageItem(item, input.messageId),
  )?.item;
  const deferredTurnFolds = input.thread.projection.visibleTurnItems.filter(
    (row) => row.item.deferredWork?.deferredTurn === true,
  ).length;
  const hasMoreHistory =
    input.history.hasMoreHistory || (input.history.gaps?.length ?? 0) > 0 || deferredTurnFolds > 0;
  // Until the server has answered, this is the copy kept from last time. A chat left a moment ago
  // calls that copy live. The message can be newer, and then it is on its way, while paging back
  // from there reads the whole chat for nothing.
  const isBehind =
    item === undefined &&
    input.status !== "deleted" &&
    endsBefore(input.thread.projection.visibleTurnItems, input.sentAt);
  if (item === undefined && input.status !== "deleted" && input.status !== "live") return null;
  if (isBehind && input.isPatient === true) return null;
  return {
    message: item === undefined ? null : item.type === "user_message" ? "other" : "assistant",
    // A message the thread lacks can also sit in a gap a jump left or inside a deferred turn fold.
    hasMoreHistory,
    deferredTurnFolds,
    ...(isBehind ? { isBehind } : {}),
  };
}

/** `AbortSignal.timeout` and `any`, which React Native has not. */
function timeoutSignal(ms: number, parent: AbortSignal): AbortSignal {
  const controller = new AbortController();
  const stop = () => {
    clearTimeout(timer);
    parent.removeEventListener("abort", stop);
    controller.abort();
  };
  const timer = setTimeout(stop, ms);
  parent.addEventListener("abort", stop);
  return controller.signal;
}

function endsBefore(
  rows: NonNullable<ThreadDetail<"quietThreadAtom">>["projection"]["visibleTurnItems"],
  sentAt: string | undefined,
): boolean {
  if (sentAt === undefined) return false;
  const newest = rows.findLast(({ item }) => item.startedAt !== null)?.item.startedAt;
  return newest == null || DateTime.toEpochMillis(newest) < Date.parse(sentAt);
}

function waitForSettledThread(
  registry: AtomRegistry.AtomRegistry,
  atom: Atom.Atom<MessageHistorySnapshot | null>,
  signal: AbortSignal,
): Promise<MessageHistorySnapshot | null> {
  return new Promise((resolve) => {
    let unsubscribe: (() => void) | null = null;
    let settled = false;
    const finish = (value: MessageHistorySnapshot | null) => {
      if (settled) return;
      settled = true;
      unsubscribe?.();
      signal.removeEventListener("abort", onAbort);
      resolve(value);
    };
    const onAbort = () => finish(null);
    const check = (value: MessageHistorySnapshot | null) => {
      if (value !== null) finish(value);
    };
    signal.addEventListener("abort", onAbort);
    unsubscribe = registry.subscribe(atom, check);
    if (settled) unsubscribe();
    else check(registry.get(atom));
  });
}

/** One request to show a message. Plain-object keys compare structurally, so one is one procedure. */
export interface MessageHistoryKey {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly messageId: MessageId;
  /** The user's own messages count too. */
  readonly anyAuthor: boolean;
  /** When it was sent, where that is known. */
  readonly sentAt?: string | undefined;
}

/** Mounting one starts paging; unmounting it stops that. */
export const createMessageHistoryAtom = (input: {
  readonly details: Pick<ThreadDetails, "quietThreadAtom" | "historyAtom" | "statusAtom">;
  readonly loadEarlierHistory: LoadEarlierHistory;
}) =>
  Atom.family(
    ({ key, environmentId, threadId, messageId, anyAuthor, sentAt }: MessageHistoryKey) => {
      const ref = { environmentId, threadId };
      const threadAtom = input.details.quietThreadAtom(ref);
      const historyAtom = input.details.historyAtom(ref);
      const statusAtom = input.details.statusAtom(ref);
      const settledThreadAtom = (isPatient: boolean) =>
        Atom.make((get) =>
          messageHistorySnapshot({
            thread: get(threadAtom),
            history: get(historyAtom),
            status: get(statusAtom),
            messageId,
            sentAt,
            isPatient,
          }),
        );
      const caughtUpAtom = settledThreadAtom(true);
      const anyAtom = settledThreadAtom(false);
      return Atom.make((get): MessageHistory => {
        let isPatient = sentAt !== undefined;
        const controller = new AbortController();
        get.addFinalizer(() => controller.abort());
        void loadMessageHistory({
          signal: controller.signal,
          anyAuthor,
          readThread: async () => {
            if (isPatient) {
              const limit = timeoutSignal(CATCH_UP_MS, controller.signal);
              const thread = await waitForSettledThread(get.registry, caughtUpAtom, limit);
              if (thread !== null || controller.signal.aborted) return thread;
              // It is no newer than the chat after all, or no longer in it.
              isPatient = false;
            }
            return waitForSettledThread(get.registry, anyAtom, controller.signal);
          },
          loadThrough: async () => {
            const result = await runAtomCommand(
              get.registry,
              input.loadEarlierHistory,
              { environmentId, input: { threadId, throughEntryId: messageId, detach: true } },
              { label: "load history for a message", reportFailure: false },
            );
            return result._tag === "Success"
              ? result.value
              : { _tag: "error", message: HISTORY_LOAD_ERROR };
          },
        }).then((outcome) => {
          if (outcome._tag !== "aborted") get.setSelf(outcome);
        });
        return { _tag: "loading" };
      }).pipe(Atom.withLabel(`message-history:${key}`));
    },
  );
