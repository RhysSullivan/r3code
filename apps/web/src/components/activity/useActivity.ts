import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useAtomValue } from "@effect/atom-react";
import {
  activityClockAtom,
  type ActivityItem,
  activityProjects,
  type ActivityVisits,
  collectActivity,
  createActivityVisitsAtom,
  type LookedAtChat,
  messagesToKeep,
  rememberActivityReplies,
  newActivity,
  placedIn,
  placeOfEntry,
  waitingFirst,
  withoutLookedAt,
} from "@t3tools/client-runtime/activity";
import { pendingActivityAtom } from "@t3tools/client-runtime/activity-changes";
import { threadAnswersAtom } from "@t3tools/client-runtime/state/thread-answers";
import { indexTopicProjectThreadsById } from "@t3tools/client-runtime/topic-projects";
import type { WorkDoneList } from "@t3tools/contracts/workDoneEntry";
import { useEffect, useState, useSyncExternalStore } from "react";

import { useGroupMentionEnvironmentIds } from "../../lib/agentGroups";
import { chatNotificationEnvironmentIdsAtom } from "../../lib/chatNotifications";
import { isPageInView, subscribePageInView } from "../../lib/documentActivity";
import { topicProjectCommands, useTopicProjectArrangement } from "../../lib/topicProjects";
import { useAnswersOnTheWay } from "../../sendOutbox/browserSendOutbox";
import { useQuietThreadShells } from "../../state/entities";
import { environmentThreadShells } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { useKeepMessagesReady } from "./useKeepMessagesReady";
import { useWorkDoneFeed } from "../topicProjects/useWorkDoneFeed";

const visitsAtom = createActivityVisitsAtom(environmentThreadShells.threadShellAtom);

/** Every message to the user, from every machine, and how they stand with it. */
export type Activity = ReturnType<typeof useActivity>;

const timeNow = () => new Date().toISOString();

const subscribeAttention = (listener: () => void) => {
  window.addEventListener("focus", listener);
  window.addEventListener("blur", listener);
  const unsubscribe = subscribePageInView(listener, window);
  return () => {
    window.removeEventListener("focus", listener);
    window.removeEventListener("blur", listener);
    unsubscribe();
  };
};
const hasAttention = () => isPageInView(window) && document.hasFocus();

/** The rows but for what comes into the chat the user has in front of them, until they leave it. */
export function useWithoutLookedAt(
  items: ReadonlyArray<ActivityItem>,
  openChat: string | null,
): ReadonlyArray<ActivityItem> {
  const key = useSyncExternalStore(subscribeAttention, hasAttention) ? openChat : null;
  const [chat, setChat] = useState<LookedAtChat | null>(null);
  const shown = withoutLookedAt(items, key, chat, timeNow);
  if (shown.chat !== chat) setChat(shown.chat);
  return shown.items;
}

/** Tells every machine what the user has now had on screen, so their other devices stop marking it. */
export function useSeeActivity(
  { projects, visits, now }: Pick<Activity, "projects" | "visits" | "now">,
  isShown: boolean,
) {
  const isLookedAt = useSyncExternalStore(subscribeAttention, hasAttention) && isShown;
  const see = useOrchestrationCommand(topicProjectCommands.seeWorkDone, { reportFailure: false });
  const unseen = JSON.stringify(
    newActivity(projects, visits, now).map(({ project: { chatRef, slug }, seenAt }) => [
      chatRef.environmentId,
      slug,
      seenAt,
    ]),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells each machine what the user has now had on screen, so other devices stop marking it
  useEffect(() => {
    if (!isLookedAt) return;
    for (const [environmentId, slug, seenAt] of JSON.parse(unseen)) {
      void see({ environmentId, input: { slug, seenAt } });
    }
  }, [isLookedAt, see, unseen]);
}

/** `showsSettled` while the user has what they settled open, which is read only then. */
export function useActivity(showsSettled: boolean) {
  const projects = activityProjects(
    useTopicProjectArrangement(),
    indexTopicProjectThreadsById(useQuietThreadShells()),
  );
  const groupMachines = useGroupMentionEnvironmentIds();
  const chatMachines = useAtomValue(chatNotificationEnvironmentIdsAtom);
  /** What is outside of projects, by machine. */
  const otherSources = (list: WorkDoneList) => [
    ...groupMachines.map((environmentId) => ({
      key: `groups:${environmentId}`,
      environmentId,
      list,
    })),
    ...chatMachines.map((environmentId) => ({
      key: `chats:${environmentId}`,
      environmentId,
      chats: true as const,
      list,
    })),
  ];
  const feed = useWorkDoneFeed([
    ...projects.flatMap(({ key, chatRef, slug, workDone, activity }) =>
      workDone === undefined
        ? []
        : [
            {
              key,
              environmentId: chatRef.environmentId,
              slug,
              ...(activity === undefined ? {} : { list: "active" as const }),
            },
          ],
    ),
    ...otherSources("active"),
  ]);
  const settledFeed = useWorkDoneFeed(
    showsSettled
      ? [
          ...projects.flatMap(({ key, chatRef, slug, workDone, activity }) =>
            workDone === undefined || activity === undefined
              ? []
              : [{ key, environmentId: chatRef.environmentId, slug, list: "settled" as const }],
          ),
          ...otherSources("settled"),
        ]
      : [],
  );
  const wholeFeed = useAtomValue(feed.wholeFeedAtom);
  const placed = [...placedIn(feed), ...(feed.hasMore ? placedIn(wholeFeed) : [])];
  const now = useAtomValue(activityClockAtom(projects, placed));
  const places = [...projects, ...placed.map(placeOfEntry)];
  const sentAnswers = useAtomValue(threadAnswersAtom);
  const answers = [...sentAnswers.values(), ...useAnswersOnTheWay()];
  const known = { projects, pending: useAtomValue(pendingActivityAtom), answers, now };
  const collected = waitingFirst(
    collectActivity({ ...known, feed, settledFeed: showsSettled ? settledFeed : null }),
    wholeFeed,
    known,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- deliver newly identified replies to open chat timelines
  useEffect(
    () => rememberActivityReplies(appAtomRegistry, collected, projects),
    [collected, projects],
  );
  useKeepMessagesReady("activity", messagesToKeep(collected.items, projects));
  return {
    projects,
    visits: JSON.parse(useAtomValue(visitsAtom(places))) as ActivityVisits,
    now,
    ...collected,
    settledCount: projects.reduce(
      (sum, { activity }) => sum + (activity?.settledCount ?? 0),
      feed.settledCount,
    ),
    hasMoreSettled: showsSettled && settledFeed.hasMore,
    showMore: feed.showMore,
    showMoreSettled: settledFeed.showMore,
  };
}
