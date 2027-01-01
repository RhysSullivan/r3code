import { activityFollowedAtom } from "@t3tools/client-runtime/activity-changes";
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import {
  agentGroupsRevision,
  createAgentGroupFeedAtoms,
  createGroupMentionPages,
  groupMentionsRevision,
  moreAgentGroups,
} from "@t3tools/client-runtime/agent-groups";
import { executeConnectedEnvironmentHttpRequest } from "@t3tools/client-runtime/state/environmentHttpAuth";
import { persistQuery } from "@t3tools/client-runtime/state/query-persistence";
import {
  createEnvironmentCommand,
  createEnvironmentQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import {
  AgentGroupListResult,
  type AgentGroupMentionChange,
  AgentGroupMentionPage,
  type AgentGroupMentionQuery,
  isAgentGroupThread,
} from "@t3tools/contracts/agentGroups";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../connection/runtime";
import { environmentPresentations, environmentSummaries } from "../state/presentation";
import { environmentQueryDataAtom, useEnvironmentQuery } from "../state/query";
import { environmentShell } from "../state/shell";

const REQUEST_TIMEOUT_MS = 15_000;
const REFRESH_MS = 60_000;

const environmentIdsAtom = Atom.make((get) => {
  const configs = get(environmentPresentations.serverConfigsAtom);
  return get(environmentSummaries.connectedEnvironmentIdsAtom).filter(
    (id) => configs.get(id)?.settings.agentGroupsEnabled === true,
  );
}).pipe(Atom.withLabel("web:agent-group-environments"));

const enabledEnvironmentIdsAtom = Atom.make((get) =>
  [...get(environmentPresentations.serverConfigsAtom)].flatMap(([id, config]) =>
    config.settings.agentGroupsEnabled === true ? [id] : [],
  ),
).pipe(Atom.withLabel("web:agent-group-enabled-environments"));

/** Those that are away too, whose mentions of the user stay listed as they were last seen. */
export const useGroupMentionEnvironmentIds = (): ReadonlyArray<EnvironmentId> =>
  useAtomValue(enabledEnvironmentIdsAtom);

/** The connected machines that have Group chats on in Labs. */
export const useAgentGroupEnvironmentIds = (): ReadonlyArray<EnvironmentId> =>
  useAtomValue(environmentIdsAtom);

const revisionAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const { snapshot } = get(environmentShell.stateValueAtom(environmentId));
    return Option.isSome(snapshot) ? agentGroupsRevision(snapshot.value.threads) : "";
  }).pipe(Atom.withLabel(`web:agent-groups-revision:${environmentId}`)),
);

const pageAtom = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:server:agent-groups",
  execute: ({ before }: { readonly before?: string }) => {
    const query = before === undefined ? {} : { before };
    return executeConnectedEnvironmentHttpRequest({
      group: "agentGroups",
      method: "GET",
      url: (urls) => urls.list({ query }),
      timeoutMs: REQUEST_TIMEOUT_MS,
      request: ({ client, headers }) => client.list({ headers, query }),
    });
  },
  persistence: persistQuery(AgentGroupListResult),
  refreshIntervalMs: REFRESH_MS,
  refreshTrigger: ({ environmentId }) => revisionAtom(environmentId),
});

const groupAtom = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:server:agent-group",
  execute: (params: { readonly threadId: ThreadId }) =>
    executeConnectedEnvironmentHttpRequest({
      group: "agentGroups",
      method: "GET",
      url: (urls) => urls.get({ params }),
      timeoutMs: REQUEST_TIMEOUT_MS,
      request: ({ client, headers }) => client.get({ headers, params }),
    }),
  refreshTrigger: ({ environmentId }) => revisionAtom(environmentId),
});

/** Counts what the user did here with mentions, which their machine tells nobody. */
const mentionChangesAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(0).pipe(
    Atom.keepAlive,
    Atom.withLabel(`web:agent-group-mention-changes:${environmentId}`),
  ),
);

const mentionsRevisionAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const { snapshot } = get(environmentShell.stateValueAtom(environmentId));
    const revision = Option.isSome(snapshot) ? groupMentionsRevision(snapshot.value.threads) : "";
    return `${get(mentionChangesAtom(environmentId))}:${get(activityFollowedAtom)}:${revision}`;
  }).pipe(Atom.withLabel(`web:agent-group-mentions-revision:${environmentId}`)),
);

const mentionsAtom = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:server:agent-group-mentions",
  execute: (query: AgentGroupMentionQuery) =>
    executeConnectedEnvironmentHttpRequest({
      group: "agentGroups",
      method: "GET",
      url: (urls) => urls.mentions({ query }),
      timeoutMs: REQUEST_TIMEOUT_MS,
      request: ({ client, headers }) => client.mentions({ headers, query }),
    }),
  persistence: persistQuery(AgentGroupMentionPage, { isForAway: true }),
  refreshIntervalMs: REFRESH_MS,
  refreshTrigger: ({ environmentId }) => mentionsRevisionAtom(environmentId),
});

export const groupMentionPageAtom = createGroupMentionPages(({ environmentId, list, before }) =>
  mentionsAtom({ environmentId, input: { list, ...(before === undefined ? {} : { before }) } }),
);

/** Snoozes, settles or brings back a group chat's row in Activity. The chat itself goes on. */
export const changeGroupMention = createEnvironmentCommand(connectionAtomRuntime, {
  label: "environment-data:server:change-agent-group-mention",
  execute: (
    { threadId, change }: { readonly threadId: ThreadId; readonly change: AgentGroupMentionChange },
    registry,
    environmentId,
  ) =>
    executeConnectedEnvironmentHttpRequest({
      group: "agentGroups",
      method: "POST",
      url: (urls) => urls.changeMention({ params: { threadId } }),
      timeoutMs: REQUEST_TIMEOUT_MS,
      request: ({ client, headers }) =>
        client.changeMention({ headers, params: { threadId }, payload: change }),
    }).pipe(
      Effect.tap(() =>
        Effect.sync(() => registry.update(mentionChangesAtom(environmentId), (count) => count + 1)),
      ),
    ),
});

const feedAtoms = createAgentGroupFeedAtoms(({ environmentId, before }) =>
  environmentQueryDataAtom(
    pageAtom({ environmentId, input: before === undefined ? {} : { before } }),
  ),
);

/** Group chats of every machine that has them, read further back as `showMore` is called. */
export function useAgentGroupFeed() {
  const { limitAtom, feedAtom } = feedAtoms(useAgentGroupEnvironmentIds());
  const feed = useAtomValue(feedAtom);
  const setLimit = useAtomSet(limitAtom);
  return { ...feed, showMore: () => setLimit(moreAgentGroups) };
}

const hasGroupsAtom = Atom.make(
  (get) => get(feedAtoms(get(environmentIdsAtom)).feedAtom).items.length > 0,
).pipe(Atom.withLabel("web:has-agent-groups"));

/** Whether there is a group chat at all, and with it a section in the sidebar. */
export const useHasAgentGroups = (): boolean => useAtomValue(hasGroupsAtom);

/** A group chat's agents and what it is for, or null for any other chat. */
export const useAgentGroup = (threadRef: ScopedThreadRef | null) =>
  useEnvironmentQuery(
    threadRef !== null && isAgentGroupThread(threadRef.threadId)
      ? groupAtom({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId },
        })
      : null,
  ).data;
