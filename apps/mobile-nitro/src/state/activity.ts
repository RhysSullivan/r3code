import { createActivityAtoms } from "@t3tools/client-runtime/state/activity";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import * as Atom from "effect/reactivity/Atom";

import { showThreadUndoNotice } from "../features/home/threadUndoNotice.ts";
import {
  agentGroupEnvironmentIdsAtom,
  changeGroupMention,
  groupMentionPageAtom,
} from "./agentGroups.ts";
import {
  changeChatNotification,
  chatNotificationEnvironmentIdsAtom,
  chatNotificationPageAtom,
} from "./chatNotifications.ts";
import { preferencesAtom, preferencesLoadedAtom } from "./preferences.ts";
import { appAtomRegistry } from "./registry.ts";
import { environmentThreadShells, threadEnvironment } from "./threads.ts";
import {
  runTopicProjectCommand,
  threadsByIdAtom,
  topicProjectArrangementAtom,
  topicProjectCommands,
  topicProjectWorkDoneAtom,
} from "./topicProjects.ts";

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
    // Only new chats wait in this app's outbox, and those answer nothing.
    answersOnTheWayAtom: Atom.make([]),
    lookedAtAtom: Atom.make((get) =>
      get(preferencesLoadedAtom) ? get(preferencesAtom).activityMentionsLookedAt : null,
    ).pipe(Atom.withLabel("nitro:activity-looked-at")),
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
