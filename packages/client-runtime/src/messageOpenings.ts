import { MessageId, type ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type {
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { htmlRenderFromToolItem, sentMessageFromToolItem } from "@t3tools/shared/toolOutput";
import * as DateTime from "effect/DateTime";

import type { ThreadStructureTurnItem } from "./state/models.ts";
import { scopedThreadKey } from "./environment/scoped.ts";

type Row = OrchestrationV2ProjectedTurnItem;

/**
 * A message the user can open, with some of what came before it, on the device before they ask for
 * it. A chat shows it in the frame after the click and takes it over once it has loaded itself, so
 * neither the network nor a busy server is in between.
 */
export interface MessageOpening {
  readonly rows: ReadonlyArray<Row>;
}

/** What is known of a message from the row that leads to it. */
export interface OpenedMessage {
  readonly messageId: MessageId;
  /** As far as the row has it. */
  readonly text: string;
  /** When it was sent. */
  readonly at: string;
  readonly by?: "captain" | "user";
  /** The message itself, where the row came with it. */
  readonly item?: OrchestrationV2TurnItem | undefined;
}

/** A turn item that shows this message. */
export const isMessageItem = (
  item: OrchestrationV2TurnItem | ThreadStructureTurnItem,
  messageId: string,
): boolean =>
  (item.type === "proposed_plan" && item.id === messageId) ||
  ((item.type === "assistant_message" || item.type === "user_message") &&
    item.messageId === messageId) ||
  (item.type === "dynamic_tool" &&
    item.id === messageId &&
    item.status === "completed" &&
    (sentMessageFromToolItem(item) !== undefined || htmlRenderFromToolItem(item) !== undefined));

/** What an agent wrote in this message, as far as these rows have it. */
export const agentMessageText = (
  rows: ReadonlyArray<{ readonly item: OrchestrationV2TurnItem }>,
  messageId: string,
): string | undefined => {
  const item = rows.findLast((row) => isMessageItem(row.item, messageId))?.item;
  if (item?.type === "assistant_message") return item.text;
  return item?.type === "dynamic_tool" ? sentMessageFromToolItem(item) : undefined;
};

/** Whether the user has written, or was sent something, since this message. */
export const goesOnAfter = (
  rows: ReadonlyArray<{ readonly item: OrchestrationV2TurnItem | ThreadStructureTurnItem }>,
  messageId: string,
): boolean =>
  rows
    .slice(rows.findLastIndex(({ item }) => isMessageItem(item, messageId)) + 1)
    .some(({ item }) =>
      item.type === "user_message"
        ? item.createdBy === "user" && item.senderThreadId === undefined
        : item.type === "dynamic_tool" &&
          item.status === "completed" &&
          sentMessageFromToolItem(item) !== undefined,
    );

const openingKey = (ref: ScopedThreadRef, messageId: string) =>
  `${scopedThreadKey(ref)}\n${messageId}`;

const openings = new Map<string, MessageOpening>();
const listeners = new Set<() => void>();

export function subscribeMessageOpenings(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Undefined when nothing but its row is known of it. */
export const messageOpeningOf = (
  ref: ScopedThreadRef,
  messageId: string,
): MessageOpening | undefined => openings.get(openingKey(ref, messageId));

export function setMessageOpenings(
  ref: ScopedThreadRef,
  next: ReadonlyArray<readonly [messageId: string, opening: MessageOpening | null]>,
): void {
  for (const [messageId, opening] of next) {
    if (opening === null) openings.delete(openingKey(ref, messageId));
    else openings.set(openingKey(ref, messageId), opening);
  }
  if (next.length > 0) for (const listener of listeners) listener();
}

function itemFromText(
  threadId: ThreadId,
  { messageId, text, at, by }: OpenedMessage,
): OrchestrationV2TurnItem {
  const time = DateTime.makeUnsafe(at);
  const base = {
    threadId,
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 0,
    status: "completed",
    title: null,
    startedAt: time,
    completedAt: time,
    updatedAt: time,
  } as const;
  return by === "user"
    ? {
        ...base,
        id: TurnItemId.make(`turn-item:message:${messageId}`),
        type: "user_message",
        messageId: MessageId.make(messageId),
        inputIntent: "turn_start",
        createdBy: "user",
        creationSource: "server",
        text,
        attachments: [],
      }
    : {
        ...base,
        id: TurnItemId.make(messageId),
        type: "dynamic_tool",
        toolName: "mcp__t3-code__message_user",
        input: {},
        output: { sentMessage: text },
      };
}

/** The message alone, for a chat that has not loaded and has nothing kept of it. */
export function openingFromRow(threadId: ThreadId, message: OpenedMessage): MessageOpening {
  const item = message.item ?? itemFromText(threadId, message);
  return {
    rows: [
      {
        position: 0,
        visibility: "local",
        sourceThreadId: threadId,
        sourceItemId: item.id,
        item,
      },
    ],
  };
}

/** What the user has to read before a message to know what it is about. */
const MESSAGES_BEFORE = 8;
const ROWS_BEFORE = 60;
/** And enough after it to scroll on through while the rest of the chat is on its way. */
const MESSAGES_AFTER = 5;
const ROWS_AFTER = 40;

const isMessage = ({ item }: Row) =>
  item.type === "user_message" ||
  item.type === "assistant_message" ||
  (item.type === "dynamic_tool" && sentMessageFromToolItem(item) !== undefined);

const isSent = ({ item }: Row) =>
  item.type === "dynamic_tool" && sentMessageFromToolItem(item) !== undefined;

/**
 * Whether these rows go back as far as what was kept, so that nothing the reader has on screen goes
 * missing when they take over from it.
 */
export function goesBackAsFar(
  rows: ReadonlyArray<{ readonly item: { readonly id: string } }>,
  { rows: kept }: MessageOpening,
): boolean {
  // A chat that answers with sent messages shows what else the agent wrote as work, which can wait.
  const answersWithSent = kept.some(isSent);
  const first = kept.find(
    (row) => isMessage(row) && !(answersWithSent && row.item.type === "assistant_message"),
  )?.item.id;
  return first === undefined || rows.some(({ item }) => item.id === first);
}

/** How far from `at` that many messages reach, one way. */
function reach(rows: ReadonlyArray<Row>, at: number, step: 1 | -1, messages: number, max: number) {
  let end = at;
  let seen = 0;
  while (rows[end + step] !== undefined && Math.abs(end - at) < max && seen < messages) {
    end += step;
    if (isMessage(rows[end]!)) seen += 1;
  }
  return end;
}

/** The message and some of the conversation around it, or null where these rows do not have it. */
export function openingAmong(rows: ReadonlyArray<Row>, messageId: string): MessageOpening | null {
  const at = rows.findIndex(({ item }) => isMessageItem(item, messageId));
  if (at === -1) return null;
  return {
    rows: rows.slice(
      reach(rows, at, -1, MESSAGES_BEFORE, ROWS_BEFORE),
      reach(rows, at, 1, MESSAGES_AFTER, ROWS_AFTER) + 1,
    ),
  };
}
