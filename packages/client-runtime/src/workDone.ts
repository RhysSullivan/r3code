import type { AgentGroupMentionRow } from "@t3tools/contracts/agentGroups";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { NotificationCard, NotificationWait } from "@t3tools/contracts/chatNotification";
import {
  type WorkDoneEntry,
  type WorkDoneList,
  workDoneListedAt,
} from "@t3tools/contracts/workDoneEntry";
import * as Equal from "effect/Equal";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

/** What agents wrote to the user in a group chat, which has one place in the feed. */
export interface GroupMention extends AgentGroupMentionRow {
  readonly id: string;
  readonly environmentId: EnvironmentId;
}

/** What the agent of an ordinary chat sent the user. */
export interface ChatMessage extends WorkDoneEntry {
  readonly environmentId: EnvironmentId;
  readonly name: string;
}

/** What waits for the user in a chat as a card or without one, or in a workflow. */
export interface ChatCard extends Omit<NotificationWait, "kind"> {
  readonly kind: NotificationCard["kind"] | NotificationWait["kind"];
  readonly id: string;
  readonly environmentId: EnvironmentId;
  readonly name: string;
}

export type FeedEntry = WorkDoneEntry | GroupMention | ChatMessage | ChatCard;
/** One that brings its own chat along, rather than being in the main chat of a project. */
export type PlacedEntry = GroupMention | ChatMessage | ChatCard;

export const isGroupMention = (entry: FeedEntry): entry is GroupMention => "postId" in entry;
export const isChatCard = (entry: FeedEntry): entry is ChatCard => "requestId" in entry;
export const isPlaced = (entry: FeedEntry): entry is PlacedEntry => "environmentId" in entry;

export interface FeedPage {
  readonly entries: ReadonlyArray<FeedEntry>;
  /** Absent on the last page. */
  readonly next?: string | undefined;
  /** Of a machine's group chats or ordinary ones. Projects count theirs elsewhere. */
  readonly settledCount?: number | undefined;
}

/** One project whose finished work a list shows. */
export interface WorkDoneSource<Project> {
  readonly key: string;
  readonly project: Project;
  /** Everything without it, from machines that cannot settle finished work. */
  readonly list?: WorkDoneList | undefined;
}

export interface WorkDoneItem<Project> {
  readonly key: string;
  readonly project: Project;
  readonly entry: FeedEntry;
  /** Where it stands in its list. */
  readonly at: string;
}

export interface WorkDoneFeed<Project> {
  /** Newest first, across every project. */
  readonly items: ReadonlyArray<WorkDoneItem<Project>>;
  /** Older ones are there, or on their way. */
  readonly hasMore: boolean;
  readonly isLoading: boolean;
  /** The sources with a page on its way or out of reach. */
  readonly waitsFor: ReadonlySet<string>;
  /** How many are settled outside of projects. */
  readonly settledCount: number;
}

/**
 * The newest `limit` entries of several projects, each read page by page. Pages are read only while
 * an older entry of one project could still belong above what is shown of the others.
 */
export function collectWorkDone<Project>(
  sources: ReadonlyArray<WorkDoneSource<Project>>,
  limit: number,
  /** Undefined while the page is on its way or out of reach. */
  readPage: (key: string, before: string | undefined) => FeedPage | undefined,
): WorkDoneFeed<Project> {
  const chains = sources.map((source) => {
    const items: Array<WorkDoneItem<Project>> = [];
    const chain = {
      items,
      next: undefined as string | undefined,
      reached: "",
      isWaiting: false,
      settledCount: 0,
    };
    const read = (before: string | undefined) => {
      const page = readPage(source.key, before);
      if (page === undefined) {
        chain.isWaiting = true;
        return;
      }
      chain.next = page.next;
      chain.settledCount = page.settledCount ?? 0;
      for (const entry of page.entries) {
        chain.reached = workDoneListedAt(entry, source.list);
        items.push({
          key: `${source.key}:${entry.id}`,
          project: source.project,
          entry,
          at: chain.reached,
        });
      }
    };
    read(undefined);
    return { key: source.key, chain, read };
  });
  for (;;) {
    // The project whose oldest read entry is newest hides the most.
    const [furthest] = chains
      .filter(({ chain }) => chain.next !== undefined && !chain.isWaiting)
      .sort((left, right) => right.chain.reached.localeCompare(left.chain.reached));
    const open = chains.filter(({ chain }) => chain.next !== undefined);
    const frontier = open.reduce(
      (newest, { chain }) => (chain.reached > newest ? chain.reached : newest),
      "",
    );
    const items = chains
      .flatMap(({ chain }) => chain.items)
      .filter(({ at }) => at >= frontier)
      .sort((left, right) => right.at.localeCompare(left.at));
    if (items.length >= limit || furthest === undefined) {
      return {
        items: items.slice(0, limit),
        hasMore: items.length > limit || open.length > 0,
        isLoading: chains.some(({ chain }) => chain.isWaiting),
        waitsFor: new Set(chains.flatMap(({ chain, key }) => (chain.isWaiting ? [key] : []))),
        settledCount: chains.reduce((sum, { chain }) => sum + chain.settledCount, 0),
      };
    }
    furthest.read(furthest.chain.next);
  }
}

