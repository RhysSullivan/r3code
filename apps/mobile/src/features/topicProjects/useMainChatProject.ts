import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { mainChatProject, type TopicProject } from "./topicProjects";
import { useThreadsById, useTopicProjects } from "./useTopicProjects";

/** The project whose main chat this is, once it has a captain. */
export function useMainChatProject(ref: ScopedThreadRef | null): TopicProject | null {
  const threadsById = useThreadsById();
  return mainChatProject(useTopicProjects(), ref, threadsById);
}
