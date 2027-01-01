import { MessageId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { SettledAs } from "@t3tools/contracts/workDoneEntry";
import { isQuestion } from "@t3tools/shared/notificationTitle";

import {
  type AgentGroup,
  settledElsewhere as settledMentionElsewhere,
} from "../agentGroups/agentGroups.ts";
import {
  answeredElsewhere,
  doneAtOf,
  isAsking,
  isShown,
  latestNews,
  mapEntries,
  replaced,
  settledElsewhere,
  standsOpen,
  type StoredWorkDone,
  type WorkDoneState,
} from "./workDone.ts";

/**
 * One question has one place in the user's Notifications, however often an agent asks it in its
 * chat. Where several chats ask the same, what the user does with one reaches the others.
 */

/** A question that stands open in a chat, by the message it is in. */
export interface StandingQuestion {
  readonly messageId: MessageId;
  readonly at: string;
  readonly text: string;
}

/** The open questions of a chat, oldest first. */
export const standingQuestions = (
  { entries }: WorkDoneState,
  threadId: ThreadId,
  now: string,
): ReadonlyArray<StandingQuestion> =>
  entries
    .flatMap((entry): ReadonlyArray<StandingQuestion> => {
      const news = latestNews(entry);
      if (entry.threadId !== threadId || news === undefined || !standsOpen(entry, now)) return [];
      const { title = "", opening } = entry;
      return [
        {
          messageId: MessageId.make(news.itemId),
          at: news.at,
          text: [title, opening].filter(Boolean).join("\n\n"),
        },
      ];
    })
    .toSorted((left, right) => left.at.localeCompare(right.at));

const isStanding = (entry: StoredWorkDone) => entry.settledAt === undefined && isAsking(entry);

/** The notifications of a chat once a newer message asks again what the one of these asked. */
export const askedAgain = (
  state: WorkDoneState,
  older: ReadonlySet<string>,
  at: string,
): WorkDoneState =>
  mapEntries(state, (entry) =>
    isStanding(entry) && older.has(latestNews(entry)?.itemId ?? "") ? replaced(entry, at) : entry,
  );

/** Something in Notifications that asks the user a question. */
export interface Asked {
  /** The same as long as it exists. */
  readonly key: string;
  readonly threadId: ThreadId;
  /** Its words, folded. In another place they may be the same question. */
  readonly words: string;
  readonly text: string;
  /** From a private group, whose words no other agent's model may read. */
  readonly isPrivate: boolean;
  /** Something went wrong, which stays until it is fixed or the user settles that row. */
  readonly isProblem: boolean;
  readonly updatedAt: string;
  readonly settledAt?: string | undefined;
  /** Its agent goes on once the user settled it, so it hears of it here. */
  readonly waits: boolean;
  /** The user wrote an answer, which its agent has. */
  readonly isReplied: boolean;
  /** The user did nothing with it here: it was taken back, asked again, or dealt with elsewhere. */
  readonly isSilent: boolean;
  /** Its latest news brought it back, and not the user. */
  readonly isBroughtBack: boolean;
}

export interface QuestionSources {
  readonly projects: ReadonlyArray<{ readonly slug: string; readonly work: WorkDoneState }>;
  readonly chats: WorkDoneState;
  readonly groups: ReadonlyArray<AgentGroup>;
}

const fold = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
const wordsOf = (title = "") => (isQuestion(title) ? fold(title) : "");

const isDoneElsewhere = (settledAs: SettledAs | undefined) =>
  settledAs === "replaced" || settledAs === "elsewhere";

const askedIn = ({ entries }: WorkDoneState, place: string): ReadonlyArray<Asked> =>
  entries.filter(isShown).map((entry) => {
    const { id, threadId, title, opening, updatedAt, settledAt, settledAs } = entry;
    // Another agent goes on because of it, so first the one that was answered has to have it.
    const doneAt = entry.unread === undefined ? doneAtOf(entry) : undefined;
    // Settled by hand, it has `settledAt` alone.
    const isAnswered = settledAt === undefined && settledAs === undefined;
    return {
      key: `${place}:${id}`,
      threadId,
      words: wordsOf(title),
      text: [title, opening].filter(Boolean).join("\n\n"),
      isPrivate: false,
      isProblem: entry.isProblem === true,
      updatedAt,
      settledAt: doneAt,
      waits: entry.waits === true,
      isReplied: doneAt !== undefined && (isAnswered || settledAs === "answered"),
      isSilent: isDoneElsewhere(settledAs) || entry.isWithdrawn === true,
      isBroughtBack: entry.weighed?.needsUser === true,
    };
  });

/** Every question of every place, settled ones included. */
export const collectAsked = ({
  projects,
  chats,
  groups,
}: QuestionSources): ReadonlyArray<Asked> => [
  ...projects.flatMap(({ slug, work }) => askedIn(work, `project:${slug}`)),
  ...askedIn(chats, "chat"),
  ...groups.flatMap(({ id, mentions, private: isPrivate }) =>
    mentions.map((mention): Asked => ({
      key: `group:${id}:${mention.postId}`,
      threadId: mention.by.threadId,
      words: wordsOf(mention.title),
      text: [mention.title, mention.text].filter(Boolean).join("\n\n"),
      isPrivate,
      isProblem: false,
      updatedAt: mention.updatedAt,
      settledAt: mention.settledAt,
      waits: mention.waits === true,
      isReplied: mention.settledAs === "answered",
      isSilent: isDoneElsewhere(mention.settledAs),
      isBroughtBack: false,
    })),
  ),
];

const isOpen = ({ settledAt }: Asked) => settledAt === undefined;

/** Two questions as they were asked, whichever comes first. */
export const pairOf = (left: Asked, right: Asked) =>
  [left, right]
    .map(({ key, updatedAt }) => `${key}@${updatedAt}`)
    .toSorted()
    .join("|");

/** There only the newest is left of a question that is asked again. */
const isInOneChat = (left: Asked, right: Asked) =>
  left.threadId === right.threadId && ![left, right].some(({ key }) => key.startsWith("group:"));

/**
 * Open questions in the same words in different places, which can still be about different things.
 * What a private group says is only compared with what the same agent asks.
 */
export const maybeSame = (
  asked: ReadonlyArray<Asked>,
): ReadonlyArray<{ readonly newer: Asked; readonly older: Asked }> => {
  const open = asked
    .filter((one) => isOpen(one) && one.words !== "")
    .toSorted((left, right) => left.updatedAt.localeCompare(right.updatedAt));
  return open.flatMap((newer, index) =>
    open
      .slice(0, index)
      .flatMap((older) =>
        older.words === newer.words &&
        !isInOneChat(older, newer) &&
        (older.threadId === newer.threadId || !(older.isPrivate || newer.isPrivate))
          ? [{ newer, older }]
          : [],
      ),
  );
};

/** What the user did a moment before the server started, as if they did it since. */
export const asOf = (asked: ReadonlyArray<Asked>, at: string): ReadonlyMap<string, Asked> =>
  new Map(
    asked.map((one) => [
      one.key,
      one.isSilent || (one.settledAt ?? "") <= at ? one : { ...one, settledAt: undefined },
    ]),
  );

/** What happens to one because of what the user did with the same question in another place. */
export type Echo = {
  /** From when the words are that this is about. Newer ones can ask something else. */
  readonly updatedAt: string;
} & (
  | {
      /** They answered it, which a problem that is not fixed outlasts, or only settled it. */
      readonly type: "answer" | "settle";
      readonly at: string;
      /** Its agent hears of it there. */
      readonly isHeard: boolean;
    }
  | { readonly type: "restore" }
);

/**
 * What the user did since `before` with a question that is also asked in other places, by the key
 * of each of those.
 */
export function echoes(
  before: ReadonlyMap<string, Asked>,
  now: ReadonlyArray<Asked>,
  /** The pairs that are the same question. */
  alike: ReadonlySet<string>,
): ReadonlyMap<string, Echo> {
  const found = new Map<string, Echo>();
  /** Goes on from each place it reaches, because not every two of them know each other. */
  const tell = (from: Asked, isMeant: (other: Asked) => boolean, echo: (other: Asked) => Echo) => {
    const reached = [from];
    for (const one of reached) {
      for (const other of now) {
        if (found.has(other.key) || other.key === from.key || !isMeant(other)) continue;
        if (!alike.has(pairOf(one, other))) continue;
        found.set(other.key, echo(other));
        reached.push(other);
      }
    }
  };
  for (const asked of now) {
    const was = before.get(asked.key);
    if (was === undefined || asked.isSilent) continue;
    if (isOpen(was) && asked.settledAt !== undefined) {
      const { settledAt } = asked;
      tell(
        // As it was asked: an answered problem no longer has the words of its question.
        was,
        (other) =>
          isOpen(other) &&
          // Asked after that, it is open again.
          other.updatedAt <= settledAt &&
          // Only an answer changes a problem in another place.
          (asked.isReplied || !other.isProblem),
        ({ threadId, updatedAt }) => ({
          updatedAt,
          type: asked.isReplied ? "answer" : "settle",
          at: settledAt,
          isHeard: threadId === asked.threadId && (asked.waits || asked.isReplied),
        }),
      );
    }
    // Taken back by the user, which newer word on it is not.
    const isTakenBack = !isOpen(was) && isOpen(asked) && !asked.isBroughtBack;
    if (isTakenBack && asked.updatedAt === was.updatedAt) {
      tell(
        asked,
        ({ settledAt }) => settledAt === was.settledAt,
        ({ updatedAt }) => ({ updatedAt, type: "restore" }),
      );
    }
  }
  return found;
}

const echoEntry = (entry: StoredWorkDone, echo: Echo | undefined): StoredWorkDone =>
  echo === undefined || echo.updatedAt !== entry.updatedAt
    ? entry
    : echo.type === "restore"
      ? settledElsewhere(entry, null, false)
      : echo.type === "answer"
        ? answeredElsewhere(entry, echo.at, echo.isHeard)
        : settledElsewhere(entry, echo.at, echo.isHeard);

export const echoWork = (
  state: WorkDoneState,
  place: string,
  heard: ReadonlyMap<string, Echo>,
): WorkDoneState =>
  mapEntries(state, (entry) => echoEntry(entry, heard.get(`${place}:${entry.id}`)));

export const echoGroup = (group: AgentGroup, heard: ReadonlyMap<string, Echo>): AgentGroup => {
  const mentions = group.mentions.map((mention) => {
    const echo = heard.get(`group:${group.id}:${mention.postId}`);
    if (echo === undefined || echo.updatedAt !== mention.updatedAt) return mention;
    return echo.type === "restore"
      ? settledMentionElsewhere(mention, null, false)
      : settledMentionElsewhere(mention, echo.at, echo.isHeard);
  });
  return mentions.some((mention, index) => mention !== group.mentions[index])
    ? { ...group, mentions }
    : group;
};