/**
 * Keeps what was on screen of a source while a page of it is read again. What is gone from the
 * others is gone, however long one that is out of reach takes.
 */
export const keepShown = (
  feed: WorkDoneFeed<string>,
  shown: ReadonlyArray<WorkDoneItem<string>>,
): ReadonlyArray<WorkDoneItem<string>> => {
  const known = new Set(feed.items.map(({ key }) => key));
  const kept = shown.filter(({ key, project }) => feed.waitsFor.has(project) && !known.has(key));
  return kept.length === 0
    ? feed.items
    : [...feed.items, ...kept].sort((left, right) => right.at.localeCompare(left.at));
};

/**
 * A project to read finished work of, or a machine to read group chats of, by values alone so that
 * equal lists are one atom.
 */
export interface WorkDoneFeedSource {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  /** Without it, what agents wrote to the user in the machine's group chats. */
  readonly slug?: string | undefined;
  /** What its ordinary chats have for the user. */
  readonly chats?: true | undefined;
  readonly list?: WorkDoneList | undefined;
}

export interface MachinePageTarget {
  readonly environmentId: EnvironmentId;
  readonly list: WorkDoneList;
  readonly before?: string | undefined;
}

/**
 * What a machine has for the user outside of projects, as pages of the feed. A machine that cannot
 * list it has none, so that it never holds up the others.
 */
export const createMachinePages = <Page>(
  queryAtom: (target: MachinePageTarget) => Atom.Atom<AsyncResult.AsyncResult<Page, unknown>>,
  toPage: (page: Page, target: MachinePageTarget) => FeedPage,
) => {
  const family = Atom.family((key: string) => {
    const target = JSON.parse(key) as MachinePageTarget;
    return Atom.map(queryAtom(target), (result): FeedPage | null => {
      const page = AsyncResult.getOrElse(result, () => null);
      if (page !== null) return toPage(page, target);
      return AsyncResult.isFailure(result) ? { entries: [] } : null;
    }).pipe(Atom.withEquality<FeedPage | null>(Equal.equals), Atom.withLabel("machine-page"));
  });
  return (target: MachinePageTarget) => family(JSON.stringify(target));
};

const FEED_PAGE = 15;

/** What several projects finished, newest first, and how far back it is read. */
export function createWorkDoneFeedAtoms(
  pageAtom: (target: {
    readonly environmentId: EnvironmentId;
    readonly slug?: string | undefined;
    readonly chats?: true | undefined;
    readonly list?: WorkDoneList | undefined;
    readonly before: string | undefined;
  }) => Atom.Atom<FeedPage | null>,
) {
  const family = Atom.family((key: string) => {
    const sources = JSON.parse(key) as ReadonlyArray<WorkDoneFeedSource>;
    const byKey = new Map(sources.map((source) => [source.key, source]));
    const limitAtom = Atom.make(FEED_PAGE);
    let shown: ReadonlyArray<WorkDoneItem<string>> = [];
    const collect = (get: Atom.AtomContext, limit: number) =>
      collectWorkDone(
        sources.map(({ key: project, list }) => ({ key: project, project, list })),
        limit,
        (project, before) => {
          const source = byKey.get(project);
          return source === undefined
            ? undefined
            : (get(pageAtom({ ...source, before })) ?? undefined);
        },
      );
    const feedAtom = Atom.make((get) => {
      const feed = collect(get, get(limitAtom));
      shown = keepShown(feed, shown);
      // A machine that is away must not keep an empty list loading for its group chats.
      const isLoading = sources.some(
        ({ key: source, slug }) => slug !== undefined && feed.waitsFor.has(source),
      );
      return { ...feed, isLoading, items: shown };
    }).pipe(Atom.withLabel("work-done-feed"));
    /** All of the feed, so that what waits is not lost below a pile of news. What is old is not in it. */
    const wholeFeedAtom = Atom.make((get) => {
      const feed = get(feedAtom);
      return feed.hasMore ? collect(get, Number.POSITIVE_INFINITY) : feed;
    }).pipe(Atom.withLabel("work-done-whole-feed"));
    return { limitAtom, feedAtom, wholeFeedAtom };
  });
  return (sources: ReadonlyArray<WorkDoneFeedSource>) => family(JSON.stringify(sources));
}

export const moreWorkDone = (limit: number) => limit + FEED_PAGE;
