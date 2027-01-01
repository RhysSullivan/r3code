import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { TopicProjectTarget } from "@t3tools/client-runtime/topic-project-details";

/**
 * Stands for the chat being written on a project's page, which has no thread yet. Its composer
 * keeps the draft under `topicProjectDraftKey`, where the project list looks for unsent text.
 */
export const projectChatDraftRef = ({
  environmentId,
  slug,
}: TopicProjectTarget): ScopedThreadRef => ({
  environmentId,
  threadId: ThreadId.make(`~topic-project~${slug}`),
});
