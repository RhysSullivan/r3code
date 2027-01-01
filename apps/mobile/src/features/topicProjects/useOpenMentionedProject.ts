import { resolveProjectMention } from "@t3tools/client-runtime/topic-projects";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProjectContextRecord } from "@t3tools/contracts/composerContext";
import { useNavigation } from "@react-navigation/native";

import { scopedThreadKey } from "../../lib/scopedEntities";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentThreadShells } from "../../state/threads";
import { useOpenThreadLink } from "../threads/useOpenThreadLink";
import { showProjectChatEnd } from "./showProjectChatEnd";
import { topicProjectHostsAtom, topicProjectsAtom } from "./topicProjectsApi";

/**
 * Opens a mentioned Claude Project where its row does: its main chat, or its page while it has
 * none, which also says when the project is gone. `viaEnvironmentId` is the machine of the message.
 */
export function useOpenMentionedProject(viaEnvironmentId: EnvironmentId | null) {
  const navigation = useNavigation();
  const openThreadLink = useOpenThreadLink(viaEnvironmentId);
  return (
    record: Pick<ProjectContextRecord, "environmentId" | "slug" | "name" | "mainThreadId">,
  ) => {
    const hosts = appAtomRegistry.get(topicProjectHostsAtom);
    const isReadable = (id: EnvironmentId) => hosts.some((host) => host.environmentId === id);
    const { environmentId, mainThreadId } = resolveProjectMention(
      record,
      appAtomRegistry.get(topicProjectsAtom),
      isReadable(record.environmentId),
    );
    const shell =
      mainThreadId &&
      appAtomRegistry.get(
        environmentThreadShells.quietThreadShellAtom({ environmentId, threadId: mainThreadId }),
      );
    // Without the machine's project list, the chat is a better guess than a page that needs it.
    if (mainThreadId !== null && (shell ? shell.archivedAt === null : !isReadable(environmentId))) {
      showProjectChatEnd(scopedThreadKey(environmentId, mainThreadId));
      openThreadLink({ environmentId, threadId: mainThreadId });
      return;
    }
    navigation.navigate("TopicProject", { environmentId, slug: record.slug });
  };
}
