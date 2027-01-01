import { createTopicProjectActions } from "@t3tools/client-runtime/state/topic-project-actions";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { m } from "../../i18n/messages.ts";
import { setComposerDraftText, waitForComposerDraftsLoaded } from "../../state/composerDrafts.ts";
import { captainReachAtom } from "../../state/peerLinks.ts";
import { readPreferences } from "../../state/preferences.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentSession } from "../../state/server.ts";
import { environmentServerConfigsAtom } from "../../state/threadList.ts";
import { environmentProjects, environmentThreadShells } from "../../state/threads.ts";
import {
  arrangeTopicProjects,
  projectCoordinatorKeysAtom,
  refreshTopicProjects,
  runTopicProjectCommand,
  topicProjectCommands,
  topicProjectsAtom,
} from "../../state/topicProjects.ts";
import { alert } from "../../ui/uikit.ts";
import { buildModelOptions } from "../modelPicker/modelOptions.ts";
import { moveThreadToCaptain, setThreadCaptain } from "../thread/threadCaptainActions.ts";

const refOf = ({
  environmentId,
  id,
}: Pick<EnvironmentThreadShell, "environmentId" | "id">): ScopedThreadRef => ({
  environmentId,
  threadId: id,
});

const actions = createTopicProjectActions({
  registry: appAtomRegistry,
  projects: {
    arrangeTopicProjects,
    projectCoordinatorKeysAtom,
    refreshTopicProjects,
    runTopicProjectCommand,
    topicProjectCommands,
    topicProjectsAtom,
  },
  environmentProjectsAtom: environmentProjects.projectsAtom,
  threadShellsAtom: environmentThreadShells.quietThreadShellsAtom,
  serverConfigsAtom: environmentServerConfigsAtom,
  sessionStateAtom: environmentSession.sessionStateAtom,
  captainReachAtom,
  readLastModel: async () => {
    await waitForComposerDraftsLoaded();
    return readPreferences().lastModelSelection;
  },
  buildModelOptions,
  setDraftText: setComposerDraftText,
  setThreadCaptain: (thread, captain, _m, options) =>
    setThreadCaptain(refOf(thread), captain, options),
  moveThreadToCaptain: (thread, move) => moveThreadToCaptain(refOf(thread), move),
  getMessages: () => m,
  alert,
});

export const {
  createTopicProject,
  moveThreadToTopicProject,
  arrangeTopicProject,
  changeProjectResponsibility,
} = actions;

/**
 * Files a chat that is about to start as its project's main one. False when it could not be; the
 * chat starts regardless.
 */
export const fileProjectCoordinator = (
  { environmentId, threadId }: ScopedThreadRef,
  slug: string,
): Promise<boolean> => actions.fileProjectCoordinator({ environmentId, id: threadId }, slug);

/** Makes a chat the captain of its project, and its main chat where it is not yet. */
export const enableCoordinatorMode = (
  { environmentId, threadId }: ScopedThreadRef,
  slug: string,
): Promise<void> => actions.enableCoordinatorMode({ environmentId, id: threadId }, slug);
