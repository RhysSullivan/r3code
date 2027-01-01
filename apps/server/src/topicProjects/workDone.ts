import {
  type EnvironmentId,
  MessageId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type { ThreadUserNotification } from "@t3tools/contracts/orchestrationV2";
import { ResponsibilityId } from "@t3tools/contracts/responsibility";
import type { ActivityChange, ActivityOverview } from "@t3tools/contracts/activityChange";
import { NotificationNeed } from "@t3tools/contracts/notificationNeed";
import { alsoInProjects } from "@t3tools/contracts/topicProjectSlug";
import { WorkDoneId, type WorkDoneOverview } from "@t3tools/contracts/workDone";
import {
  SettledAs,
  WORK_DONE_PAGE_SIZE,
  WorkDoneEntry,
  type WorkDoneList,
  workDoneListedAt,
} from "@t3tools/contracts/workDoneEntry";
import { isQuestion, titleFromStatement, titleFromText } from "@t3tools/shared/notificationTitle";
import * as Schema from "effect/Schema";

/** Years of work for a busy project. The chat keeps the messages of what drops out. */
const MAX_ENTRIES = 3_000;
const OPENING_CHARS = 90;
const LISTED = 8;
/** As long as a thread without news stays open. */
const AUTO_SETTLE_MS = 7 * 24 * 60 * 60 * 1000;

const WorkDoneMessage = Schema.Struct({
  itemId: TurnItemId,
  runId: Schema.NullOr(RunId),
  /** `news` is the captain's, `reply` what the user wrote back, `answer` what it said to that. */
  type: Schema.Literals(["news", "reply", "answer"]),
  at: Schema.String,
  /** A reply to something from before the latest news, which it therefore need not answer. */
  isAside: Schema.optionalKey(Schema.Literal(true)),
  /** A reply that waits in the queue, or until the agent looks up from its work. */
  isPending: Schema.optionalKey(Schema.Literal(true)),
  /** Of a reply: its message, and a digest of its words, which the user can change in the queue. */
  written: Schema.optionalKey(Schema.Struct({ messageId: MessageId, digest: Schema.String })),
  /** What a chat opens it by and quotes it as, where that is not its item: an ordinary reply. */
  messageId: Schema.optionalKey(MessageId),
});
export type WorkDoneMessage = typeof WorkDoneMessage.Type;

/** How the captain knows that what it says is true for the user now. */
export const WorkDoneProof = Schema.Union([
  /** T3 Code found `contains` at this address itself. */
  Schema.Struct({ url: Schema.String, contains: Schema.String, checkedAt: Schema.String }),
  Schema.Struct({ seen: Schema.String }),
]);
export type WorkDoneProof = typeof WorkDoneProof.Type;

/** A reply of the user that its agent has not answered for good. See `ReplyAnswers.ts`. */
const OwedReply = Schema.Struct({
  itemId: TurnItemId,
  at: Schema.String,
  /** The answer they were alerted to, which said that there is more to come. */
  toldItemId: Schema.optionalKey(TurnItemId),
  toldAt: Schema.optionalKey(Schema.String),
  /** What its agent said since that answers nothing, such as "on it". */
  heldBack: Schema.optionalKey(Schema.Array(TurnItemId)),
  /** Its agent was asked for the answer once. */
  remindedAt: Schema.optionalKey(Schema.String),
  /** The user was told that there is none. One that comes later still belongs to it. */
  gaveUpAt: Schema.optionalKey(Schema.String),
});
export type OwedReply = typeof OwedReply.Type;

const StoredEntry = Schema.Struct({
  id: WorkDoneId,
  threadId: ThreadId,
  messages: Schema.Array(WorkDoneMessage),
  /** How its latest news begins, for the captain to know it by. */
  opening: Schema.String,
  title: WorkDoneEntry.fields.title,
  isInProgress: WorkDoneEntry.fields.isInProgress,
  /** Its latest news is a problem, and nothing has said yet that it is fixed. */
  isProblem: Schema.optionalKey(Schema.Literal(true)),
  /** Its agent goes on once the user replied to it or settled it. */
  waits: Schema.optionalKey(Schema.Literal(true)),
  /** Its agent needs nothing from the user any more. */
  isWithdrawn: Schema.optionalKey(Schema.Literal(true)),
  responsibilities: Schema.optionalKey(Schema.Array(ResponsibilityId)),
  settledAs: Schema.optionalKey(SettledAs),
  /** When the user answered the question of a problem that is not fixed yet, so it stays open. */
  answeredAt: Schema.optionalKey(Schema.String),
  ...alsoInProjects,
  proof: Schema.optionalKey(WorkDoneProof),
  settledAt: WorkDoneEntry.fields.settledAt,
  /** The user's reply that settled it, while nothing shows that its agent has it. What it was before. */
  unread: Schema.optionalKey(
    Schema.Struct({
      itemId: TurnItemId,
      title: Schema.optionalKey(Schema.String),
      waits: Schema.optionalKey(Schema.Literal(true)),
    }),
  ),
  owed: Schema.optionalKey(OwedReply),
  /** Its latest news is what T3 Code or its agent made of the answer to a reply of the user. */
  answer: WorkDoneEntry.fields.answer,
  /** What was found of a message: what it needs from the user, if anything. */
  need: Schema.optionalKey(
    Schema.Struct({ itemId: TurnItemId, kind: Schema.optionalKey(NotificationNeed) }),
  ),
  /** Settled only because the user read the answer as it came in, before it was clear if it needs them. */
  isJustRead: Schema.optionalKey(Schema.Literal(true)),
  /** What was found of news that came after the user was done with it: whether they must act on it. */
  weighed: Schema.optionalKey(Schema.Struct({ itemId: TurnItemId, needsUser: Schema.Boolean })),
  /** The news on its way brings it back where the user is done with it. See `bringsBack`. */
  isBack: Schema.optionalKey(Schema.Literal(true)),
  unsettledAt: WorkDoneEntry.fields.unsettledAt,
  snoozed: WorkDoneEntry.fields.snoozed,
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type StoredWorkDone = typeof StoredEntry.Type;

export const WorkDoneState = Schema.Struct({
  version: Schema.Literal(1),
  nextId: Schema.Int,
  /** Oldest first. */
  entries: Schema.Array(StoredEntry),
  seenAt: Schema.optionalKey(Schema.String),
});
export type WorkDoneState = typeof WorkDoneState.Type;

export const NO_WORK_DONE: WorkDoneState = { version: 1, nextId: 1, entries: [] };

export interface WorkDoneNews {
  /** The entry this is the newer word on. Without it the news starts one. */
  readonly id?: string | undefined;
  readonly threadId: ThreadId;
  readonly text: string;
  readonly title?: string | undefined;
  readonly isInProgress: boolean;
  readonly responsibilities?: ReadonlyArray<string> | undefined;
  readonly alsoIn?: ReadonlyArray<string> | undefined;
  readonly proof?: WorkDoneProof | undefined;
  /** Something went wrong for the user, so it does not wait for their snooze to end. */
  readonly isProblem?: boolean | undefined;
  /** The agent stops here until the user replied to it or settled it. */
  readonly waits?: boolean | undefined;
  readonly isWithdrawn?: boolean | undefined;
}

export const isShown = (entry: StoredWorkDone) =>
  entry.messages.some(({ type }) => type === "news");
/** The message its row opens. */
export const latestNews = ({ messages }: Pick<StoredWorkDone, "messages">) =>
  messages.findLast(({ type }) => type === "news");

const PICTURE = /!\[[^\]]*\]\([^)]*\)/gu;
const openingOf = (text: string) => {
  const line = text.replace(PICTURE, " ").replace(/\s+/gu, " ").trim();
  return line.length <= OPENING_CHARS ? line : `${line.slice(0, OPENING_CHARS).toWellFormed()}…`;
};

const changeEntry = (
  state: WorkDoneState,
  id: string,
  change: (entry: StoredWorkDone) => StoredWorkDone,
): WorkDoneState => {
  const entries = state.entries.map((entry) => (entry.id === id ? change(entry) : entry));
  return entries.some((entry, index) => entry !== state.entries[index])
    ? { ...state, entries }
    : state;
};

const withoutEntries = (
  state: WorkDoneState,
  isGone: (entry: StoredWorkDone) => boolean,
): WorkDoneState =>
  state.entries.some(isGone)
    ? { ...state, entries: state.entries.filter((entry) => !isGone(entry)) }
    : state;

/** The latest of some entries that the user has not dealt with yet. */
export const openIn = (
  entries: ReadonlyArray<StoredWorkDone>,
  isMeant: (entry: StoredWorkDone) => boolean,
): StoredWorkDone | undefined =>
  entries.findLast((entry) => entry.settledAt === undefined && isMeant(entry));

/** The entries of a chat that wait for the user, who just wrote there. */
export const waitingIn = (
  { entries }: WorkDoneState,
  threadId: ThreadId,
): ReadonlyArray<StoredWorkDone> =>
  entries.filter((entry) => entry.threadId === threadId && entry.waits === true);

/** What the user knows as a problem, for as long as they would expect to hear that it is fixed. */
export const openProblems = (
  { entries }: WorkDoneState,
  threadId: ThreadId,
  now: string,
): ReadonlyArray<StoredWorkDone> =>
  entries.filter(
    (entry) =>
      entry.isProblem === true &&
      entry.threadId === threadId &&
      Date.parse(entry.updatedAt) + AUTO_SETTLE_MS > Date.parse(now),
  );

/** What a new problem may be another try at, when it does not say what it is about. */
export const mayRepeat = (
  state: WorkDoneState,
  news: Pick<WorkDoneNews, "id" | "threadId" | "isProblem" | "responsibilities">,
  now: string,
): ReadonlyArray<StoredWorkDone> =>
  news.isProblem === true &&
  news.id === undefined &&
  (news.responsibilities === undefined || news.responsibilities.length === 0)
    ? openProblems(state, news.threadId, now)
    : [];

/** The latest of some entries that is about one of these responsibilities. */
export const aboutTheSame = (
  entries: ReadonlyArray<StoredWorkDone>,
  responsibilities: ReadonlyArray<string> = [],
  except?: string,
): StoredWorkDone | undefined =>
  entries.findLast(
    (entry) =>
      entry.id !== except && entry.responsibilities?.some((id) => responsibilities.includes(id)),
  );

/**
 * What the user is done with stays so, whatever its agent has to add: it only gets the newer words.
 * It comes back for what they have to do or decide, or when something broke: a problem they put away
 * is over for them, so another one under it is new.
 */
const bringsBack = ({ waits, title = "", isProblem, isWithdrawn }: WorkDoneNews) =>
  isWithdrawn !== true && (waits === true || isProblem === true || isQuestion(title));

/** The entry the user is done with, where this news has the title they know. It must say what is new. */
export const sameAgain = (state: WorkDoneState, news: WorkDoneNews): StoredWorkDone | undefined =>
  state.entries.find(
    (entry) =>
      entry.id === news.id &&
      entry.settledAt !== undefined &&
      // They wait to hear back on it.
      entry.owed === undefined &&
      news.isWithdrawn !== true &&
      // Older ones have no title, and the row shows how they begin.
      isAlike(entry.title ?? titleFromText(entry.opening), news.title),
  );
const isAlike = (left: string, right = "") =>
  left.trim().toLowerCase() === right.trim().toLowerCase();

/** The open news of a chat under the same title. A thread that is stuck says the same over and over. */
export const saidAlready = (
  entries: ReadonlyArray<StoredWorkDone>,
  title: string,
): StoredWorkDone | undefined =>
  title === ""
    ? undefined
    : openIn(
        entries,
        (entry) =>
          entry.waits !== true &&
          entry.isProblem !== true &&
          entry.isWithdrawn !== true &&
          isAlike(entry.title ?? "", title),
      );

/** Whether the user is done with an entry, and the news on its way does not change that. */
export const staysSettled = ({ entries }: WorkDoneState, id: string): boolean =>
  entries.some(
    (entry) => entry.id === id && entry.settledAt !== undefined && entry.isBack !== true,
  );

/**
 * Takes down news the captain is sending. A new problem updates an open one about the same thing,
 * and never one the user is done with. The entry shows once `addMessage` has its message. Undefined
 * when there is no entry of that id.
 */
export function announce(
  state: WorkDoneState,
  news: WorkDoneNews,
  now: string,
): { readonly state: WorkDoneState; readonly id: string } | undefined {
  const details = {
    opening: openingOf(news.text),
    ...(news.title === undefined ? {} : { title: news.title }),
    ...(news.isInProgress ? { isInProgress: true as const } : {}),
    ...(news.isProblem === true ? { isProblem: true as const } : {}),
    ...(news.waits === true ? { waits: true as const } : {}),
    ...(news.isWithdrawn === true ? { isWithdrawn: true as const } : {}),
    ...(news.proof === undefined ? {} : { proof: news.proof }),
  };
  const known =
    news.id ??
    (news.isProblem === true
      ? aboutTheSame(
          openProblems(state, news.threadId, now).filter(
            ({ settledAt }) => settledAt === undefined,
          ),
          news.responsibilities,
        )?.id
      : undefined);
  if (known === undefined) {
    const id = `w${state.nextId}`;
    const { responsibilities = [], alsoIn = [] } = news;
    const entry: StoredWorkDone = {
      id,
      threadId: news.threadId,
      messages: [],
      ...details,
      ...(responsibilities.length === 0 ? {} : { responsibilities }),
      ...(alsoIn.length === 0 ? {} : { alsoIn }),
      createdAt: now,
      updatedAt: now,
    };
    return {
      id,
      state: {
        ...state,
        nextId: state.nextId + 1,
        entries: withEntry(withoutTakenOver(state.entries, news), entry),
      },
    };
  }
  if (!state.entries.some(({ id }) => id === known)) return undefined;
  return {
    id: known,
    state: changeEntry(
      state,
      known,
      ({
        isInProgress: _progress,
        isProblem: _problem,
        waits: _waits,
        isWithdrawn: _withdrawn,
        proof: _proof,
        isBack: _back,
        unread: _unread,
        answer: _answer,
        ...entry
      }) => ({
        ...(news.isProblem === true ? awake(entry) : entry),
        ...details,
        // What they wrote back to is not over for them before they have the answer. If they put it
        // away since, only the answer itself brings it back.
        ...(bringsBack(news) ||
        (entry.owed !== undefined &&
          news.isWithdrawn !== true &&
          (entry.settledAt === undefined || entry.settledAs === "answered"))
          ? { isBack: true as const }
          : {}),
        ...(news.responsibilities === undefined
          ? {}
          : {
              responsibilities: [
                ...new Set([...(entry.responsibilities ?? []), ...news.responsibilities]),
              ],
            }),
        ...(news.alsoIn === undefined ? {} : { alsoIn: news.alsoIn }),
      }),
    ),
  };
}

/** A problem the user put away is told of in the new one from now on, so only that has to be fixed. */
const withoutTakenOver = (
  entries: ReadonlyArray<StoredWorkDone>,
  { threadId, isProblem, responsibilities = [] }: WorkDoneNews,
): ReadonlyArray<StoredWorkDone> =>
  isProblem !== true
    ? entries
    : entries.map((entry) => {
        if (
          entry.isProblem !== true ||
          entry.settledAt === undefined ||
          entry.threadId !== threadId ||
          aboutTheSame([entry], responsibilities) === undefined
        ) {
          return entry;
        }
        const { isProblem: _, ...rest } = entry;
        return rest;
      });

const awake = <Entry extends Pick<StoredWorkDone, "snoozed">>({
  snoozed: _,
  ...entry
}: Entry): Omit<Entry, "snoozed"> => entry;

const unsettled = ({
  settledAt: _,
  settledAs: __,
  isJustRead: ___,
  ...entry
}: StoredWorkDone): StoredWorkDone => entry;

const unweighed = ({ weighed: _, ...entry }: StoredWorkDone): StoredWorkDone => entry;

const settled = (entry: StoredWorkDone, at: string, settledAs?: SettledAs): StoredWorkDone => ({
  ...unweighed(awake(unsettled(entry))),
  settledAt: at,
  ...(settledAs === undefined ? {} : { settledAs }),
});

/** They had it in front of them, so it waits for nothing, unless it turns out to need them. */
const justRead = (entry: StoredWorkDone, at: string): StoredWorkDone =>
  isAsking(entry) ? entry : { ...settled(entry, at), isJustRead: true };

const notWaiting = <Entry extends Pick<StoredWorkDone, "waits">>({
  waits: _,
  ...entry
}: Entry): Omit<Entry, "waits"> => entry;

const asksOpenly = ({ waits, title = "" }: StoredWorkDone) => waits === true || isQuestion(title);

/** Nothing it said since the user answered its question was looked at yet. */
const isAnswered = (entry: StoredWorkDone) =>
  entry.answeredAt !== undefined && entry.answeredAt >= (latestNews(entry)?.at ?? "");

/**
 * What its latest news needs from the user, for as long as they did nothing about it. Its agent says
 * so by waiting or by the title, and a model says what it is and finds what neither of them tells.
 */
export const needOf = (entry: StoredWorkDone): NotificationNeed | undefined => {
  const { isWithdrawn, answer, need } = entry;
  // That there is no answer is all the row says then.
  if (isAnswered(entry) || isWithdrawn === true || answer?.isMissing === true) {
    return undefined;
  }
  const found = need?.itemId === latestNews(entry)?.itemId ? need?.kind : undefined;
  return found ?? (asksOpenly(entry) ? "reply" : undefined);
};

/** Whether it needs something from the user. */
export const isAsking = (entry: StoredWorkDone) => needOf(entry) !== undefined;

/** The same while it is among what is open. */
export const standsOpen = (entry: StoredWorkDone, now: string) =>
  isAsking(entry) && !isSettledEntry(entry, now);

/** A problem that is not fixed yet, once its question is done: it stays, but looks like none. */
const withoutItsQuestion = (
  { title, settledAs: _, ...entry }: StoredWorkDone,
  at: string,
  /** When the user did not answer it here. */
  settledAs?: SettledAs,
): StoredWorkDone => {
  const kept = isQuestion(title ?? titleFromText(entry.opening))
    ? titleFromStatement(entry.opening)
    : title;
  return {
    ...entry,
    ...(kept === undefined ? {} : { title: kept }),
    answeredAt: at,
    ...(settledAs === undefined ? {} : { settledAs }),
  };
};

const isAskingProblem = (entry: StoredWorkDone) => entry.isProblem === true && isAsking(entry);

/** An entry once the user wrote back about its question. */
const repliedTo = (entry: StoredWorkDone, at: string): StoredWorkDone =>
  notWaiting(
    isAskingProblem(entry) ? withoutItsQuestion(entry, at) : settled(entry, at, "answered"),
  );

/** Its question is done already, and nothing about that fixes it. */
const isAnsweredProblem = (entry: StoredWorkDone) => entry.isProblem === true && isAnswered(entry);

/** The entry whose question was asked again in another message. The user did nothing with it. */
export const replaced = (entry: StoredWorkDone, at: string): StoredWorkDone => {
  if (isAnsweredProblem(entry)) return entry;
  return isAskingProblem(entry)
    ? notWaiting(withoutItsQuestion(entry, at, "replaced"))
    : notWaiting(settled(entry, at, "replaced"));
};

/** The entry once the user answered the same question elsewhere. */
export const answeredElsewhere = (
  entry: StoredWorkDone,
  at: string,
  /** Its agent hears of it there. */
  isHeard: boolean,
): StoredWorkDone => {
  if (!isAskingProblem(entry)) return settledElsewhere(entry, at, isHeard);
  const done = withoutItsQuestion(entry, at, "elsewhere");
  return isHeard ? notWaiting(done) : done;
};

/** The entry once the user dealt with the same question elsewhere. Null brings it back. */
export const settledElsewhere = (
  entry: StoredWorkDone,
  at: string | null,
  /** Its agent hears of it there. */
  isHeard: boolean,
): StoredWorkDone => {
  if (at === null) return unsettled(entry);
  const done = settled(entry, at, "elsewhere");
  return isHeard ? notWaiting(done) : done;
};

/** Changes some entries, and gives the same state back when nothing changed. */
export const mapEntries = (
  state: WorkDoneState,
  change: (entry: StoredWorkDone) => StoredWorkDone,
): WorkDoneState => {
  const entries = state.entries.map(change);
  return entries.some((entry, index) => entry !== state.entries[index])
    ? { ...state, entries }
    : state;
};

/**
 * What each chat last had for the user: the one its agent waits for, or else the latest. One the
 * user is done with stays, so that the alert about it neither changes its words nor comes again.
 */
export const latestNotifications = (
  { entries }: WorkDoneState,
  now: string,
): ReadonlyMap<ThreadId, ThreadUserNotification> => {
  const latest = new Map<ThreadId, ThreadUserNotification>();
  const open = new Map<ThreadId, number>();
  const needs = new Map<ThreadId, NonNullable<ThreadUserNotification["needs"]>>();
  const told = new Map<ThreadId, NonNullable<ThreadUserNotification["news"]>>();
  for (const entry of entries) {
    const { id, threadId, title, updatedAt: at, messages, settledAt } = entry;
    const news = messages.findLast(({ type }) => type === "news");
    if (news === undefined) continue;
    if (settledAt === undefined) open.set(threadId, (open.get(threadId) ?? 0) + 1);
    const kind = standsOpen(entry, now) ? needOf(entry) : undefined;
    if (kind !== undefined) {
      const messageId = MessageId.make(openedAs(news));
      needs.set(threadId, [...(needs.get(threadId) ?? []), { messageId, kind }]);
    }
    const waits = entry.waits === true && settledAt === undefined;
    if (!waits && settledAt === undefined && at >= (told.get(threadId)?.at ?? "")) {
      told.set(threadId, { at, ...(title === undefined ? {} : { title }) });
    }
    const known = latest.get(threadId);
    if (known !== undefined && !waits && (known.waits === true || known.at > at)) continue;
    latest.set(threadId, {
      id,
      at,
      ...(title === undefined ? {} : { title }),
      ...(news.runId === null ? {} : { runId: news.runId }),
      ...(waits ? { waits } : {}),
      ...(settledAt === undefined ? {} : { settled: true }),
    });
  }
  return new Map(
    [...latest].map(([threadId, one]) => {
      const needed = needs.get(threadId);
      const news = told.get(threadId);
      return [
        threadId,
        {
          ...one,
          open: open.get(threadId) ?? 0,
          ...(needed === undefined ? {} : { needs: needed }),
          ...(one.waits === true && news !== undefined && news.at > one.at ? { news } : {}),
        },
      ];
    }),
  );
};

/** One the user settled while its agent waited for them, and who has to hear of it. */
export interface SettledWait {
  readonly id: string;
  readonly threadId: ThreadId;
  /** The linked environment its thread is in. */
  readonly environmentId?: EnvironmentId;
  /** What its agent knows it by, as part of a sentence. */
  readonly named: string;
  /** The user dealt with the same question in another place. */
  readonly isElsewhere?: true;
  readonly settledAt: string;
}

/** One the user took back or snoozed since is not among them. */
export const settledWaits = ({ entries }: WorkDoneState): ReadonlyArray<SettledWait> =>
  entries.flatMap((entry) => {
    const { id, threadId, title, opening, waits, settledAs } = entry;
    const doneAt = doneAtOf(entry);
    if (waits !== true || doneAt === undefined) return [];
    return [
      {
        id,
        threadId,
        named: `your notification ${JSON.stringify(title ?? opening)}`,
        settledAt: doneAt,
        ...(settledAs === "elsewhere" ? { isElsewhere: true as const } : {}),
      },
    ];
  });

/** When the user was done with what it asks, which a problem that is not fixed outlasts. */
export const doneAtOf = (entry: StoredWorkDone) =>
  entry.settledAt ?? (isAnswered(entry) ? entry.answeredAt : undefined);

/** Its agent was woken, unless the user did something else with it in the meantime. */
export const markWoken = (state: WorkDoneState, wait: SettledWait): WorkDoneState =>
  changeEntry(state, wait.id, (entry) =>
    doneAtOf(entry) === wait.settledAt ? notWaiting(entry) : entry,
  );

/**
 * What the user did with entries in Activity. A snoozed one is open again at its time, whatever it
 * was before.
 */
export const changeActivity = (
  state: WorkDoneState,
  change: ActivityChange,
  at: string,
): WorkDoneState =>
  change.workDone.reduce(
    (changed, id) =>
      changeEntry(changed, id, ({ unread, ...entry }) => {
        switch (change.type) {
          case "settle":
            return settled(entry, at);
          case "unsettle":
            return { ...unsettled(entry), unsettledAt: at };
          case "restore":
            return unsettled(entry);
          case "snooze":
            return { ...unsettled(entry), snoozed: { until: change.until, at } };
          case "wake":
            return { ...awake(entry), ...(unread === undefined ? {} : { unread }) };
        }
      }),
    state,
  );

/** Newer word can ask something else, or nothing. */
const withoutQuestion = ({ answeredAt: _, ...entry }: StoredWorkDone): StoredWorkDone => entry;

/**
 * The latest news, until it is known what it needs from the user. Of what they are done with, only
 * news that came after that.
 */
export const newsToWeigh = (entry: StoredWorkDone): WorkDoneMessage | undefined => {
  const { settledAt, isWithdrawn, answer, isJustRead, need, weighed: back } = entry;
  const news = latestNews(entry);
  if (news === undefined || isWithdrawn === true || answer?.isMissing === true) return undefined;
  const isWeighed =
    need?.itemId === news.itemId || (settledAt !== undefined && back?.itemId === news.itemId);
  const isDone =
    settledAt === undefined ? isAnswered(entry) : settledAt >= news.at && isJustRead !== true;
  return isWeighed || isDone ? undefined : news;
};

/** News that nobody weighed for so long stays where it is. It would only surprise them by now. */
const WEIGHED_FOR_MS = 60 * 60 * 1000;

/** The same for what may still be marked, or brought back. */
export const freshToWeigh = (entry: StoredWorkDone, now: string): WorkDoneMessage | undefined => {
  const news = newsToWeigh(entry);
  const isOpen = entry.settledAt === undefined && !isSettledEntry(entry, now);
  return news !== undefined && (isOpen || Date.parse(news.at) + WEIGHED_FOR_MS >= Date.parse(now))
    ? news
    : undefined;
};

/** The entry once that is known. News the user must act on brings it back. */
export const weighed = (
  entry: StoredWorkDone,
  itemId: TurnItemId,
  kind: NotificationNeed | undefined,
): StoredWorkDone => {
  if (newsToWeigh(entry)?.itemId !== itemId) return entry;
  const need = { itemId, ...(kind === undefined ? {} : { kind }) };
  if (entry.settledAt === undefined) return { ...entry, need };
  const needsUser = kind !== undefined;
  return { ...(needsUser ? unsettled(entry) : entry), need, weighed: { itemId, needsUser } };
};

const withNews = (
  { isBack, unread: _, answer: __, ...rest }: StoredWorkDone,
  { itemId, at }: WorkDoneMessage,
): StoredWorkDone => {
  const { owed } = rest;
  // Its agent sent the answer itself, unless it only says that the work goes on. `ReplyAnswers`
  // then looks whether it is one, and whether that was all.
  const isAnswer = owed !== undefined && owed.at < at && rest.isInProgress !== true;
  const entry: StoredWorkDone = isAnswer
    ? { ...rest, answer: { itemId, replyId: owed.itemId } }
    : rest;
  return {
    ...withoutQuestion(
      entry.isWithdrawn === true
        ? settled(entry, at)
        : entry.settledAt === undefined || isBack === true
          ? unsettled(entry)
          : entry,
    ),
    updatedAt: at,
  };
};

/**
 * Adds a message of the chat to an entry. Only the captain's news moves the entry up, and brings it
 * back once it is settled if there is a reason to. The user's reply settles it, and what the
 * captain says to that does not change that.
 */
export const addMessage = (
  state: WorkDoneState,
  id: string,
  message: WorkDoneMessage,
): WorkDoneState =>
  changeEntry(state, id, (entry) => {
    const known = entry.messages.find(({ itemId }) => itemId === message.itemId);
    // An aside can turn out to be the answer after all. Anything else is told of again unchanged.
    if (known !== undefined && (known.isAside !== true || message.isAside === true)) return entry;
    const changed =
      message.type === "news"
        ? withNews(entry, message)
        : message.type === "reply" && message.isAside !== true
          ? // The reply itself wakes the agent.
            repliedTo(entry, message.at)
          : entry;
    return {
      ...changed,
      messages:
        known === undefined
          ? [...changed.messages, message]
          : changed.messages.map((other) => (other === known ? message : other)),
    };
  });

/** The same with a reply of the user, which counts for good once its agent has it. */
export const addReply = (
  stored: WorkDoneState,
  id: string,
  message: WorkDoneMessage,
): WorkDoneState => {
  // It goes on with this one after all, and starts none of its own.
  const state = withoutEntries(
    stored,
    (entry) =>
      entry.id !== id &&
      !isShown(entry) &&
      entry.messages.some(({ itemId }) => itemId === message.itemId),
  );
  const before = state.entries.find((entry) => entry.id === id);
  const added = addMessage(state, id, message);
  const isKnown = before?.messages.some(
    ({ itemId, isAside }) => itemId === message.itemId && isAside !== true,
  );
  if (before === undefined || isKnown === true || added === state) return added;
  const owing = changeEntry(added, id, (entry) => ({
    ...entry,
    owed: { itemId: message.itemId, at: message.at },
  }));
  if (message.isAside === true || before.settledAt !== undefined) return owing;
  const { title, waits } = before;
  return changeEntry(owing, id, (entry) => ({
    ...entry,
    unread: {
      itemId: message.itemId,
      ...(title === undefined ? {} : { title }),
      ...(waits === undefined ? {} : { waits }),
    },
  }));
};

/** What the user is done with makes room first. */
const withEntry = (
  entries: ReadonlyArray<StoredWorkDone>,
  entry: StoredWorkDone,
): ReadonlyArray<StoredWorkDone> => {
  if (entries.length < MAX_ENTRIES) return [...entries, entry];
  const oldest = entries.findIndex((one) => one.settledAt !== undefined && !one.owed);
  return [...entries.toSpliced(Math.max(oldest, 0), 1), entry];
};

/** What the user wrote about nothing in their Notifications. It shows once it has an answer. */
export const startChain = (
  state: WorkDoneState,
  threadId: ThreadId,
  message: WorkDoneMessage,
): WorkDoneState => {
  const id = `w${state.nextId}`;
  const { at } = message;
  const entry = { id, threadId, messages: [], opening: "", createdAt: at, updatedAt: at };
  return addReply(
    {
      ...state,
      nextId: state.nextId + 1,
      entries: withEntry(state.entries, entry),
    },
    id,
    message,
  );
};

/** What the user goes on with when they write in a chat that is about one thing. */
export const latestChain = (
  { entries }: WorkDoneState,
  threadId: ThreadId,
): StoredWorkDone | undefined => {
  const latest = entries
    .filter((entry) => entry.threadId === threadId && isShown(entry))
    .reduce<StoredWorkDone | undefined>(
      (last, entry) => (last === undefined || entry.updatedAt >= last.updatedAt ? entry : last),
      undefined,
    );
  // A question or a problem stays until something is said about it, and one answer at a time.
  return latest === undefined || latest.owed || latest.isProblem || isAsking(latest)
    ? undefined
    : latest;
};

const notOwing = ({ owed: _, ...entry }: StoredWorkDone): StoredWorkDone => entry;
/** Nothing of it ever showed, and nothing more will come. */
const isOver = (entry: StoredWorkDone) => entry.owed === undefined && !isShown(entry);

/** The replies in a chat that wait for an answer, the one written last first. */
export const owedIn = (
  { entries }: Pick<WorkDoneState, "entries">,
  threadId?: ThreadId,
): ReadonlyArray<{
  readonly entry: StoredWorkDone;
  readonly owed: OwedReply;
  readonly reply: WorkDoneMessage;
}> =>
  entries
    .flatMap((entry) => {
      const { owed } = entry;
      if (owed === undefined || (threadId !== undefined && entry.threadId !== threadId)) return [];
      const reply = entry.messages.find(({ itemId }) => itemId === owed.itemId);
      return reply === undefined ? [] : [{ entry, owed, reply }];
    })
    .toSorted((left, right) => right.owed.at.localeCompare(left.owed.at));

const changeOwing = (
  state: WorkDoneState,
  id: string,
  replyId: TurnItemId,
  change: (entry: StoredWorkDone, owed: OwedReply) => StoredWorkDone,
): WorkDoneState => {
  const known = state.entries.find((entry) => entry.id === id);
  if (known?.owed?.itemId !== replyId) return state;
  const changed = change(known, known.owed);
  return {
    ...state,
    entries: state.entries.flatMap((entry) =>
      entry !== known ? [entry] : isOver(changed) ? [] : [changed],
    ),
  };
};

/** Nobody waits for an answer to this reply any more. */
export const withoutOwed = (state: WorkDoneState, id: string, replyId: TurnItemId) =>
  changeOwing(state, id, replyId, notOwing);

/** Its agent was asked for the answer. */
export const withReminder = (state: WorkDoneState, id: string, replyId: TurnItemId, at: string) =>
  changeOwing(state, id, replyId, (entry, owed) => ({
    ...entry,
    owed: { ...owed, remindedAt: at },
  }));

/** Far more than an agent says about one thing. */
const HELD_BACK_KEPT = 50;

/** Something its agent said does not answer this reply, also when it stands under the same title. */
export const withHeldBack = (
  state: WorkDoneState,
  id: string,
  replyId: TurnItemId,
  itemId: TurnItemId,
) =>
  changeOwing(state, id, replyId, ({ answer, ...entry }, owed) => ({
    ...entry,
    ...(answer === undefined || answer.itemId === itemId ? {} : { answer }),
    owed: { ...owed, heldBack: [...(owed.heldBack ?? []), itemId].slice(-HELD_BACK_KEPT) },
  }));

const comesBack = ({
  title: _,
  waits: __,
  isInProgress: ___,
  isWithdrawn: ____,
  ...entry
}: StoredWorkDone): StoredWorkDone => unweighed(awake(unsettled(entry)));

/**
 * Turns what the agent answered into the news of the entry, so it comes back like any other. With
 * `more` the agent said that something is still to come, which then brings it back once again. A
 * question that still stands there keeps its row, and the answer gets one of its own.
 */
export const withAnswer = (
  state: WorkDoneState,
  id: string,
  replyId: TurnItemId,
  message: Omit<WorkDoneMessage, "type"> & { readonly text: string },
  {
    title,
    more,
    seenAt,
  }: {
    /** The answer in one line. */
    readonly title?: string | undefined;
    readonly more: boolean;
    readonly seenAt?: string | undefined;
  },
): WorkDoneState => {
  const known = state.entries.find((entry) => entry.id === id);
  const reply = known?.messages.find(({ itemId }) => itemId === replyId);
  if (
    known?.owed?.itemId === replyId &&
    reply !== undefined &&
    known.settledAt === undefined &&
    isAsking(known) &&
    latestNews(known)?.itemId !== message.itemId
  ) {
    const own = `w${state.nextId}`;
    const { threadId, owed } = known;
    const { at } = message;
    const entry: StoredWorkDone = {
      id: own,
      threadId,
      messages: [{ ...reply, isAside: true }],
      opening: "",
      owed,
      createdAt: at,
      updatedAt: at,
    };
    const left = changeEntry(state, id, notOwing);
    return withAnswer(
      { ...left, nextId: left.nextId + 1, entries: withEntry(left.entries, entry) },
      own,
      replyId,
      message,
      { title, more, seenAt },
    );
  }
  return changeOwing(state, id, replyId, (stored, { gaveUpAt: _, ...owed }) => {
    const { text, ...said } = message;
    const { itemId, at } = said;
    const entry = comesBack(stored);
    const back: StoredWorkDone = {
      ...entry,
      messages: [
        ...entry.messages.filter((one) => one.itemId !== itemId),
        { ...said, type: "news" },
      ],
      opening: openingOf(text),
      ...(title === undefined ? {} : { title }),
      answer: { itemId, replyId },
      updatedAt: at,
    };
    const next = more
      ? { ...back, owed: { ...owed, toldItemId: itemId, toldAt: at } }
      : notOwing(back);
    // They read it as it came in, so it waits for nothing.
    return seenAt === undefined ? next : justRead(next, seenAt);
  });
};

/** There is no answer, which the user has to know: what they replied to comes back and says so. */
export const withNoAnswer = (
  state: WorkDoneState,
  id: string,
  replyId: TurnItemId,
  title: string,
  at: string,
): WorkDoneState =>
  changeOwing(state, id, replyId, (entry, owed) => {
    const news = latestNews(entry);
    if (news === undefined) return notOwing(entry);
    return {
      ...comesBack(entry),
      title,
      answer: { itemId: news.itemId, replyId, isMissing: true },
      updatedAt: at,
      owed: { ...owed, gaveUpAt: at },
    };
  });

/**
 * The agent sent the answer to their Notifications itself, so the user finds their reply with that
 * one. With `more` the rest can still come back, in whatever way the agent says it.
 */
export const withAnswerElsewhere = (
  state: WorkDoneState,
  id: string,
  replyId: TurnItemId,
  newer: string,
  { itemId, at }: Pick<WorkDoneMessage, "itemId" | "at">,
  { more, seenAt }: { readonly more: boolean; readonly seenAt?: string | undefined },
): WorkDoneState => {
  const reply = state.entries
    .find((entry) => entry.id === id && entry.owed?.itemId === replyId)
    ?.messages.find((message) => message.itemId === replyId);
  if (reply === undefined) return state;
  const left = changeOwing(state, id, replyId, (stored, { gaveUpAt: _, ...owed }) => {
    const { answer, ...entry } = stored;
    // Newer word under the old title, which only looked like the answer until this one.
    const isMistaken =
      newer !== id && answer?.replyId === replyId && answer.itemId !== owed.toldItemId;
    const rest = isMistaken ? entry : stored;
    return more ? { ...rest, owed: { ...owed, toldItemId: itemId, toldAt: at } } : notOwing(rest);
  });
  return changeEntry(left, newer, (stored) => {
    const news = latestNews(stored);
    // Other news came after it.
    if (news === undefined || news.itemId !== itemId) return stored;
    const isPutAwayBefore =
      stored.settledAt !== undefined && stored.settledAt < news.at && stored.isWithdrawn !== true;
    const back = isPutAwayBefore && seenAt === undefined ? unsettled(stored) : stored;
    if (back.answer !== undefined) return back;
    // It is an answer, whatever its agent goes on with.
    const { isInProgress: _, ...entry } = back;
    return {
      ...entry,
      messages: entry.messages.some((message) => message.itemId === replyId)
        ? entry.messages
        : entry.messages.flatMap((message) =>
            message === news ? [{ ...reply, isAside: true as const }, message] : [message],
          ),
      answer: { itemId, replyId },
    };
  });
};

/** What of a chat the user had in front of them just as it came in. Only answers: they asked. */
export const withSeenAnswers = (
  state: WorkDoneState,
  threadId: ThreadId,
  seen: ReadonlySet<string>,
  since: string,
  at: string,
): WorkDoneState =>
  mapEntries(state, (entry) => {
    const news = latestNews(entry);
    return entry.threadId === threadId &&
      entry.answer !== undefined &&
      entry.answer.isMissing !== true &&
      entry.settledAt === undefined &&
      !isAsking(entry) &&
      news !== undefined &&
      entry.updatedAt >= since &&
      isQuoted(news, seen)
      ? justRead(entry, at)
      : entry;
  });

/** What a chat opens the latest news by. */
export const openedAs = ({ itemId, messageId }: WorkDoneMessage): string => messageId ?? itemId;

/**
 * The replies that keep an entry settled while nothing shows that its agent has one of them, the
 * one that settled it first. Those before that answered something else, or were not enough.
 */
export const unreadReplies = ({
  unread,
  messages,
}: StoredWorkDone): ReadonlyArray<WorkDoneMessage> => {
  const first = messages.findIndex(({ itemId }) => itemId === unread?.itemId);
  return first === -1
    ? []
    : messages.slice(first).filter(({ type, isAside }) => type === "reply" && isAside !== true);
};

/** Where a message of the user is now: it can wait, and move from one turn to another. */
export const withReplyMoved = (
  state: WorkDoneState,
  { itemId, runId, isPending }: Pick<WorkDoneMessage, "itemId" | "runId" | "isPending">,
): WorkDoneState =>
  mapEntries(state, (entry) => {
    const known = entry.messages.find((message) => message.itemId === itemId);
    if (known === undefined || (known.runId === runId && known.isPending === isPending)) {
      return entry;
    }
    const { isPending: _, ...rest } = known;
    const moved = { ...rest, runId, ...(isPending === undefined ? {} : { isPending }) };
    return {
      ...entry,
      messages: entry.messages.map((message) => (message === known ? moved : message)),
    };
  });

/** The agent goes on in this turn, so it has the replies in it, and nobody takes those back. */
export const withReadReplies = (
  state: WorkDoneState,
  threadId: ThreadId,
  runId: RunId,
): WorkDoneState =>
  mapEntries(state, (entry) => {
    const isRead = unreadReplies(entry).some(
      (reply) => reply.runId === runId && reply.isPending !== true,
    );
    if (entry.threadId !== threadId || !isRead) return entry;
    const { unread: _, ...rest } = entry;
    return rest;
  });

/**
 * What the reply was to is open again: it never reached the agent, or says something else now.
 * With `isLost` the user still means it, so it stays owed an answer.
 */
export const withoutReply = (
  state: WorkDoneState,
  itemId: TurnItemId,
  at: string,
  isLost = false,
): WorkDoneState => {
  const isMeant = ({ messages }: StoredWorkDone) =>
    messages.some((message) => message.itemId === itemId);
  const left = isLost ? state : withoutEntries(state, (entry) => !isShown(entry) && isMeant(entry));
  return mapEntries(left, (stored) => {
    if (!isMeant(stored)) return stored;
    const { unread, owed } = stored;
    const isOwed = owed?.itemId === itemId;
    const messages = stored.messages.flatMap((message): ReadonlyArray<WorkDoneMessage> => {
      if (message.itemId !== itemId) return [message];
      const { isPending: _, ...reply } = message;
      return isLost && isOwed ? [{ ...reply, isAside: true }] : [];
    });
    const entry = isOwed && !isLost ? notOwing(stored) : stored;
    // News since then, or the user themselves, decided what becomes of it.
    if (unread?.itemId !== itemId) return { ...entry, messages };
    const other = unreadReplies(stored).find((reply) => reply.itemId !== itemId);
    if (other !== undefined) {
      return { ...entry, messages, unread: { ...unread, itemId: other.itemId } };
    }
    const { unread: _, answeredAt: __, title: ___, ...open } = unsettled(entry);
    return {
      ...open,
      ...(unread.title === undefined ? {} : { title: unread.title }),
      ...(unread.waits === undefined ? {} : { waits: unread.waits }),
      messages,
      unsettledAt: at,
    };
  });
};

/** The entry a message quotes, by the ids of the messages it quotes. */
export const quotedEntry = (
  { entries }: Pick<WorkDoneState, "entries">,
  threadId: ThreadId,
  quoted: ReadonlySet<string>,
): StoredWorkDone | undefined =>
  entries.findLast(
    (entry) =>
      entry.threadId === threadId && entry.messages.some((message) => isQuoted(message, quoted)),
  );

const isQuoted = ({ itemId, messageId }: WorkDoneMessage, quoted: ReadonlySet<string>): boolean =>
  quoted.has(itemId) || (messageId !== undefined && quoted.has(messageId));

/**
 * Whether a quote of these answers what the entry says now, and not what it said before. What was
 * said about its question since leads to the answer, and need not be it.
 */
export const quotesLatest = (entry: StoredWorkDone, quoted: ReadonlySet<string>): boolean => {
  const latest = entry.messages.findLastIndex(({ type }) => type === "news");
  const [news, ...since] = entry.messages.slice(Math.max(latest, 0));
  return [news, ...(isAsking(entry) ? [] : since)].some(
    (message) => message !== undefined && isQuoted(message, quoted),
  );
};

/** The entry whose last word is a reply of the user in this turn, which the captain answers next. */
export const awaitedIn = (
  state: WorkDoneState,
  runId: RunId,
): { readonly entry: StoredWorkDone; readonly reply: WorkDoneMessage } | undefined => {
  const replies = state.entries.flatMap((entry) => {
    const reply = entry.messages.findLast(({ type }) => type === "reply");
    return reply?.runId === runId ? [{ entry, reply }] : [];
  });
  return replies.toSorted((left, right) => left.reply.at.localeCompare(right.reply.at)).at(-1);
};

/**
 * The latest news and what was said since, under the user's words that led to it. Older news would
 * open the entry with something that is no longer so. The chat has all of it.
 */
export const shownMessages = ({
  messages,
}: Pick<StoredWorkDone, "messages">): ReadonlyArray<WorkDoneMessage> => {
  const latest = messages.findLastIndex(({ type }) => type === "news");
  if (latest === -1) return messages;
  const earlier = messages.slice(0, latest);
  const asked = earlier.findLastIndex(({ type }) => type === "reply");
  const before = earlier.slice(0, asked + 1).findLastIndex(({ type }) => type === "news");
  return [
    ...earlier.slice(before + 1).filter(({ type }) => type === "reply"),
    ...messages.slice(latest),
  ];
};

/**
 * Settled by the user, or by having had nothing new for as long as threads are kept open. One that
 * asks them something stays until they did something with it. What they were only told to do is
 * over by then, because nobody waits for it and they may have done it long ago.
 */
export const isSettledEntry = (entry: StoredWorkDone, now: string) =>
  entry.settledAt !== undefined ||
  (!(isAsking(entry) && (asksOpenly(entry) || needOf(entry) !== "act")) &&
    Date.parse(workDoneListedAt(entry, "active")) + AUTO_SETTLE_MS < Date.parse(now));

/** Newest news first. */
export function workDonePage(
  state: WorkDoneState,
  {
    before,
    list,
    now,
  }: {
    readonly before?: string | undefined;
    /** Everything without it. */
    readonly list?: WorkDoneList | undefined;
    readonly now: string;
  },
): { readonly entries: ReadonlyArray<StoredWorkDone>; readonly next?: string } {
  const cursorOf = (entry: StoredWorkDone) => `${workDoneListedAt(entry, list)} ${entry.id}`;
  const older = state.entries
    .filter(
      (entry) =>
        isShown(entry) &&
        (list === undefined || isSettledEntry(entry, now) === (list === "settled")) &&
        (before === undefined || cursorOf(entry) < before),
    )
    .toSorted((left, right) => (cursorOf(left) < cursorOf(right) ? 1 : -1));
  const entries = older.slice(0, WORK_DONE_PAGE_SIZE);
  const last = entries.at(-1);
  return {
    entries,
    ...(last === undefined || older.length === entries.length ? {} : { next: cursorOf(last) }),
  };
}

export const markSeen = (state: WorkDoneState, seenAt: string): WorkDoneState =>
  state.seenAt !== undefined && state.seenAt >= seenAt ? state : { ...state, seenAt };

/** The entries a captain is most likely to have newer word on, by the ids it gives them. */
export function describeWorkDone({ entries }: WorkDoneState): string {
  // What the user began is no news of the captain's, and would crowd out what is.
  const shown = entries.filter((entry) => isShown(entry) && entry.messages[0]?.type === "news");
  const recent = new Set(shown.slice(-LISTED));
  const lines = shown.flatMap((entry) =>
    recent.has(entry) || entry.isInProgress === true || entry.isProblem === true
      ? [
          `- ${entry.id}${entry.isProblem === true ? " [problem, not fixed as far as they know]" : entry.isInProgress === true ? " [in progress]" : ""} ${JSON.stringify(entry.title ?? entry.opening)}`,
        ]
      : [],
  );
  return lines.length === 0
    ? ""
    : `Lately in their Notifications from you, oldest first:\n${lines.join("\n")}`;
}

/** The entries of the list that a chat has asked the user about, and that wait for them. */
export const askedAbout = (
  { entries }: WorkDoneState,
  threadId: ThreadId,
  now: string,
): ReadonlySet<string> =>
  new Set(
    entries.flatMap((entry) =>
      entry.threadId === threadId && (entry.waits === true || standsOpen(entry, now))
        ? (entry.responsibilities ?? [])
        : [],
    ),
  );

/** The notification in which a question about an entry of the list stands open now. */
export const askedIn = ({ entries }: WorkDoneState, id: string): StoredWorkDone | undefined =>
  entries.findLast(
    (entry) =>
      isShown(entry) &&
      entry.settledAt === undefined &&
      isAsking(entry) &&
      entry.responsibilities?.includes(id) === true,
  );

/** How what the user was told about one of them began, oldest first. */
export const toldAbout = (
  { entries }: WorkDoneState,
  id: string,
): ReadonlyArray<{ readonly at: string; readonly text: string }> =>
  entries
    .filter((entry) => isShown(entry) && entry.responsibilities?.includes(id) === true)
    .map(({ updatedAt: at, title, opening }) => ({
      at,
      text: title === undefined ? opening : `${title}: ${opening}`,
    }))
    // Newer word on an old one leaves it in its place.
    .toSorted((left, right) => left.at.localeCompare(right.at));

/** The open ends of a responsibility the captain just marked done, if it has any. */
export function workDoneGap(
  { entries }: WorkDoneState,
  id: string,
  now: string,
): string | undefined {
  const linked = entries.filter(
    (entry) => isShown(entry) && entry.responsibilities?.includes(id) === true,
  );
  const asking = linked.find((entry) => standsOpen(entry, now));
  if (asking !== undefined) {
    return `${id} is done, but ${asking.id} in their Notifications still asks them for something. If you need nothing from them any more, take it away with that \`id\` and \`"withdraw": true\`.`;
  }
  const open = linked.find((entry) => entry.isInProgress === true);
  if (open !== undefined) {
    return `${id} is done, but ${open.id} in their Notifications still says it is on its way. Send the result with that \`id\`.`;
  }
  const broken = linked.findLast((entry) => entry.isProblem === true);
  if (broken !== undefined) {
    return `${id} is done, but ${broken.id} in their Notifications still says there is a problem. If it is fixed, say so with that \`id\`.`;
  }
  return linked.length > 0
    ? undefined
    : `${id} is done and their Notifications have nothing for it. If the user would want to hear of it, send the result with \`message_user\` and \`"mention": {"title": "…", "responsibilities": ["${id}"]}\`. If they already have it, from your message or because they wrote in that thread, or there is nothing to tell, leave it.`;
}

/** Undefined before anything is done, so that projects without it say nothing about it. */
export function workDoneOverviewOf(
  state: WorkDoneState,
  now: string,
): WorkDoneOverview | undefined {
  const shown = state.entries.filter(isShown);
  if (shown.length === 0) return undefined;
  const open = shown.filter(
    (entry) =>
      !isSettledEntry(entry, now) && (entry.snoozed === undefined || entry.snoozed.until <= now),
  );
  const linkedTo = [...new Set(shown.flatMap(({ alsoIn = [] }) => alsoIn))];
  return {
    count: shown.length,
    // One the user took back out is on top, but nothing new.
    latestAt: open.reduce((latest, { unsettledAt: _, ...entry }) => {
      const at = workDoneListedAt(entry, "active");
      return at > latest ? at : latest;
    }, ""),
    ...(state.seenAt === undefined ? {} : { seenAt: state.seenAt }),
    ...(linkedTo.length === 0 ? {} : { linkedTo }),
  };
}

/** How many entries the user settled, or their age did. */
export const settledCountOf = ({ entries }: WorkDoneState, now: string): number =>
  entries.filter((entry) => isShown(entry) && isSettledEntry(entry, now)).length;

/** How much of a project's finished work the user has out of the way. */
export function activityOverviewOf({ entries }: WorkDoneState, now: string): ActivityOverview {
  const shown = entries.filter(isShown);
  const put = shown.filter((entry) => isSettledEntry(entry, now)).length;
  return {
    snoozed: shown.flatMap(({ settledAt, snoozed }) =>
      settledAt === undefined && snoozed !== undefined && snoozed.until > now
        ? [snoozed.until]
        : [],
    ),
    settledCount: put,
  };
}
