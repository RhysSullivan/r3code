import { createTopicProjectAtoms } from "@t3tools/client-runtime/state/topic-projects";

import { connectionAtomRuntime } from "../../connection/runtime";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentSession } from "../../state/session";
import { environmentThreadShells, foregroundReturnsAtom } from "../../state/threads";
import { workspaceConnections } from "../../state/workspace";

export { topicProjectErrorMessage } from "@t3tools/client-runtime/topic-project-responses";

export const {
  followProjectResponsibilities,
  topicProjectCommands,
  runTopicProjectCommand,
  topicProjectChangesAtom,
  topicProjectWorkDoneAtom,
  topicProjectResponsibilitiesAtom,
  topicProjectHostsAtom,
  offlineProjectMachinesAtom,
  topicProjectsAtom,
  topicProjectArrangementAtom,
  canReorderTopicProjectsAtom,
  canNestTopicProjectsAtom,
  arrangeTopicProjects,
  projectCoordinatorKeysAtom,
  refreshTopicProjects,
  knownProjectMachinesAtom,
  connectedProjectMachinesAtom,
  changingProjectMachinesAtom,
  restoreProjectsOf,
  keepProjectsCurrent,
  followProjectChanges,
  followProjectChats,
} = createTopicProjectAtoms({
  runtime: connectionAtomRuntime,
  registry: appAtomRegistry,
  environmentsAtom: workspaceConnections.environmentsAtom,
  sessionStateAtom: environmentSession.sessionStateAtom,
  threadShellsAtom: environmentThreadShells.quietThreadShellsAtom,
  foregroundReturnsAtom,
});
