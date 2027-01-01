import { matchAgentGroupMembers } from "@t3tools/client-runtime/agent-groups";
import {
  matchComposerThreadItems,
  type ComposerThreadItem,
} from "@t3tools/client-runtime/composerThreadItems";
import type { AgentGroupMember } from "@t3tools/contracts/agentGroups";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

// Only an agent on the group's own machine can be in it.
const NO_LINKED_ENVIRONMENTS: ReadonlyMap<EnvironmentId, string> = new Map();

type ThreadSearch = Parameters<typeof matchComposerThreadItems>;

/** What `@` offers in a group chat: its agents, then the other chats of that machine. */
export function groupMentionItems(
  members: ReadonlyArray<AgentGroupMember>,
  search: Omit<ThreadSearch[0], "linkedEnvironments">,
  resolve: ThreadSearch[1],
): Array<ComposerThreadItem> {
  const { environmentId, query, shells } = search;
  const matched = matchAgentGroupMembers(
    members,
    environmentId,
    query,
    (member) =>
      shells.find(
        (shell) =>
          shell.environmentId === (member.environmentId ?? environmentId) &&
          shell.id === member.threadId,
      )?.title,
  );
  const listed = new Set(matched.map(({ id }) => id));
  return [
    ...matched,
    ...matchComposerThreadItems(
      { ...search, linkedEnvironments: NO_LINKED_ENVIRONMENTS },
      resolve,
    ).filter(({ id }) => !listed.has(id)),
  ];
}
