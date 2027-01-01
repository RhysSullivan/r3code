import type { ActivityChange } from "@t3tools/contracts/activityChange";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { WorkDoneList } from "@t3tools/contracts/workDoneEntry";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import {
  type Activity,
  type ActivityAction,
  activityClockAtom,
  type ActivityItem,
  type ActivityPlace,
  type ActivityProject,
  activityProjects,
  type ActivityVisits,
  chatChange,
  collectActivity,
  createActivityVisitsAtom,
  hasNewMention,
  mentionChange,
  newActivity,
  waitingFirst,
  placedIn,
  placeOfEntry,
} from "../activity.ts";
import { changeActivityItem, pendingActivityAtom, undoActivityItem } from "../activityChanges.ts";
import type { ThreadsById } from "../topicProjectDetails.ts";
import {
  createWorkDoneFeedAtoms,
  type FeedPage,
  type MachinePageTarget,
  moreWorkDone,
  type WorkDoneFeedSource,
} from "../workDone.ts";
import type { createAgentGroupAtoms } from "./agentGroups.ts";
import type { createChatNotificationAtoms } from "./chatNotifications.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import type { AtomCommandResult } from "./runtime.ts";
import { type ThreadAnswer, threadAnswersAtom } from "./threadAnswers.ts";
import * as ThreadUndo from "./threadUndo.ts";
import type { createTopicProjectAtoms } from "./topicProjects.ts";

type Failure = Extract<AtomCommandResult<unknown, unknown>, { _tag: "Failure" }>;
type MachinePageAtom = (target: MachinePageTarget) => Atom.Atom<FeedPage | null>;

/** From the message that opened back to the one that left. */
export interface ActivityWayBack {
  /** It did not leave after all. The user can have gone on meanwhile, and then stays there. */
  readonly stay: () => void;
  /** The user takes it back. What this gives is for when that fails. */
  readonly undo: () => () => void;
}

/** What agents have for the user, and how they stand with it. */
export interface ActivityList extends Activity {
  readonly projects: ReadonlyArray<ActivityProject>;
  readonly placeOf: (item: ActivityItem) => ActivityPlace | undefined;
  /** The time, for when a snoozed one comes back. */
  readonly now: string;
  readonly visits: ActivityVisits;
  readonly showMore: () => void;
  readonly settledCount: number;
  readonly hasMoreSettled: boolean;
  readonly showMoreSettled: () => void;
  /** What machines are to hear once the user looks, as text that hardly changes. Empty for nothing. */
  readonly unseen: string;
  /** Whether one of them came in since the user last looked. */
  readonly hasNews: boolean;
}

/** What several projects finished and what other chats have for the user, newest first. */
const createActivityFeedAtoms = (input: {
  readonly workDoneAtom: ReturnType<typeof createTopicProjectAtoms>["topicProjectWorkDoneAtom"];
  readonly groupMentionPageAtom: MachinePageAtom;
  readonly chatNotificationPageAtom: MachinePageAtom;
}) =>
  createWorkDoneFeedAtoms(({ environmentId, slug, chats, list, before }) => {
    if (slug === undefined) {
      const pageAtom = chats === true ? input.chatNotificationPageAtom : input.groupMentionPageAtom;
      return pageAtom({ environmentId, list: list ?? "active", before });
    }
    return Atom.map(
      input.workDoneAtom({
        environmentId,
        input: {
          slug,
          ...(list === undefined ? {} : { list }),
          ...(before === undefined ? {} : { before }),
        },
      }),
      (result) => AsyncResult.getOrElse(result, () => null),
    );
  });

