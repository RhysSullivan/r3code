import {
  AgentGroupListResult,
  type AgentGroupMentionChange,
  AgentGroupMentionPage,
  type AgentGroupMentionQuery,
  awaitsMentionedUser,
  isAgentGroupThread,
} from "@t3tools/contracts/agentGroups";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as HttpClient from "effect/http/HttpClient";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { activityFollowedAtom } from "../activityChanges.ts";
import {
  agentGroupsRevision,
  createAgentGroupFeedAtoms,
  createGroupMentionPages,
  groupMentionsRevision,
} from "../agentGroups.ts";
import type { EnvironmentServerConfig } from "../connection/presentation.ts";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import { scopedThreadKey, scopeThreadRef } from "../environment/scoped.ts";
import { executeConnectedEnvironmentHttpRequest } from "./environmentHttpAuth.ts";
import type { EnvironmentShellState } from "./environmentShells.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import { persistQuery } from "./queryPersistence.ts";
import { createEnvironmentCommand, createEnvironmentQueryAtomFamily } from "./runtime.ts";

const REQUEST_TIMEOUT_MS = 15_000;
const REFRESH_MS = 60_000;

/** The chats agents have with each other, and what they wrote to the user there. */
export function createAgentGroupAtoms<R, E>(input: {
  readonly runtime: Atom.AtomRuntime<EnvironmentRegistry | HttpClient.HttpClient | R, E>;
  readonly serverConfigsAtom: Atom.Atom<ReadonlyMap<EnvironmentId, EnvironmentServerConfig>>;
  readonly shellStateAtom: (environmentId: EnvironmentId) => Atom.Atom<EnvironmentShellState>;
  readonly threadShellsAtom: Atom.Atom<ReadonlyArray<EnvironmentThreadShell>>;
}) {
  const { runtime } = input;

  /** The machines that have Group chats on in Labs, those that are away too. */
  const agentGroupEnvironmentIdsAtom = Atom.make((get) =>
    [...get(input.serverConfigsAtom)].flatMap(([id, config]) =>
      config.settings.agentGroupsEnabled === true ? [id] : [],
    ),
  ).pipe(Atom.withLabel("agent-group-environments"));

  /** The group chats an agent wrote to the user in, by key and as text, so that it hardly changes. */
  const mentionedGroupsAtom = Atom.make((get) =>
    get(input.threadShellsAtom)
      .flatMap(({ id, environmentId, source }) =>
        isAgentGroupThread(id) && awaitsMentionedUser(source)
          ? [scopedThreadKey(scopeThreadRef(environmentId, id))]
          : [],
      )
      .join("\n"),
  ).pipe(Atom.withLabel("mentioned-group-chats"));

  const revisionAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const { snapshot } = get(input.shellStateAtom(environmentId));
      return Option.isSome(snapshot) ? agentGroupsRevision(snapshot.value.threads) : "";
    }).pipe(Atom.withLabel(`agent-groups-revision:${environmentId}`)),
  );

  const pageAtom = createEnvironmentQueryAtomFamily(runtime, {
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

  /** A group chat's agents and what it is for. */
  const agentGroupAtom = createEnvironmentQueryAtomFamily(runtime, {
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
      Atom.withLabel(`agent-group-mention-changes:${environmentId}`),
    ),
  );

  const mentionsRevisionAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const { snapshot } = get(input.shellStateAtom(environmentId));
      const revision = Option.isSome(snapshot) ? groupMentionsRevision(snapshot.value.threads) : "";
      return `${get(mentionChangesAtom(environmentId))}:${get(activityFollowedAtom)}:${revision}`;
    }).pipe(Atom.withLabel(`agent-group-mentions-revision:${environmentId}`)),
  );

  const mentionsAtom = createEnvironmentQueryAtomFamily(runtime, {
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

  const groupMentionPageAtom = createGroupMentionPages(({ environmentId, list, before }) =>
    mentionsAtom({ environmentId, input: { list, ...(before === undefined ? {} : { before }) } }),
  );

  /** Snoozes, settles or brings back a group chat's row in Activity. The chat itself goes on. */
  const changeGroupMention = createEnvironmentCommand(runtime, {
    label: "environment-data:server:change-agent-group-mention",
    execute: (
      {
        threadId,
        change,
      }: { readonly threadId: ThreadId; readonly change: AgentGroupMentionChange },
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
          Effect.sync(() =>
            registry.update(mentionChangesAtom(environmentId), (count) => count + 1),
          ),
        ),
      ),
  });

  /** Group chats of several machines, read further back as the limit grows. */
  const agentGroupFeedAtoms = createAgentGroupFeedAtoms(({ environmentId, before }) =>
    Atom.map(pageAtom({ environmentId, input: before === undefined ? {} : { before } }), (result) =>
      AsyncResult.getOrElse(result, () => null),
    ),
  );

  return {
    agentGroupEnvironmentIdsAtom,
    mentionedGroupsAtom,
    agentGroupAtom,
    agentGroupFeedAtoms,
    groupMentionPageAtom,
    changeGroupMention,
  };
}
