import { useAtomMount, useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  type ResponsibilityScope,
  responsibilityScope,
} from "@t3tools/client-runtime/responsibilities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { threadFamilyRead, type ThreadFamilyRead } from "@t3tools/client-runtime/state/threads";
import {
  mainChatProject,
  withoutProjectCoordinators,
} from "@t3tools/client-runtime/topic-project-details";
import {
  findProjectForThread,
  type TopicProject,
  topicProjectMainChatRef,
} from "@t3tools/client-runtime/topic-projects";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useContext, useEffect, useMemo } from "react";

import { SidebarDrawerContext } from "../../navigation/splitView.ts";
import { threadFamilies } from "../../state/threads.ts";
import {
  changingProjectMachinesAtom,
  connectedProjectMachinesAtom,
  followProjectChanges,
  followProjectChats,
  keepProjectsCurrent,
  knownProjectMachinesAtom,
  offlineProjectMachinesAtom,
  projectCoordinatorKeysAtom,
  restoreProjectsOf,
  threadsByIdAtom,
  topicProjectArrangementAtom,
  topicProjectHostsAtom,
  topicProjectsAtom,
} from "../../state/topicProjects.ts";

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

/** Every thread this phone has loaded or is starting, by id. Holds still while threads only stream. */
export const useThreadsById = () => useAtomValue(threadsByIdAtom);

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
  const key = thread && scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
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
export function useTopicProjectsRefresh(visible: boolean) {
  const known = useAtomValue(knownProjectMachinesAtom);
  const connected = useAtomValue(connectedProjectMachinesAtom);
  useEffect(() => {
    if (visible) restoreProjectsOf(known);
  }, [known, visible]);
  useEffect(() => (visible ? keepProjectsCurrent(connected) : undefined), [connected, visible]);
}

/**
 * Reads projects again when their captain may have changed them, such as given one its name. Also
 * while the list is under an open chat, so it is current on the way back. The sidebar that a finger
 * pulls in leaves it to the one of iOS, which is there all along.
 */
export function useTopicProjectChangesRefresh() {
  const machines = useAtomValue(changingProjectMachinesAtom);
  const isInDrawer = useContext(SidebarDrawerContext) !== null;
  useEffect(
    () => (isInDrawer ? undefined : followProjectChanges(machines)),
    [machines, isInDrawer],
  );
  useEffect(() => (isInDrawer ? undefined : followProjectChats()), [isInDrawer]);
}

/** The project whose main chat this is, once it has a captain. */
export function useMainChatProject(ref: ScopedThreadRef | null): TopicProject | null {
  const threadsById = useThreadsById();
  return mainChatProject(useTopicProjects(), ref, threadsById);
}

/**
 * Loads the finished threads under `ref`, which the thread list leaves out, for as long as the
 * caller is mounted, and says how far that is.
 */
export function useLoadThreadFamily({
  environmentId,
  threadId,
}: ScopedThreadRef): ThreadFamilyRead {
  useAtomMount(threadFamilies.mountAtom(environmentId, threadId, "project-details"));
  return useAtomValue(threadFamilies.familyAtom(environmentId, threadId), threadFamilyRead);
}
