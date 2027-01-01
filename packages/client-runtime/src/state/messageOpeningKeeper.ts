// oxlint-disable effecttsgo/global-timers -- Runs in the clients' own event loop, outside an Effect runtime.
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { scopedThreadKey } from "../environment/scoped.ts";
import { type MessageOpening, messageOpeningOf, setMessageOpenings } from "../messageOpenings.ts";
import { runAtomCommand } from "./runtime.ts";
import type { createThreadEnvironmentAtoms } from "./threads.ts";

export interface MessageToKeep {
  readonly threadRef: ScopedThreadRef;
  readonly messageId: string;
}

type Openings = ReadonlyArray<readonly [messageId: string, opening: MessageOpening]>;

interface KeptThread {
  readonly ref: ScopedThreadRef;
  /** Newest first. */
  wanted: ReadonlySet<string>;
  /** The server answered without these. */
  readonly absent: Set<string>;
  isRestored: boolean;
  isBusy: boolean;
  /** What left the lists is still stored. */
  isUntidy: boolean;
  failures: number;
}

/** More than a list shows before the user scrolls far. The rest open with what their row knows. */
const MAX_KEPT = 60;
/** A burst of new rows is read once. */
const SETTLE_MS = 400;
/** Long enough for the user to be done with a list they are working through. */
const TIDY_MS = 20_000;
const RETRY_MS = [5_000, 30_000, 120_000];

/**
 * Keeps the messages that rows on screen lead to on the device, with some of the conversation
 * before each, so that opening one needs no server. Only what is listed is kept, each message is
 * read once, and what leaves the lists goes.
 */
export function createMessageOpeningKeeper(input: {
  readonly read: (
    ref: ScopedThreadRef,
    messageIds: ReadonlyArray<string>,
  ) => Promise<{
    readonly openings: Openings;
    readonly absent: ReadonlyArray<string>;
    readonly answered: boolean;
  } | null>;
  readonly load: (ref: ScopedThreadRef) => Promise<Openings>;
  readonly save: (ref: ScopedThreadRef, openings: Openings) => void;
  readonly wait?: (ms: number) => Promise<void>;
}) {
  const { wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)) } = input;
  const lists = new Map<string, ReadonlyArray<MessageToKeep>>();
  const threads = new Map<string, KeptThread>();

  const missingOf = ({ ref, wanted, absent }: KeptThread) =>
    [...wanted].filter((id) => !absent.has(id) && messageOpeningOf(ref, id) === undefined);
  const keep = (thread: KeptThread, openings: Openings) => {
    setMessageOpenings(
      thread.ref,
      openings.filter(([messageId]) => thread.wanted.has(messageId)),
    );
  };
  const save = ({ ref, wanted }: KeptThread) =>
    input.save(
      ref,
      [...wanted].flatMap((messageId) => {
        const opening = messageOpeningOf(ref, messageId);
        return opening === undefined ? [] : [[messageId, opening] as const];
      }),
    );

  const tidy = async (thread: KeptThread) => {
    if (thread.isUntidy) return;
    thread.isUntidy = true;
    await wait(TIDY_MS);
    thread.isUntidy = false;
    // Before that, saving would drop what an earlier session kept.
    if (thread.isRestored) save(thread);
  };

  const work = async (thread: KeptThread) => {
    if (thread.isBusy) return;
    thread.isBusy = true;
    try {
      if (!thread.isRestored) {
        keep(thread, await input.load(thread.ref));
        thread.isRestored = true;
      }
      while (missingOf(thread).length > 0) {
        await wait(thread.failures === 0 ? SETTLE_MS : RETRY_MS[thread.failures - 1]!);
        const missing = missingOf(thread);
        if (missing.length === 0) break;
        const answer = await input.read(thread.ref, missing);
        if (answer !== null && answer.openings.length > 0) {
          keep(thread, answer.openings);
          save(thread);
        }
        for (const messageId of answer?.absent ?? []) thread.absent.add(messageId);
        if (answer?.answered) {
          thread.failures = 0;
        } else {
          thread.failures += 1;
          // The next change to the lists starts over.
          if (thread.failures > RETRY_MS.length) break;
        }
      }
    } finally {
      thread.isBusy = false;
    }
  };

  /** What one list shows now, newest first. Null once it closes. */
  return (list: string, messages: ReadonlyArray<MessageToKeep> | null): void => {
    if (messages === null) {
      // It can be back in a moment, so what it led to goes with the next change.
      lists.delete(list);
      return;
    }
    lists.set(list, messages);
    const wanted = new Map<string, { ref: ScopedThreadRef; ids: Set<string> }>();
    let count = 0;
    for (const { threadRef, messageId } of [...lists.values()].flat()) {
      if (count >= MAX_KEPT) break;
      const key = scopedThreadKey(threadRef);
      const thread = wanted.get(key) ?? { ref: threadRef, ids: new Set() };
      wanted.set(key, thread);
      if (thread.ids.has(messageId)) continue;
      thread.ids.add(messageId);
      count += 1;
    }
    for (const [key, thread] of threads) {
      const ids = wanted.get(key)?.ids ?? new Set<string>();
      const gone = [...thread.wanted].filter((id) => !ids.has(id));
      thread.wanted = ids;
      if (gone.length === 0) continue;
      for (const id of gone) thread.absent.delete(id);
      void tidy(thread);
      setMessageOpenings(
        thread.ref,
        gone.map((id) => [id, null]),
      );
    }
    for (const [key, { ref, ids }] of wanted) {
      const thread = threads.get(key) ?? {
        ref,
        wanted: ids,
        absent: new Set<string>(),
        isRestored: false,
        isBusy: false,
        isUntidy: false,
        failures: 0,
      };
      threads.set(key, thread);
      if (!thread.isBusy) thread.failures = 0;
      void work(thread);
    }
  };
}

/** The same with the commands of a phone app or the web one. */
export const createThreadMessageKeeper = (
  registry: AtomRegistry.AtomRegistry,
  commands: Pick<
    ReturnType<typeof createThreadEnvironmentAtoms>,
    "readMessageOpenings" | "loadMessageOpenings" | "saveMessageOpenings"
  >,
) => {
  const quietly = { reportFailure: false };
  return createMessageOpeningKeeper({
    read: async ({ environmentId, threadId }, messageIds) => {
      const target = { environmentId, input: { threadId, messageIds } };
      const result = await runAtomCommand(registry, commands.readMessageOpenings, target, quietly);
      return result._tag === "Success" ? result.value : null;
    },
    load: async ({ environmentId, threadId }) => {
      const target = { environmentId, input: { threadId } };
      const result = await runAtomCommand(registry, commands.loadMessageOpenings, target, quietly);
      return result._tag === "Success" ? result.value : [];
    },
    save: ({ environmentId, threadId }, openings) => {
      const target = { environmentId, input: { threadId, openings } };
      void runAtomCommand(registry, commands.saveMessageOpenings, target, quietly);
    },
  });
};