/** What is outside of projects, by machine. */
const otherSources = (
  groupMachines: ReadonlyArray<EnvironmentId>,
  chatMachines: ReadonlyArray<EnvironmentId>,
  list: WorkDoneList,
): ReadonlyArray<WorkDoneFeedSource> => [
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

const activeSources = (projects: ReadonlyArray<ActivityProject>) =>
  projects.flatMap(({ key, chatRef, slug, workDone, activity }): WorkDoneFeedSource[] =>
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
  );

const settledSources = (projects: ReadonlyArray<ActivityProject>) =>
  projects.flatMap(({ key, chatRef, slug, workDone, activity }): WorkDoneFeedSource[] =>
    workDone === undefined || activity === undefined
      ? []
      : [{ key, environmentId: chatRef.environmentId, slug, list: "settled" }],
  );

/** Everything agents have for the user, across machines, and what the user does with it. */
export function createActivityAtoms(input: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly projects: Pick<
    ReturnType<typeof createTopicProjectAtoms>,
    | "topicProjectArrangementAtom"
    | "topicProjectWorkDoneAtom"
    | "topicProjectCommands"
    | "runTopicProjectCommand"
  >;
  readonly groups: Pick<
    ReturnType<typeof createAgentGroupAtoms>,
    "agentGroupEnvironmentIdsAtom" | "groupMentionPageAtom" | "changeGroupMention"
  >;
  readonly chats: Pick<
    ReturnType<typeof createChatNotificationAtoms>,
    "chatNotificationEnvironmentIdsAtom" | "chatNotificationPageAtom" | "changeChatNotification"
  >;
  /** Every thread this device has loaded or is starting. */
  readonly threadsByIdAtom: Atom.Atom<ThreadsById>;
  readonly threadShellAtom: (ref: ScopedThreadRef) => Atom.Atom<EnvironmentThreadShell | null>;
  /** The user's answers that still wait to be sent. */
  readonly answersOnTheWayAtom: Atom.Atom<ReadonlyArray<ThreadAnswer>>;
  /** When the user last had the newest one on this device's screen. Null until that is known. */
  readonly lookedAtAtom: Atom.Atom<string | null>;
  readonly visit: (threadRef: ScopedThreadRef, visitedAt: string) => void;
  readonly showUndoNotice: (notice: {
    readonly action: "SettledNotification" | "SnoozedNotification";
    readonly claim: ReturnType<typeof ThreadUndo.begin>;
    readonly undo: () => Promise<void>;
  }) => void;
}) {
  const { registry } = input;
  const { topicProjectCommands, runTopicProjectCommand } = input.projects;
  const visitsAtom = createActivityVisitsAtom(input.threadShellAtom);
  const feedAtoms = createActivityFeedAtoms({
    workDoneAtom: input.projects.topicProjectWorkDoneAtom,
    groupMentionPageAtom: input.groups.groupMentionPageAtom,
    chatNotificationPageAtom: input.chats.chatNotificationPageAtom,
  });

  const projectsAtom = Atom.make((get) =>
    activityProjects(get(input.projects.topicProjectArrangementAtom), get(input.threadsByIdAtom)),
  ).pipe(Atom.withLabel("activity-projects"));

  /** A message that fails for good leaves the outbox for the composer. */
  const answersAtom = Atom.make((get) => [
    ...get(threadAnswersAtom).values(),
    ...get(input.answersOnTheWayAtom),
  ]).pipe(Atom.withLabel("activity-answers"));

  const listAtom = (showsSettled: boolean) =>
    Atom.make((get): ActivityList => {
      const projects = get(projectsAtom);
      const others = (list: WorkDoneList) =>
        otherSources(
          get(input.groups.agentGroupEnvironmentIdsAtom),
          get(input.chats.chatNotificationEnvironmentIdsAtom),
          list,
        );
      const active = feedAtoms([...activeSources(projects), ...others("active")]);
      const settled = feedAtoms(
        showsSettled ? [...settledSources(projects), ...others("settled")] : [],
      );
      const feed = get(active.feedAtom);
      const settledFeed = get(settled.feedAtom);
      const wholeFeed = get(active.wholeFeedAtom);
      const placed = [...placedIn(feed), ...(feed.hasMore ? placedIn(wholeFeed) : [])];
      const now = get(activityClockAtom(projects, placed));
      const visits = JSON.parse(
        get(visitsAtom([...projects, ...placed.map(placeOfEntry)])),
      ) as ActivityVisits;
      const known = {
        projects,
        pending: get(pendingActivityAtom),
        answers: get(answersAtom),
        now,
      };
      const collected = collectActivity({
        ...known,
        feed,
        settledFeed: showsSettled ? settledFeed : null,
      });
      const news = newActivity(projects, visits, now);
      const lookedAt = get(input.lookedAtAtom);
      const byKey = new Map(projects.map((project) => [project.key, project]));
      return {
        ...waitingFirst(collected, wholeFeed, known),
        projects,
        placeOf: (item) => item.group ?? item.chat ?? byKey.get(item.project),
        now,
        visits,
        showMore: () => registry.update(active.limitAtom, moreWorkDone),
        settledCount: projects.reduce(
          (sum, { activity }) => sum + (activity?.settledCount ?? 0),
          feed.settledCount,
        ),
        hasMoreSettled: showsSettled && settledFeed.hasMore,
        showMoreSettled: () => registry.update(settled.limitAtom, moreWorkDone),
        unseen:
          news.length === 0
            ? ""
            : JSON.stringify(
                news.map(({ project: { chatRef, slug }, seenAt }) => [
                  chatRef.environmentId,
                  slug,
                  seenAt,
                ]),
              ),
        hasNews:
          news.length > 0 ||
          // Nothing is new until it is known when the user last looked.
          (lookedAt !== null && hasNewMention(collected.items, visits, lookedAt)),
      };
    }).pipe(Atom.withLabel(showsSettled ? "activity-with-settled" : "activity"));

  const activeListAtom = listAtom(false);
  const fullListAtom = listAtom(true);

  /** Tells every machine what the user has now had on screen, so their other devices stop marking it. */
  function seeActivity(unseen: string): void {
    if (unseen === "") return;
    for (const [environmentId, slug, seenAt] of JSON.parse(unseen) as ReadonlyArray<
      readonly [EnvironmentId, string, string]
    >) {
      void runTopicProjectCommand(topicProjectCommands.seeWorkDone, environmentId, {
        slug,
        payload: { seenAt },
      });
    }
  }

  /** The user was in the chats of these messages. */
  function visitActivity(
    { placeOf }: Pick<ActivityList, "placeOf">,
    items: ReadonlyArray<ActivityItem>,
    visitedAt: string,
  ): void {
    for (const item of new Map(items.map((item) => [item.project, item])).values()) {
      const place = placeOf(item);
      if (place !== undefined) input.visit(place.chatRef, visitedAt);
    }
  }

  /**
   * Snoozes, settles or brings back a message, and offers to take that back. Its chat is left alone,
   * and so is its question. False when nothing changed: its machine refused, or it is outdated.
   */
  async function changeActivity(
    { projects }: Pick<ActivityList, "projects">,
    item: ActivityItem,
    action: ActivityAction,
    options: {
      readonly onFailure: (failure: Failure) => void;
      /** Leads back to the message where the user went on to the next. */
      readonly wayBack?: ActivityWayBack | undefined;
    },
  ): Promise<boolean> {
    const { onFailure, wayBack } = options;
    const project = projects.find(({ key }) => key === item.project);
    const { targets, group, chat } = item;
    if (targets === null) return false;
    const send = async (payload: ActivityChange) => {
      if (chat !== undefined) {
        return runTopicProjectCommand(
          input.chats.changeChatNotification,
          chat.chatRef.environmentId,
          chatChange(payload, chat),
        );
      }
      if (group !== undefined) {
        const { environmentId, threadId } = group.chatRef;
        const result = await runTopicProjectCommand(
          input.groups.changeGroupMention,
          environmentId,
          { threadId, change: mentionChange(payload, group.postId) },
        );
        // The row shows a newer mention by now, which the user has not seen yet.
        return result._tag === "Success" && !result.value.changed
          ? ({ _tag: "Outdated" } as const)
          : result;
      }
      if (project === undefined) return { _tag: "Outdated" } as const;
      return runTopicProjectCommand(
        topicProjectCommands.changeActivity,
        project.chatRef.environmentId,
        { slug: project.slug, payload },
      );
    };
    const report = (result: Awaited<ReturnType<typeof send>>) => {
      if (result._tag === "Failure") onFailure(result);
    };
    const claim = ThreadUndo.begin("activity", item.id);
    const result = await changeActivityItem(registry, item, targets, action, send);
    report(result);
    if (result._tag !== "Success") {
      wayBack?.stay();
      claim.finish();
      return false;
    }
    if (action.type !== "settle" && action.type !== "snooze") {
      claim.finish();
      return true;
    }
    input.showUndoNotice({
      action: action.type === "settle" ? "SettledNotification" : "SnoozedNotification",
      claim,
      undo: async () => {
        const putBack = wayBack?.undo();
        const undone = await undoActivityItem(registry, item, action, send);
        if (undone._tag !== "Success") putBack?.();
        report(undone);
      },
    });
    return true;
  }

  return {
    /** With what the user settled only while they have it open, because it is read only then. */
    activityListAtom: (showsSettled: boolean) => (showsSettled ? fullListAtom : activeListAtom),
    seeActivity,
    visitActivity,
    changeActivity,
  };
}
