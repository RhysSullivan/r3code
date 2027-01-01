import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { moreAgentGroups } from "@t3tools/client-runtime/agent-groups";
import { isAgentGroupThread } from "@t3tools/contracts/agentGroups";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import {
  agentGroupAtom,
  agentGroupEnvironmentIdsAtom,
  agentGroupFeedAtoms,
} from "../../state/agentGroups.ts";

const NO_GROUP_ATOM = Atom.make(AsyncResult.initial<never>());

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
  AsyncResult.getOrElse(
    useAtomValue(
      threadRef !== null && isAgentGroupThread(threadRef.threadId)
        ? agentGroupAtom({
            environmentId: threadRef.environmentId,
            input: { threadId: threadRef.threadId },
          })
        : NO_GROUP_ATOM,
    ),
    () => null,
  );
