import { useAtomValue } from "@effect/atom-react";
import {
  type ResponsibilityScope,
  responsibilityScope,
} from "@t3tools/client-runtime/responsibilities";
import { type TopicProject, topicProjectMainChatRef } from "@t3tools/client-runtime/topic-projects";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { useEffect, useMemo } from "react";

import { scopedThreadKey } from "../../lib/scopedEntities";
import { environmentThreadShells } from "../../state/threads";
import { useLaunchingThreads } from "../../state/use-pending-new-tasks";
import {
  findProjectForThread,
  indexThreadsById,
  withoutProjectCoordinators,
} from "./topicProjects";
import * as topicProjectsApi from "./topicProjectsApi";
import {
  changingProjectMachinesAtom,
  followProjectChanges,
  followProjectChats,
  offlineProjectMachinesAtom,
  projectCoordinatorKeysAtom,
  topicProjectArrangementAtom,
  topicProjectHostsAtom,
  topicProjectsAtom,
} from "./topicProjectsApi";
import { useProjectsCurrent } from "./useProjectsCurrent";

export function useTopicProjects() {
  return useAtomValue(topicProjectsAtom);
}

/** Machines that have projects at all; empty while every connected one runs an older version. */
export function useTopicProjectHosts() {
  return useAtomValue(topicProjectHostsAtom);
}

export function useHasTopicProjects() {
  return useAtomValue(topicProjectsAtom, (projects) => projects.length > 0);
}

/**
 * Every thread this phone has loaded or is starting, by id. Holds still while threads only stream.
 */
export function useThreadsById() {
  return indexThreadsById(
    useLaunchingThreads(useAtomValue(environmentThreadShells.quietThreadShellsAtom)),
  );
}

/** What the list in one of a project's main chats covers. */
export function useResponsibilityScope(
  { slug }: Pick<TopicProject, "slug">,
  hostRef: ScopedThreadRef,
): ReadonlyArray<ResponsibilityScope> {
  const arrangement = useAtomValue(topicProjectArrangementAtom);
  const threadsById = useThreadsById();
  return responsibilityScope(arrangement, slug, (project) =>
    project.slug === slug ? hostRef : topicProjectMainChatRef(project, threadsById),
  );
}

/** Machines that are away, and whether what their projects last said is known here. */
export const useOfflineProjectMachines = () => useAtomValue(offlineProjectMachinesAtom);

/** The project a thread belongs to, or null. */
export function useThreadTopicProject(
  thread: Pick<EnvironmentThreadShell, "environmentId" | "id"> | null,
) {
  const projects = useTopicProjects();
  const hosts = useTopicProjectHosts();
  // A notification can open a chat before any list has read the projects.
  useTopicProjectsRefresh(thread !== null && hosts.length === 0);
  return thread === null
    ? null
    : (findProjectForThread(projects, thread.environmentId, thread.id)?.project ?? null);
}

export function useIsProjectCoordinator(
  thread: Pick<EnvironmentThreadShell, "environmentId" | "id"> | null,
) {
  const key = thread && scopedThreadKey(thread.environmentId, thread.id);
  return useAtomValue(projectCoordinatorKeysAtom, (keys) => key !== null && keys.has(key));
}

/**
 * The threads a list shows beside Projects. A search hides Projects, so its results keep the main
 * chats.
 */
export function useThreadsBesideProjects(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  searching = false,
) {
  const coordinatorKeys = useAtomValue(projectCoordinatorKeysAtom);
  return useMemo(
    () => (searching ? threads : withoutProjectCoordinators(threads, coordinatorKeys)),
    [threads, coordinatorKeys, searching],
  );
}

/** Keeps the cached projects current while `visible`: on return, on foreground, on connecting. */
export const useTopicProjectsRefresh = (visible: boolean) =>
  useProjectsCurrent(topicProjectsApi, visible);

/**
 * Reads projects again when their captain may have changed them, such as given one its name. Also
 * while the list is under an open chat, so it is current on the way back.
 */
export function useTopicProjectChangesRefresh() {
  const machines = useAtomValue(changingProjectMachinesAtom);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a machine only says that a project's list changed, and the list is read again over HTTP
  useEffect(() => followProjectChanges(machines), [machines]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- machines push thread changes but not project ones, so a finished turn is the signal to read projects again
  useEffect(followProjectChats, []);
}
