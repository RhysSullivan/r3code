import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useRoute } from "nitro-ui-navigation";

import { ThreadAgentsScreen } from "../thread/ThreadAgentsScreen.tsx";
import { useProjectListHost } from "../../state/projectList.ts";
import { ResponsibilitiesScreen } from "./ResponsibilitiesScreen.tsx";
import { useMainChatProject } from "./useTopicProjects.ts";

/** A thread's agents. The main chat of a project shows what the project takes care of instead. */
export function ProjectAgentsScreen(props: {
  /** Beside the chat, where a project's list stays while the user goes through what it leads to. */
  readonly inspector?: ScopedThreadRef;
}) {
  const { inspector } = props;
  const params = useRoute().params as ScopedThreadRef;
  const chat = inspector ?? params;
  const hostRef = useProjectListHost(chat);
  const project = useMainChatProject(hostRef);
  return project === null ? (
    <ThreadAgentsScreen {...props} />
  ) : (
    <ResponsibilitiesScreen
      hostRef={hostRef}
      project={project}
      isInspector={inspector !== undefined}
    />
  );
}
