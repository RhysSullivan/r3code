import {
  COMPOSER_CONTEXT_MAX_RECORDS,
  type ComposerContextRecord,
} from "@t3tools/contracts/composerContext";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { leadingAssistantCitation } from "@t3tools/shared/assistantCitations";
import { draftKeyOfQueuedMessage, type QueuedThreadMessage } from "./threadOutboxModel.ts";
import { replyingToOne } from "./replyText.ts";
import { mergeSavedDraftAttachments } from "./savedDrafts.ts";
import type { MessageId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { scopedThreadKey } from "../environment/scoped.ts";
import { threadOutboxRetryDelayMs } from "./threadOutbox.ts";
import type { createThreadOutboxManager } from "./threadOutboxManager.ts";
import type { QueueEntry } from "./threadOutboxModel.ts";

export type DeliveryResult =
  | { kind: "retry" }
  | { kind: "accepted" }
  | { kind: "rejected"; reason: string; blockedByBackgroundWork?: boolean };

/** A thread has one owner of its head, including during durable writes and withdrawal.
 * Other chats proceed independently. An acknowledged send only retries local removal. */
export function createWaitingMessages<Entry extends QueueEntry>(options: {
  registry: AtomRegistry.AtomRegistry;
  manager: ReturnType<typeof createThreadOutboxManager<Entry>>;
  ready: (entry: Entry) => Atom.Atom<boolean>;
  send: (
    entry: Entry,
    markAttempted: (change: (latest: Entry) => Entry) => Promise<void>,
  ) => Promise<DeliveryResult>;
  withdraw: (entry: Entry) => Promise<void>;
  removed: (
    entry: Entry,
    recovered: boolean,
    refusal?: Extract<DeliveryResult, { kind: "rejected" }>,
  ) => void;
  retryAfter: (ms: number, run: () => void) => void;
  report: (error: unknown) => void;
}) {
  const { manager, registry } = options;
  const claims = new Set<MessageId>();
  const dispatching = Atom.family((_id: MessageId) => Atom.make(false).pipe(Atom.keepAlive));
  const retries = new Map<MessageId, number>();
  const sleeping = Atom.make<ReadonlySet<MessageId>>(new Set<MessageId>()).pipe(Atom.keepAlive);
  const finished = new Map<MessageId, Exclude<DeliveryResult, { kind: "retry" }>>();
  const current = manager.queuedMessagesByThreadKeyAtom;
  // Taken back to edit, which a removal that only works on a retry still has to know.
  const edits = new Set<MessageId>();
  const recovering = new Set<MessageId>();
  const isRecovering = (id: MessageId) => recovering.has(id);
  const heads = Atom.make((get) => {
    const waiting = get(sleeping);
    return Object.values(get(current)).flatMap((queue) => {
      const first = queue[0];
      return first &&
        !waiting.has(first.messageId) &&
        (finished.has(first.messageId) || get(options.ready(first)))
        ? [first]
        : [];
    });
  });
  const newest = (entry: Entry) => {
    const queue = registry.get(current)[scopedThreadKey(entry)];
    return queue?.find((candidate) => candidate.messageId === entry.messageId);
  };
  /** The message once it is on disk. An upload that finishes meanwhile replaces the entry. */
  async function confirm(message: Entry) {
    let entry = newest(message);
    while (entry && !(await manager.confirmQueued(entry))) entry = newest(entry);
    return entry;
  }
  function retry(entry: Entry) {
    const id = entry.messageId;
    const attempt = (retries.get(id) ?? 0) + 1;
    retries.set(id, attempt);
    registry.update(sleeping, (held) => new Set([...held, id]));
    options.retryAfter(threadOutboxRetryDelayMs(attempt), () =>
      registry.update(sleeping, (held) => {
        const next = new Set(held);
        next.delete(id);
        return next;
      }),
    );
  }
  /** Whether the message was still there to remove. */
  async function retire(message: Entry, result: Exclude<DeliveryResult, { kind: "retry" }>) {
    const id = message.messageId;
    const recover = result.kind === "rejected";
    if (recover) recovering.add(id);
    try {
      for (let entry = newest(message); entry; entry = newest(entry)) {
        const held = entry;
        const removed = await manager.remove(
          held,
          manager.revisionOf(id),
          () => newest(held) === held,
        );
        // An upload that finished during the removal changed the message, so take that one.
        if (!removed) continue;
        const editing = edits.delete(id);
        retries.delete(id);
        finished.delete(id);
        options.removed(held, recover, !editing && result.kind === "rejected" ? result : undefined);
        return true;
      }
      return false;
    } finally {
      recovering.delete(id);
    }
  }
  async function deliver(first: Entry) {
    const id = first.messageId;
    if (claims.has(id)) return;
    claims.add(id);
    registry.set(dispatching(id), true);
    let entry = first;
    try {
      const queued = await confirm(entry);
      if (!queued) return;
      entry = queued;
      const result =
        finished.get(id) ??
        (await options.send(entry, async (change) => {
          if (!(await manager.modify(id, change))) throw new Error("The waiting message changed.");
        }));
      if (result.kind === "retry") {
        retry(entry);
        return;
      }
      finished.set(id, result);
      await retire(entry, result);
    } catch (error) {
      options.report(error);
      retry(entry);
    } finally {
      claims.delete(id);
      registry.set(dispatching(id), false);
    }
  }
  async function edit(message: Entry) {
    const id = message.messageId;
    if (claims.has(id) || finished.get(id)?.kind === "accepted") return false;
    claims.add(id);
    try {
      const entry = await confirm(message);
      if (!entry) return false;
      if (!finished.has(id)) await options.withdraw(entry);
      const result = { kind: "rejected", reason: "" } as const;
      finished.set(id, result);
      edits.add(id);
      try {
        return await retire(entry, result);
      } catch (error) {
        retry(entry);
        throw error;
      }
    } finally {
      claims.delete(id);
      const head = registry.get(heads).find((candidate) => candidate.messageId === id);
      if (head) void deliver(head);
    }
  }
  return {
    isRecovering,
    dispatching,
    edit,
    start: () =>
      registry.subscribe(
        heads,
        (entries) => {
          for (const entry of entries) void deliver(entry);
        },
        { immediate: true },
      ),
  };
}

interface ComposerDraft {
  readonly text: string;
  readonly records: readonly ComposerContextRecord[];
}
export function putAhead(
  draft: ComposerDraft,
  text: string,
  records: ReadonlyArray<ComposerContextRecord>,
): ComposerDraft {
  return {
    ...draft,
    text:
      text === "" || draft.text === text
        ? draft.text
        : draft.text === ""
          ? text
          : `${text}\n\n${draft.text}`,
    records: [
      ...records,
      ...draft.records.filter(
        (record) => !records.some((restored) => restored.contextId === record.contextId),
      ),
    ],
  };
}

/** Puts `later` behind what `draft` holds. */
export function putBehind(draft: ComposerDraft | undefined, later: ComposerDraft): ComposerDraft {
  return draft
    ? { ...draft, ...putAhead(later, draft.text, draft.records) }
    : { text: later.text, records: later.records };
}

type LiveFiles<File> = Record<
  string,
  {
    readonly environmentId: EnvironmentId;
    readonly attachments: ReadonlyArray<File>;
  }
>;

// Only a recovery can authorize consuming a suffix. A user edit, even one ending in
// the same words, creates another draft and must survive the earlier send.
const recoveredAhead = new WeakMap<ComposerDraft, { sentText: string; remaining: ComposerDraft }>();

/** `saved` in front of what was typed before it could be read. A send of those words leaves it. */
export function recoverSavedDraft<Draft extends ComposerDraft>(saved: Draft, typed: Draft): Draft {
  const merged = { ...saved, ...putAhead(typed, saved.text, saved.records) };
  if (typed.text && saved.text && typed.text !== saved.text)
    recoveredAhead.set(merged, { sentText: typed.text, remaining: saved });
  return merged;
}

export function applyTransfer<File extends { readonly id: string }>(
  change: {
    readonly kind: "write" | "remove" | "recover";
    readonly entry: Pick<
      QueuedThreadMessage,
      "environmentId" | "threadId" | "text" | "answers" | "context"
    > & { readonly attachments: readonly File[] };
    /** The draft that was sent. `later` was typed after Send was pressed and stays, in its draft. */
    readonly consume?:
      | {
          readonly key: string;
          readonly text: string;
          readonly later?: (ComposerDraft & { readonly key: string }) | undefined;
        }
      | undefined;
  },
  current: Record<string, ComposerDraft>,
  files: LiveFiles<File>,
) {
  const { consume, entry } = change;
  if (consume) {
    const { key, text, later } = consume;
    const draft = current[key];
    const recovered = draft && recoveredAhead.get(draft);
    const isRecovered = recovered !== undefined && recovered.sentText === text;
    if (isRecovered) current[key] = recovered.remaining;
    else if (draft?.text === text) delete current[key];
    if (later && (isRecovered || draft?.text === text))
      current[later.key] = putBehind(current[later.key], later);
    const ids = new Set(entry.attachments.map((file) => file.id));
    const remaining = files[key]?.attachments.filter((file) => !ids.has(file.id));
    if (remaining?.length)
      files[key] = { environmentId: entry.environmentId, attachments: remaining };
    else delete files[key];
  }
  if (change.kind !== "recover") return;
  const key = draftKeyOfQueuedMessage(entry);
  const draft = current[key] ?? { text: "", records: [] };
  const original = leadingAssistantCitation(entry.text);
  const next = leadingAssistantCitation(draft.text);
  const sameAnswer =
    original.quote && original.quote.citation.messageId === next.quote?.citation.messageId;
  const newer = sameAnswer ? { ...draft, text: draft.text.slice(next.length) } : draft;
  const restored = putAhead(newer, entry.text, entry.context?.records ?? []);
  if (restored.records.length > COMPOSER_CONTEXT_MAX_RECORDS)
    throw new Error("Remove some context before recovering this message.");
  const merged = { ...restored, text: replyingToOne(restored.text) };
  if (draft.text) {
    recoveredAhead.set(merged, {
      sentText: draft.text,
      remaining: { text: entry.text, records: entry.context?.records ?? [] },
    });
  }
  current[key] = merged;
  if (entry.attachments.length)
    files[key] = {
      environmentId: entry.environmentId,
      attachments: mergeSavedDraftAttachments(entry.attachments, files[key]?.attachments ?? []),
    };
}
