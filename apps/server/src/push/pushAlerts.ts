// oxlint-disable effecttsgo/node-builtin-import -- alertIdOf is a pure synchronous helper that needs a short digest
import * as NodeCrypto from "node:crypto";

import type { AgentGroupMentionRow } from "@t3tools/contracts/agentGroups";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { NotificationCard, NotificationWait } from "@t3tools/contracts/chatNotification";
import { needOfCard, type NotificationNeed } from "@t3tools/contracts/notificationNeed";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { plainTitle } from "@t3tools/shared/notificationTitle";

import {
  isSettledEntry,
  isShown,
  needOf,
  openedAs,
  type WorkDoneState,
} from "../topicProjects/workDone.ts";

const TITLE_CHARS = 120;

/** One thing in Notifications that a phone may alert the user to. */
export interface PushAlert {
  /** Of this message, or of its return after a snooze. A key alerts once, whatever happens to it. */
  readonly key: string;
  /** What it is the latest word on. Newer word takes the place of its alert. */
  readonly about: string;
  readonly at: string;
  /** `now` cannot wait for the morning, and with `blocking` an agent stands still until then. */
  readonly urgency: "now" | "blocking" | "news";
  readonly threadId: ThreadId;
  /** What has to be in front of the user for them to have seen it. */
  readonly seenAs: string;
  /** Where to open the chat. A card is at its end. */
  readonly messageId?: string;
  /** It has no chat, so its alert opens Notifications. */
  readonly hasNoChat?: true;
  /** What it needs from the user. News needs nothing. */
  readonly needs?: NotificationNeed | undefined;
  readonly title: string;
  /** The group it is from. A project's name is looked up by its chat. */
  readonly place?: string;
  /** Says nothing of where it is from. */
  readonly isPrivate?: true;
  /** The user snoozed it, and that is over. */
  readonly isBack?: true;
}

/** What Apple knows an alert by. It has room for 64 bytes, and ids of chats can be longer. */
export const alertIdOf = (about: string): string =>
  NodeCrypto.createHash("sha256").update(about).digest("hex").slice(0, 32);

type Placed = Pick<PushAlert, "at" | "isBack"> & { readonly until: string };

const later = (left: string, right: string) => (left > right ? left : right);

/** Undefined while it is snoozed. */
const placed = (
  updatedAt: string,
  snoozed: { readonly until: string } | undefined,
  now: string,
): Placed | undefined =>
  snoozed !== undefined && snoozed.until > now
    ? undefined
    : {
        at: later(updatedAt, snoozed?.until ?? ""),
        until: snoozed?.until ?? "",
        ...(snoozed !== undefined && snoozed.until > updatedAt ? { isBack: true } : {}),
      };

const keyOf = (
  threadId: ThreadId,
  messageId: string,
  { until, at }: Placed,
  /** The message is known. That their reply to it has no answer is new. */
  isMissing = false,
) => [threadId, messageId, isMissing ? at : until].filter(Boolean).join(":");

export const CARD_TITLES = {
  question: "An agent has a question for you",
  approval: "An agent needs your approval",
  "sign-in": "An agent needs you to sign in",
  action: "An agent waits for something you do",
  blocked: "An agent was not allowed to go on",
  workflow: "A workflow waits for you",
} as const satisfies Record<(NotificationCard | NotificationWait)["kind"], string>;

/** Only what an agent wrote as a title leaves the machine, never how a message begins. */
const titleOf = (title: string | undefined, fallback: string) => {
  const plain = plainTitle(title ?? "");
  if (plain === "") return fallback;
  return plain.length > TITLE_CHARS ? `${plain.slice(0, TITLE_CHARS).toWellFormed()}…` : plain;
};

export interface PushAlertSources {
  /** What agents of ordinary chats sent. */
  readonly chats: WorkDoneState;
  /** What the captains of projects sent, by project. */
  readonly projects: ReadonlyArray<WorkDoneState>;
  readonly groups: ReadonlyArray<AgentGroupMentionRow>;
  readonly cards: ReadonlyArray<NotificationCard>;
  /** What waits for the user without a card. */
  readonly waits: ReadonlyArray<NotificationWait>;
  readonly shells: ReadonlyMap<
    ThreadId,
    Pick<OrchestrationV2ThreadShell, "archivedAt" | "settledOverride">
  >;
}

/**
 * What of Notifications waits for the user now, as `collectActivity` lists it, but for work that is
 * only on its way. `nextAt` is when the next snoozed one comes back.
 */
