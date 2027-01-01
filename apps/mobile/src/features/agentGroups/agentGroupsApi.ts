import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { moreAgentGroups } from "@t3tools/client-runtime/agent-groups";
import { createAgentGroupAtoms } from "@t3tools/client-runtime/state/agent-groups";
import { isAgentGroupThread } from "@t3tools/contracts/agentGroups";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { connectionAtomRuntime } from "../../connection/runtime";
import { environmentPresentations } from "../../state/presentation";
import { useEnvironmentQuery } from "../../state/query";
import { environmentShell } from "../../state/shell";
import { environmentThreadShells } from "../../state/threads";

export const {
  agentGroupEnvironmentIdsAtom,
  mentionedGroupsAtom,
  agentGroupAtom,
  agentGroupFeedAtoms,
  groupMentionPageAtom,
  changeGroupMention,
} = createAgentGroupAtoms({
  runtime: connectionAtomRuntime,
  serverConfigsAtom: environmentPresentations.serverConfigsAtom,
  shellStateAtom: environmentShell.stateValueAtom,
  threadShellsAtom: environmentThreadShells.quietThreadShellsAtom,
});

/** The machines that have Group chats on in Labs. */
export const useAgentGroupEnvironmentIds = () => useAtomValue(agentGroupEnvironmentIdsAtom);

/** Group chats of every machine that has them, read further back as `showMore` is called. */
export function useAgentGroupFeed() {
  const { limitAtom, feedAtom } = agentGroupFeedAtoms(useAgentGroupEnvironmentIds());
  const feed = useAtomValue(feedAtom);
  const setLimit = useAtomSet(limitAtom);
  return { ...feed, showMore: () => setLimit(moreAgentGroups) };
}

/** A group chat's agents and what it is for, or null for any other chat. */
export const useAgentGroup = (threadRef: ScopedThreadRef | null) =>
  useEnvironmentQuery(
    threadRef !== null && isAgentGroupThread(threadRef.threadId)
      ? agentGroupAtom({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId },
        })
      : null,
  ).data;
