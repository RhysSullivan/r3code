import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { resolveProjectMention } from "@t3tools/client-runtime/topic-projects";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProjectContextRecord } from "@t3tools/contracts/composerContext";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { StackNavigationProp } from "nitro-ui-navigation";

import type { DetailRoutes } from "../../routes.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentThreadShells } from "../../state/threads.ts";
import { topicProjectHostsAtom, topicProjectsAtom } from "../../state/topicProjects.ts";
import { openThreadLink } from "../thread/MessageMarkdown.tsx";
import { showProjectChatEnd } from "./showProjectChatEnd.ts";

/**
 * Opens a mentioned project where its row does: its main chat, or its page while it has none, which
 * also says when the project is gone. `via` is the thread of the message.
 */
export function openMentionedProject(
  navigation: StackNavigationProp<DetailRoutes>,
  via: ScopedThreadRef,
  record: Pick<ProjectContextRecord, "environmentId" | "slug" | "name" | "mainThreadId">,
): void {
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
    const ref = { environmentId, threadId: mainThreadId };
    showProjectChatEnd(scopedThreadKey(ref));
    openThreadLink(navigation, via, ref);
    return;
  }
  navigation.push("TopicProject", { environmentId, slug: record.slug });
}