export function openPushAlerts(
  { chats, projects, groups, cards, waits, shells }: PushAlertSources,
  now: string,
): { readonly alerts: ReadonlyMap<string, PushAlert>; readonly nextAt: string | undefined } {
  const alerts = new Map<string, PushAlert>();
  let nextAt: string | undefined;
  const snoozes = (snoozed: { readonly until: string } | undefined) => {
    if (snoozed !== undefined && snoozed.until > now && (nextAt ?? "~") > snoozed.until) {
      nextAt = snoozed.until;
    }
  };
  // One message can report work and ask about several entries, and has one row.
  const add = (alert: PushAlert) => {
    if (!alerts.has(alert.key)) alerts.set(alert.key, alert);
  };
  const addSent = (
    state: WorkDoneState,
    isListed: (threadId: ThreadId, waits: boolean) => boolean,
  ) => {
    for (const entry of state.entries) {
      const { id, threadId, messages, waits, isProblem, isInProgress, answer } = entry;
      if (!isShown(entry) || isSettledEntry(entry, now) || isInProgress === true) continue;
      if (!isListed(threadId, waits === true)) continue;
      snoozes(entry.snoozed);
      const place = placed(entry.updatedAt, entry.snoozed, now);
      const news = messages.findLast(({ type }) => type === "news");
      if (place === undefined || news === undefined) continue;
      const needs = needOf(entry);
      add({
        key: keyOf(threadId, news.itemId, place, answer?.isMissing),
        about: `${threadId}:${id}`,
        at: place.at,
        ...(place.isBack ? { isBack: true } : {}),
        // A problem whose question is answered is known, and what is left of it is news.
        urgency:
          isProblem === true && entry.answeredAt === undefined && answer === undefined
            ? "now"
            : needs !== undefined
              ? "blocking"
              : "news",
        needs,
        threadId,
        messageId: openedAs(news),
        seenAs: openedAs(news),
        title: titleOf(
          entry.title,
          waits === true
            ? "An agent is waiting for you"
            : isProblem === true
              ? "Something went wrong"
              : answer !== undefined
                ? "An agent answered you"
                : "An agent has news for you",
        ),
      });
    }
  };
  const isOpenChat = (threadId: ThreadId) => shells.get(threadId)?.archivedAt === null;
  addSent(
    chats,
    (threadId, waits) =>
      isOpenChat(threadId) && !(waits && shells.get(threadId)?.settledOverride === "settled"),
  );
  for (const workDone of projects) addSent(workDone, isOpenChat);
  for (const mention of groups) {
    if (mention.settledAt !== undefined) continue;
    snoozes(mention.snoozed);
    const place = placed(mention.updatedAt, mention.snoozed, now);
    if (place === undefined) continue;
    const { threadId } = mention;
    const unnamed =
      mention.answers === undefined
        ? "A group chat has something for you"
        : "An agent answered you";
    add({
      key: keyOf(threadId, mention.postId, place, mention.answers?.isMissing),
      about: `${threadId}:${mention.about ?? mention.postId}`,
      at: place.at,
      ...(place.isBack ? { isBack: true } : {}),
      urgency:
        mention.isProblem === true ? "now" : mention.needs !== undefined ? "blocking" : "news",
      needs: mention.needs,
      threadId,
      messageId: mention.openAt,
      seenAs: mention.postId,
      ...(mention.private
        ? { title: unnamed, isPrivate: true }
        : { title: titleOf(mention.title, unnamed), place: titleOf(mention.name, "") }),
    });
  }
  for (const card of [...cards, ...waits]) {
    if (card.settledAt !== undefined) continue;
    snoozes(card.snoozed);
    const place = placed(card.updatedAt, card.snoozed, now);
    if (place === undefined) continue;
    add({
      key: keyOf(card.threadId, card.requestId, place),
      about: card.requestId,
      seenAs: card.requestId,
      at: place.at,
      ...(place.isBack ? { isBack: true } : {}),
      urgency: "blocking",
      needs: needOfCard(card),
      threadId: card.threadId,
      // What a workflow calls its runs and questions can come from what started it, such as an email.
      ...("run" in card
        ? { title: CARD_TITLES.workflow, hasNoChat: true }
        : { title: titleOf(card.title, CARD_TITLES[card.kind]) }),
    });
  }
  return { alerts, nextAt };
}
