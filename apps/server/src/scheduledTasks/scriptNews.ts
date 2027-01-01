import { CommandId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2Run,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

import { STEP_NODE_ITEM_TYPES } from "../orchestration-v2/threadHistoryPaging.ts";

const MINUTE_MS = 60_000;
const RETRY_MIN_MS = MINUTE_MS;
const RETRY_MAX_MS = 4 * 60 * MINUTE_MS;
const RETRY_WINDOW_MS = 24 * 60 * MINUTE_MS;

/** The most of a script's output that a message quotes, in bytes. */
export const INLINE_OUTPUT_BYTES = 32 * 1024;
/** Longer output also goes into a file, so that any message can quote less of it. */
export const FILED_OUTPUT_BYTES = 4 * 1024;

const WholeOutput = Schema.Struct({
  /** The file it is in, or null when that could not be written. */
  path: Schema.NullOr(Schema.String),
  /** How much the script printed. */
  bytes: Schema.Int,
  /** The file holds only the first megabyte. */
  partial: Schema.Boolean,
});
export type WholeOutput = typeof WholeOutput.Type;

const NewsItem = Schema.Struct({
  id: Schema.Int,
  foundAt: Schema.String,
  /** What the script printed, or its beginning, or null when it only said that the work is due. */
  output: Schema.NullOr(Schema.String),
  /** Set for output over `FILED_OUTPUT_BYTES`. */
  whole: Schema.optionalKey(WholeOutput),
  /** `output` is only the beginning of what the script printed. */
  cut: Schema.optionalKey(Schema.Boolean),
  /** A model still has to say whether this needs a run. */
  untriaged: Schema.Boolean,
  triage: Schema.NullOr(Schema.String),
  /** The daily limit that ended the check with this. */
  limit: Schema.NullOr(Schema.Literals(["wakes", "questions"])),
  /** When a run first failed to bring this to an agent. */
  failedSince: Schema.NullOr(Schema.String),
});
export type NewsItem = typeof NewsItem.Type;

const SentNews = Schema.Struct({
  itemIds: Schema.Array(Schema.Int),
  commandId: CommandId,
  messageId: MessageId,
  /** Unknown until the dispatch answers. The command's receipt names it too. */
  threadId: Schema.NullOr(ThreadId),
  /** The run ended without an agent reading it. */
  lost: Schema.Boolean,
  /** The thread this run opened has its workspace, so the next try can go there. */
  reusable: Schema.Boolean,
});
export type SentNews = typeof SentNews.Type;

/**
 * What a check's script reported and no agent has read yet, oldest first. A script remembers its
 * news as told once it has printed it, so this is the only copy. At most one run at a time brings
 * it, which keeps the order.
 */
export const ScriptNews = Schema.Struct({
  nextId: Schema.Int,
  items: Schema.Array(NewsItem),
  sent: Schema.NullOr(SentNews),
  retryAt: Schema.NullOr(Schema.String),
  /** What nobody could be given for a day, each until the schedule's owner has it. */
  givenUp: Schema.Array(
    Schema.Struct({ at: Schema.String, error: Schema.String, message: Schema.String }),
  ),
});
export type ScriptNews = typeof ScriptNews.Type;

export const NO_NEWS: ScriptNews = {
  nextId: 1,
  items: [],
  sent: null,
  retryAt: null,
  givenUp: [],
};

/** At most `maxBytes` from the start, up to the end of a line unless that gives up half of it. */
const beginningOf = (text: string, maxBytes: number): string => {
  const bytes = Buffer.from(text);
  if (bytes.byteLength <= maxBytes) return text;
  let end = maxBytes;
  while ((bytes[end]! & 0xc0) === 0x80) end -= 1;
  const lineEnd = bytes.lastIndexOf("\n", end);
  return bytes.toString("utf8", 0, lineEnd >= maxBytes / 2 ? lineEnd : end);
};

/** Long output quoted only up to `maxBytes`. */
export const shortened = <Item extends Pick<NewsItem, "output" | "whole" | "cut">>(
  item: Item,
  maxBytes: number,
): Item => {
  if (item.output === null || item.whole === undefined) return item;
  const output = beginningOf(item.output, maxBytes);
  return output === item.output ? item : { ...item, output, cut: true };
};

export const addNews = (
  news: ScriptNews,
  item: Pick<NewsItem, "foundAt" | "output" | "whole" | "cut" | "untriaged">,
): ScriptNews => {
  const last = news.items.at(-1);
  // Two calls to do the same work, with nothing to add, are one.
  if (item.output === null && last?.output === null && !isOnItsWay(news, last)) return news;
  return {
    ...news,
    nextId: news.nextId + 1,
    items: [
      ...news.items,
      { ...item, id: news.nextId, triage: null, limit: null, failedSince: null },
    ],
  };
};

const isOnItsWay = ({ sent }: ScriptNews, item: NewsItem) =>
  sent !== null && !sent.lost && sent.itemIds.includes(item.id);

/** The check stopped at a daily limit, which its thread hears with whatever it found last. */
export const limitNews = (
  news: ScriptNews,
  limit: NonNullable<NewsItem["limit"]>,
  foundAt: string,
): ScriptNews => {
  if (news.items.some((item) => item.limit !== null)) return news;
  const last = news.items.at(-1);
  // A run already on its way does not say it, so the limit needs an entry of its own.
  const open =
    last !== undefined && !isOnItsWay(news, last)
      ? news
      : addNews(news, { foundAt, output: null, untriaged: false });
  return {
    ...open,
    items: open.items.map((item, index) =>
      index === open.items.length - 1 ? { ...item, limit } : item,
    ),
  };
};

/**
 * The news with only these items left. Until the last of them is gone, one says that a limit
 * stopped the check: a paused check's news goes out for that reason alone.
 */
const withItems = (news: ScriptNews, items: ReadonlyArray<NewsItem>): ScriptNews => {
  const limit = news.items.find((item) => item.limit !== null)?.limit ?? null;
  return {
    ...news,
    items:
      limit === null || items.some((item) => item.limit !== null)
        ? items
        : items.map((item, index) => (index === items.length - 1 ? { ...item, limit } : item)),
  };
};

/** The check was turned on again, so nobody needs to hear that it is paused. */
export const withoutLimit = (news: ScriptNews): ScriptNews => ({
  ...news,
  items: news.items.flatMap((item) =>
    item.limit === null ? [item] : item.output === null ? [] : [{ ...item, limit: null }],
  ),
});

/** The model's answer for everything it was asked about: what to add, or null to drop it. */
export const triagedNews = (
  news: ScriptNews,
  ids: ReadonlyArray<number>,
  answer: string | null,
): ScriptNews =>
  withItems(
    news,
    news.items.flatMap((item) =>
      !ids.includes(item.id)
        ? [item]
        : answer === null
          ? []
          : [{ ...item, untriaged: false, triage: item.id === ids.at(-1) ? answer : null }],
    ),
  );

/** Lets these reach an agent without a model's answer. */
export const passedNews = (news: ScriptNews, ids: ReadonlyArray<number>): ScriptNews => ({
  ...news,
  items: news.items.map((item) => (ids.includes(item.id) ? { ...item, untriaged: false } : item)),
});

export const sentNews = (
  news: ScriptNews,
  run: Pick<SentNews, "itemIds" | "commandId" | "messageId">,
): ScriptNews => ({
  ...news,
  sent: { ...run, threadId: null, lost: false, reusable: false },
  retryAt: null,
});

/** Changes the run on its way, unless another one took its place meanwhile. */
const whileSent = (
  news: ScriptNews,
  commandId: CommandId,
  change: (sent: SentNews) => ScriptNews,
): ScriptNews => (news.sent?.commandId === commandId ? change(news.sent) : news);

export const newsReached = (news: ScriptNews, commandId: CommandId, threadId: ThreadId) =>
  whileSent(news, commandId, (sent) => ({ ...news, sent: { ...sent, threadId } }));

export const newsRead = (news: ScriptNews, commandId: CommandId) =>
  whileSent(news, commandId, (sent) => ({
    ...withItems(
      news,
      news.items.filter((item) => !sent.itemIds.includes(item.id)),
    ),
    sent: null,
    retryAt: null,
  }));

/** The run lives on after all, such as through the thread's own Retry. */
export const newsStillOpen = (news: ScriptNews, commandId: CommandId) =>
  whileSent(news, commandId, (sent) =>
    sent.lost ? { ...news, sent: { ...sent, lost: false }, retryAt: null } : news,
  );

/**
 * Hands out everything except what a run is bringing right now. A run that has prepared its message
 * but not claimed it with `sentNews` finds its items gone.
 */
export const takeNews = (news: ScriptNews) => {
  const under = news.sent?.lost === false ? news.sent : null;
  const waiting = news.items.filter((item) => under?.itemIds.includes(item.id) !== true);
  return {
    news: { ...news, items: news.items.filter((item) => !waiting.includes(item)), givenUp: [] },
    waiting,
    under,
  };
};

/** The server stopped before the run's command was accepted, so nothing was tried yet. */
export const newsNeverSent = (news: ScriptNews, commandId: CommandId) =>
  whileSent(news, commandId, (sent) =>
    sent.threadId === null ? { ...news, sent: null, retryAt: null } : news,
  );

/**
 * These could not be brought to an agent. The next try waits as long as they have already waited,
 * between a minute and four hours, or until a used-up plan starts over. What a day of that did not
 * deliver is given up.
 */
export const postponeNews = (
  news: ScriptNews,
  ids: ReadonlyArray<number>,
  failure: { readonly now: string; readonly resetAt: string | null },
): { readonly news: ScriptNews; readonly givenUp: ReadonlyArray<NewsItem> } => {
  const nowMs = Date.parse(failure.now);
  const waitedMs = (item: NewsItem) => nowMs - Date.parse(item.failedSince ?? failure.now);
  const failed = news.items.map((item) =>
    ids.includes(item.id) ? { ...item, failedSince: item.failedSince ?? failure.now } : item,
  );
  const givenUp = failed.filter((item) => waitedMs(item) >= RETRY_WINDOW_MS);
  const items = failed.filter((item) => !givenUp.includes(item));
  const pauseMs = Math.min(Math.max(RETRY_MIN_MS, ...items.map(waitedMs)), RETRY_MAX_MS);
  const resetMs = failure.resetAt === null ? Number.NaN : Date.parse(failure.resetAt) + MINUTE_MS;
  const retryMs = nowMs + pauseMs;
  return {
    news: {
      ...withItems(news, items),
      sent: items.length === 0 ? null : news.sent,
      retryAt:
        items.length === 0
          ? null
          : DateTime.formatIso(
              DateTime.makeUnsafe(resetMs > nowMs && resetMs < retryMs ? resetMs : retryMs),
            ),
    },
    givenUp,
  };
};

/** The run failed without an agent reading its message. */
export const newsLost = (
  news: ScriptNews,
  commandId: CommandId,
  failure: Parameters<typeof postponeNews>[2] & { readonly reusable: boolean },
): ReturnType<typeof postponeNews> => {
  const { sent } = news;
  return sent === null || sent.commandId !== commandId || sent.lost
    ? { news, givenUp: [] }
    : postponeNews(
        { ...news, sent: { ...sent, lost: true, reusable: failure.reusable } },
        sent.itemIds,
        failure,
      );
};

/** Kinds of thread items that show a model at work. */
export const AGENT_STEP_TYPES = [...STEP_NODE_ITEM_TYPES, "subagent"] as const;
const AGENT_STEPS: ReadonlySet<string> = new Set(AGENT_STEP_TYPES);
const REFUSAL_TEXT_MS = 1_000;

/**
 * Whether the run's agent did anything after `afterOrdinal`, which proves that it read the prompt.
 * A provider that refuses a turn can put its own error into the chat as an answer ("API Error:
 * Connection refused"): the only item of the run, written in the moment that the run fails.
 */
export const agentActed = (
  run: Pick<OrchestrationV2Run, "id" | "status" | "completedAt">,
  turnItems: ReadonlyArray<OrchestrationV2TurnItem>,
  nowMs: number,
  afterOrdinal = Number.NEGATIVE_INFINITY,
): boolean => {
  const steps = turnItems.filter(
    (item) =>
      item.runId === run.id &&
      item.providerTurnId !== null &&
      item.ordinal > afterOrdinal &&
      AGENT_STEPS.has(item.type),
  );
  const [only, ...more] = steps;
  if (only === undefined) return false;
  return !(
    more.length === 0 &&
    only.type === "assistant_message" &&
    // One that still runs may be about to fail with it.
    (run.status === "failed" || run.completedAt === null) &&
    only.startedAt !== null &&
    (run.completedAt === null ? nowMs : DateTime.toEpochMillis(run.completedAt)) -
      DateTime.toEpochMillis(only.startedAt) <
      REFUSAL_TEXT_MS
  );
};
