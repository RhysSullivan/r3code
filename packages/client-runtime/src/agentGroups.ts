import type {
  AgentGroupListResult,
  AgentGroupMember,
  AgentGroupMentionPage,
  AgentGroupSummary,
} from "@t3tools/contracts/agentGroups";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { foldSearchQuery } from "@t3tools/shared/paletteSearch";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import type { ComposerThreadItem } from "./composerThreadItems.ts";
import { createMachinePages, type MachinePageTarget } from "./workDone.ts";

export interface ListedAgentGroup extends AgentGroupSummary {
  readonly environmentId: EnvironmentId;
}

export interface AgentGroupFeed {
  /** Newest post first, across every machine. */
  readonly items: ReadonlyArray<ListedAgentGroup>;
  /** Older ones are there, or on their way. */
  readonly hasMore: boolean;
  readonly isLoading: boolean;
}

/** Changes when a group was posted in, opened, closed or renamed. */
export const agentGroupsRevision = (
  threads: ReadonlyArray<Pick<OrchestrationV2ThreadShell, "id" | "agentGroup" | "updatedAt">>,
): string =>
  threads
    .flatMap(({ id, agentGroup, updatedAt }) =>
      agentGroup === true ? [`${id}:${updatedAt.epochMilliseconds}`] : [],
    )
    .sort()
    .join();

/**
 * The newest `limit` groups of several machines, each read page by page. A page is read only while
 * an older group of one machine could still belong above what is shown of the others.
 */
function collectAgentGroups(
  environmentIds: ReadonlyArray<EnvironmentId>,
  limit: number,
  /** Undefined while the page is on its way or out of reach. */
  readPage: (
    environmentId: EnvironmentId,
    before: string | undefined,
  ) => AgentGroupListResult | undefined,
): AgentGroupFeed {
  const found = new Map<string, ListedAgentGroup>();
  const machines = environmentIds.map((environmentId) => ({
    environmentId,
    next: undefined as string | undefined,
    reached: "",
    isWaiting: false,
  }));
  const read = (machine: (typeof machines)[number]) => {
    const { environmentId } = machine;
    const page = readPage(environmentId, machine.next);
    if (page === undefined) {
      machine.isWaiting = true;
      return;
    }
    machine.next = page.next;
    machine.reached = page.groups.at(-1)?.lastPostAt ?? machine.reached;
    for (const group of page.groups) {
      const key = `${environmentId}:${group.threadId}`;
      // One that moved up since is on an older page too, as it was then.
      if ((found.get(key)?.lastPostAt ?? "") < group.lastPostAt) {
        found.set(key, { ...group, environmentId });
      }
    }
  };
  machines.forEach(read);
  for (;;) {
    const open = machines.filter(({ next }) => next !== undefined);
    const frontier = open.reduce(
      (newest, { reached }) => (reached > newest ? reached : newest),
      "",
    );
    const items = [...found.values()]
      .filter(({ lastPostAt }) => lastPostAt >= frontier)
      .sort((left, right) => right.lastPostAt.localeCompare(left.lastPostAt));
    // The machine whose oldest read group is newest hides the most.
    const [furthest] = open
      .filter(({ isWaiting }) => !isWaiting)
      .sort((left, right) => right.reached.localeCompare(left.reached));
    if (items.length >= limit || furthest === undefined) {
      return {
        items: items.slice(0, limit),
        hasMore: items.length > limit || open.length > 0,
        isLoading: machines.some(({ isWaiting }) => isWaiting),
      };
    }
    read(furthest);
  }
}

const FEED_PAGE = 30;
export const moreAgentGroups = (limit: number) => limit + FEED_PAGE;

export function createAgentGroupFeedAtoms(
  pageAtom: (target: {
    readonly environmentId: EnvironmentId;
    readonly before: string | undefined;
  }) => Atom.Atom<AgentGroupListResult | null>,
) {
  const family = Atom.family((key: string) => {
    const environmentIds = JSON.parse(key) as ReadonlyArray<EnvironmentId>;
    const limitAtom = Atom.make(FEED_PAGE);
    const feedAtom = Atom.make((get) =>
      collectAgentGroups(
        environmentIds,
        get(limitAtom),
        (environmentId, before) => get(pageAtom({ environmentId, before })) ?? undefined,
      ),
    ).pipe(Atom.withLabel("agent-group-feed"));
    return { limitAtom, feedAtom };
  });
  return (environmentIds: ReadonlyArray<EnvironmentId>) => family(JSON.stringify(environmentIds));
}

/** Changes with the groups, and when the user was in one, which decides where it opens next. */
export const groupMentionsRevision = (
  threads: ReadonlyArray<
    Pick<OrchestrationV2ThreadShell, "id" | "agentGroup" | "updatedAt" | "lastVisitedAt">
  >,
): string =>
  [
    agentGroupsRevision(threads),
    ...threads.flatMap(({ id, agentGroup, lastVisitedAt }) =>
      agentGroup === true && lastVisitedAt != null
        ? [`${id}:${lastVisitedAt.epochMilliseconds}`]
        : [],
    ),
  ].join();

/** What agents wrote to the user in a machine's group chats. */
export const createGroupMentionPages = (
  queryAtom: (
    target: MachinePageTarget,
  ) => Atom.Atom<AsyncResult.AsyncResult<AgentGroupMentionPage, unknown>>,
) =>
  createMachinePages(queryAtom, ({ mentions, ...rest }, { environmentId }) => ({
    ...rest,
    entries: mentions.map((mention) => ({
      ...mention,
      id: `${mention.threadId}:${mention.about ?? mention.postId}`,
      environmentId,
    })),
  }));

/** The agents of a group the `@` menu offers there, before every other chat. */
export const matchAgentGroupMembers = (
  members: ReadonlyArray<AgentGroupMember>,
  environmentId: EnvironmentId,
  query: string,
  titleOf: (member: AgentGroupMember) => string | undefined,
): ReadonlyArray<ComposerThreadItem> => {
  const wanted = foldSearchQuery(query);
  return members.flatMap((member) => {
    const thread = {
      environmentId: member.environmentId ?? environmentId,
      threadId: member.threadId,
    };
    const title = titleOf(member) ?? member.handle;
    return member.handle.includes(wanted) || foldSearchQuery(title).includes(wanted)
      ? [
          {
            id: `thread:${thread.environmentId}:${member.threadId}`,
            type: "thread" as const,
            thread,
            label: title,
            description: `@${member.handle}`,
            matchedByTypo: false,
          },
        ]
      : [];
  });
};
