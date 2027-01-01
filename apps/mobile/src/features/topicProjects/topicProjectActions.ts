import { createTopicProjectActions } from "@t3tools/client-runtime/state/topic-project-actions";
import { getMessages } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { buildModelOptions } from "../../lib/modelOptions";
import { appAtomRegistry } from "../../state/atom-registry";
import { captainReachAtom } from "../../state/peerLinks";
import { environmentProjects } from "../../state/projects";
import { environmentServerConfigsAtom } from "../../state/server";
import { environmentSession } from "../../state/session";
import { environmentThreadShells } from "../../state/threads";
import {
  setComposerDraftText,
  stickyComposerModelSelectionAtom,
  waitForComposerDraftsLoaded,
} from "../../state/use-composer-drafts";
import { moveThreadToCaptain, setThreadCaptain } from "../threads/threadCaptainActions";
import {
  arrangeTopicProjects,
  projectCoordinatorKeysAtom,
  refreshTopicProjects,
  runTopicProjectCommand,
  topicProjectCommands,
  topicProjectsAtom,
} from "./topicProjectsApi";

export const {
  createTopicProject,
  moveThreadToTopicProject,
  fileProjectCoordinator,
  enableCoordinatorMode,
  arrangeTopicProject,
  changeProjectResponsibility,
} = createTopicProjectActions({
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
    return appAtomRegistry.get(stickyComposerModelSelectionAtom);
  },
  buildModelOptions: (serverConfig, current, workspaceId) =>
    buildModelOptions(serverConfig, current, undefined, workspaceId),
  setDraftText: setComposerDraftText,
  setThreadCaptain,
  moveThreadToCaptain,
  getMessages,
  alert: Dialog.alert,
});
