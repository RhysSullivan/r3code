import { createActivityAtoms } from "@t3tools/client-runtime/state/activity";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { answerInMessage } from "@t3tools/client-runtime/state/thread-answers";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom } from "../../state/preferences";
import { threadOutboxManager } from "../../state/thread-outbox";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import { threadsByIdAtom } from "../../state/use-pending-new-tasks";
import {
  agentGroupEnvironmentIdsAtom,
  changeGroupMention,
  groupMentionPageAtom,
} from "../agentGroups/agentGroupsApi";
import { showThreadUndoNotice } from "../home/thread-undo-notice";
import {
  runTopicProjectCommand,
  topicProjectArrangementAtom,
  topicProjectCommands,
  topicProjectWorkDoneAtom,
} from "../topicProjects/topicProjectsApi";
import {
  changeChatNotification,
  chatNotificationEnvironmentIdsAtom,
  chatNotificationPageAtom,
} from "./chatNotificationsApi";

/** Everything agents have for the user, across machines, and what the user does with it. */
export const { activityListAtom, seeActivity, visitActivity, changeActivity } = createActivityAtoms(
  {
    registry: appAtomRegistry,
    projects: {
      runTopicProjectCommand,
      topicProjectArrangementAtom,
      topicProjectCommands,
      topicProjectWorkDoneAtom,
    },
    groups: { agentGroupEnvironmentIdsAtom, changeGroupMention, groupMentionPageAtom },
    chats: {
      changeChatNotification,
      chatNotificationEnvironmentIdsAtom,
      chatNotificationPageAtom,
    },
    threadsByIdAtom,
    threadShellAtom: environmentThreadShells.threadShellAtom,
    answersOnTheWayAtom: Atom.make((get) =>
      Object.values(get(threadOutboxManager.queuedMessagesByThreadKeyAtom))
        .flat()
        .flatMap((message) => answerInMessage(message) ?? []),
    ).pipe(Atom.withLabel("mobile:answers-on-the-way")),
    lookedAtAtom: Atom.make((get) => {
      const preferences = get(mobilePreferencesAtom);
      return AsyncResult.isSuccess(preferences)
        ? (preferences.value.activityMentionsLookedAt ?? "")
        : null;
    }).pipe(Atom.withLabel("mobile:activity-looked-at")),
    visit: ({ environmentId, threadId }, visitedAt) =>
      void runAtomCommand(
        appAtomRegistry,
        threadEnvironment.visit,
        { environmentId, input: { threadId, visitedAt } },
        { reportFailure: false },
      ),
    showUndoNotice: showThreadUndoNotice,
  },
);
