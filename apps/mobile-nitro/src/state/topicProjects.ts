import { createTopicProjectAtoms } from "@t3tools/client-runtime/state/topic-projects";
import { indexTopicProjectThreadsById } from "@t3tools/client-runtime/topic-projects";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../connection/runtime.ts";
import { appAtomRegistry } from "./registry.ts";
import { environmentSession } from "./server.ts";
import { workspaceConnections } from "./threadList.ts";
import { launchingChatsAtom, withLaunchingThreads } from "./threadOutbox.ts";
import { environmentThreadShells, foregroundReturnsAtom } from "./threads.ts";

/** Every machine's projects as one list, how the user arranged them, and changing both. */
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

/** Every thread this phone has loaded or is starting, by id. Holds still while threads only stream. */
export const threadsByIdAtom = Atom.make((get) =>
  indexTopicProjectThreadsById(
    withLaunchingThreads(
      get(environmentThreadShells.quietThreadShellsAtom),
      get(launchingChatsAtom),
    ),
  ),
).pipe(Atom.withLabel("nitro:threads-by-id"));
