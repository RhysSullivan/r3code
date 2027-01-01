import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { AssetResource } from "@t3tools/contracts/assets";
import type { ProjectContextRecord } from "@t3tools/contracts/composerContext";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  mergeTopicProjectNestings,
  mergeTopicProjectOrders,
  parseTopicProjectImageIcon,
  parseTopicProjectShapeIcon,
  PRIMARY_WORKSPACE_FOLDER,
  type TopicProjectKbStats,
  type TopicProjectListItem,
  type TopicProjectNesting,
  type TopicProjectOrder,
  type TopicProjectShape,
} from "@t3tools/contracts/topicProject";
import { generateSpreadPinOrderKeys, pinOrderKeyBetween } from "@t3tools/shared/pinOrderKey";

import { scopedThreadKey, scopeThreadRef } from "./environment/scoped.ts";
import type { EnvironmentProject, EnvironmentThreadShell } from "./state/shell.ts";
import { planPinnedReorder } from "./state/threadSort.ts";

export type TopicProjectLists = ReadonlyMap<EnvironmentId, ReadonlyArray<TopicProjectListItem>>;

export interface TopicProjectHost {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly connected: boolean;
}

export interface TopicProjectCopy {
  readonly environmentId: EnvironmentId;
  readonly project: TopicProjectListItem;
}

/**
 * One logical Claude-style Project across linked machines.
 *
 * Each machine may hold a local replica of the project so threads running on that machine receive
 * project context locally. Clients merge copies by slug into a single project row and aggregate
 * assigned chats across every connected machine.
 */
export interface TopicProject {
  readonly slug: string;
  readonly name: string;
  /** The copy to open and edit: the connected canonical host when available. */
  readonly primary: TopicProjectCopy;
  /** Every copy across connected hosts, primary first. */
  readonly copies: ReadonlyArray<TopicProjectCopy>;
  /** All explicitly assigned thread IDs across every copy. */
  readonly assignedThreadIds: ReadonlyArray<ThreadId>;
}

/** An image that one of a project's machines serves. */
export interface TopicProjectImage {
  /** Its shape, to be drawn in the color of the text around it. */
  readonly isMask: boolean;
  readonly environmentId: EnvironmentId;
  readonly resource: Extract<AssetResource, { readonly _tag: "topic-project-icon" }>;
}

/** The name of a Lucide icon, a logo's shape, or an image. Null for a project without any. */
export type TopicProjectIcon = string | TopicProjectShape | TopicProjectImage | null;

/** What agents gave a project, from its primary copy if that has one. */
export function topicProjectIcon({ copies }: Pick<TopicProject, "copies">): TopicProjectIcon {
  const copy = copies.find(({ project }) => project.icon !== undefined);
  if (copy?.project.icon === undefined) return null;
  const { slug, icon } = copy.project;
  const image = parseTopicProjectImageIcon(icon);
  if (image === null) return parseTopicProjectShapeIcon(icon) ?? icon;
  return {
    isMask: image.type === "mask",
    environmentId: copy.environmentId,
    resource: { _tag: "topic-project-icon", slug, revision: image.revision },
  };
}

/** Connected machines first, then the one with the most projects among them. */
export function orderTopicProjectHosts(
  hosts: ReadonlyArray<TopicProjectHost>,
  lists: TopicProjectLists,
): ReadonlyArray<TopicProjectHost> {
  const count = (host: TopicProjectHost) => lists.get(host.environmentId)?.length ?? 0;
  return [...hosts].sort(
    (left, right) => Number(right.connected) - Number(left.connected) || count(right) - count(left),
  );
}

/** The span of creation times across a project's copies. Zero where no copy says. */
function topicProjectCreated({ copies }: Pick<TopicProject, "copies">) {
  const times = copies.map(({ project }) => Date.parse(project.createdAt ?? "") || 0);
  return { first: Math.min(...times), last: Math.max(...times) };
}

/** Null for a project the user has not placed, such as a new one that reuses a deleted one's slug. */
function topicProjectKey(project: Pick<TopicProject, "slug" | "copies">, order: TopicProjectOrder) {
  const place = order[project.slug];
  return place !== undefined && place.at >= topicProjectCreated(project).first ? place.key : null;
}

const byName = (left: TopicProject, right: TopicProject) =>
  left.name.localeCompare(right.name, undefined, { sensitivity: "base" }) ||
  left.slug.localeCompare(right.slug);

const compareStrings = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);

/**
 * By name until the user first moves a project, then in their order with new projects on top. Every
 * move places all listed projects, so one without a place is new only if it was made after those
 * with one. An older one was on a machine that was away, and joins at the end.
 */
export function sortTopicProjects(
  projects: ReadonlyArray<TopicProject>,
  order: TopicProjectOrder,
): ReadonlyArray<TopicProject> {
  if (Object.keys(order).length === 0) return [...projects].sort(byName);
  const rows = projects.map((project) => ({
    project,
    key: topicProjectKey(project, order),
    created: topicProjectCreated(project).first,
  }));
  const placed = rows.filter((row) => row.key !== null);
  const newestPlaced = Math.max(-1, ...placed.map(({ created }) => created));
  const unplaced = rows.filter((row) => row.key === null);
  return [
    ...unplaced
      .filter(({ created }) => created > newestPlaced)
      .sort((left, right) => right.created - left.created || byName(left.project, right.project)),
    ...placed.sort(
      (left, right) =>
        compareStrings(left.key ?? "", right.key ?? "") ||
        compareStrings(left.project.slug, right.project.slug),
    ),
    ...unplaced
      .filter(({ created }) => created <= newestPlaced)
      .sort((left, right) => byName(left.project, right.project)),
  ].map(({ project }) => project);
}

/** Collapses to a fresh spread of keys past this length, well inside what servers accept. */
const MAX_PLACE_KEY_LENGTH = 100;

/**
 * The places that put `projects`, listed as `order` sorts them, in the order of `orderedSlugs`.
 *
 * Projects without a place get one that keeps them where they are, dated to their creation: a move
 * another device makes at the same time is newer and stands.
 */
export function planTopicProjectPlaces(input: {
  readonly projects: ReadonlyArray<TopicProject>;
  readonly order: TopicProjectOrder;
  readonly orderedSlugs: ReadonlyArray<string>;
  /** The one that moved. */
  readonly slug: string;
  readonly now: number;
}): TopicProjectOrder {
  const { projects, order, orderedSlugs, slug } = input;
  const bySlug = new Map(projects.map((project) => [project.slug, project]));
  const listed = projects.map((project) => project.slug);
  const createdLast = (id: string) => topicProjectCreated(bySlug.get(id)!).last;
  const changes: Record<string, TopicProjectOrder[string]> = {};
  // Hidden projects keep their keys, so a moved one never ties with them.
  const keysById = new Map<string, string | null>(
    Object.entries(order).map(([id, { key }]) => [id, key]),
  );
  for (const project of projects) keysById.set(project.slug, topicProjectKey(project, order));

  const isPlaced = (id: string) => keysById.get(id) !== null;
  const first = listed.findIndex(isPlaced);
  const last = listed.findLastIndex(isPlaced);
  const seed = (id: string, key: string | null) => {
    // Without a key it stays unplaced, and the plan below spreads fresh ones.
    if (key === null) return;
    keysById.set(id, key);
    changes[id] = { key, at: createdLast(id) };
  };
  if (first < 0) {
    const keys = generateSpreadPinOrderKeys(listed.length);
    for (const [index, id] of listed.entries()) seed(id, keys[index]!);
  } else {
    const keyAt = (index: number) => keysById.get(listed[index]!) ?? null;
    for (let index = first - 1; index >= 0; index -= 1) {
      seed(listed[index]!, pinOrderKeyBetween(null, keyAt(index + 1)));
    }
    for (let index = last + 1; index < listed.length; index += 1) {
      seed(listed[index]!, pinOrderKeyBetween(keyAt(index - 1), null));
    }
  }

  const plan = (keys: ReadonlyMap<string, string | null>) =>
    planPinnedReorder({
      orderedIds: orderedSlugs,
      keysById: keys,
      movedId: slug,
      writableIds: new Set(orderedSlugs),
    });
  let moves = plan(keysById);
  if (moves.some(({ orderKey }) => orderKey.length > MAX_PLACE_KEY_LENGTH)) {
    moves = plan(new Map([...keysById].map(([id, key]) => [id, bySlug.has(id) ? null : key])));
  }
  for (const { id, orderKey } of moves) {
    changes[id] = {
      key: orderKey,
      // Clocks differ, and an older place would lose to the one it replaces.
      at: Math.max(input.now, createdLast(id), (order[id]?.at ?? -1) + 1),
    };
  }
  return changes;
}

/** What each machine is missing of `order`, also from moves made while it was away. */
export function topicProjectOrderWrites<Id extends string>(
  known: ReadonlyMap<Id, TopicProjectOrder>,
  order: TopicProjectOrder,
): ReadonlyArray<{ readonly environmentId: Id; readonly input: TopicProjectOrder }> {
  return [...known].flatMap(([environmentId, own]) => {
    const merged = mergeTopicProjectOrders([own, order]);
    const missing = Object.entries(merged).filter(
      ([slug, { key, at }]) => own[slug]?.key !== key || own[slug].at !== at,
    );
    return missing.length === 0 ? [] : [{ environmentId, input: Object.fromEntries(missing) }];
  });
}

/** The same for `nesting`. */
export function topicProjectNestingWrites<Id extends string>(
  known: ReadonlyMap<Id, TopicProjectNesting>,
  nesting: TopicProjectNesting,
): ReadonlyArray<{ readonly environmentId: Id; readonly input: TopicProjectNesting }> {
  return [...known].flatMap(([environmentId, own]) => {
    const merged = mergeTopicProjectNestings([own, nesting]);
    const links = Object.fromEntries(
      Object.entries(merged.links).flatMap(([slug, parents]) => {
        const missing = Object.entries(parents).filter(([parent, link]) => {
          const held = own.links[slug]?.[parent];
          return held?.at !== link.at || held.key !== link.key || held.hidden !== link.hidden;
        });
        return missing.length === 0 ? [] : [[slug, Object.fromEntries(missing)]];
      }),
    );
    const everything = Object.fromEntries(
      Object.entries(merged.everything).filter(
        ([slug, { on, at }]) => own.everything[slug]?.on !== on || own.everything[slug].at !== at,
      ),
    );
    return Object.keys(links).length + Object.keys(everything).length === 0
      ? []
      : [{ environmentId, input: { links, everything } }];
  });
}

/** `order` without the places in `undone`, except where a newer one replaced them. */
export const withoutTopicProjectPlaces = (
  order: TopicProjectOrder,
  undone: TopicProjectOrder,
): TopicProjectOrder =>
  Object.fromEntries(Object.entries(order).filter(([slug, place]) => undone[slug] !== place));

/**
 * Collapses per-host project lists into one unified project per slug.
 *
 * Pure explicit membership only: server-side suggestions are ignored so threads belong to a
 * project only when started in it or explicitly assigned to it.
 */
export function mergeTopicProjects(
  lists: TopicProjectLists,
  orderedHosts: ReadonlyArray<TopicProjectHost>,
  order: TopicProjectOrder = {},
): ReadonlyArray<TopicProject> {
  const copiesBySlug = new Map<string, TopicProjectCopy[]>();
  for (const { environmentId } of orderedHosts) {
    for (const project of lists.get(environmentId) ?? []) {
      const copies = copiesBySlug.get(project.slug) ?? [];
      copies.push({ environmentId, project });
      copiesBySlug.set(project.slug, copies);
    }
  }
  return sortTopicProjects(
    [...copiesBySlug.values()].map((copies) => {
      const primary = copies[0]!;
      return {
        slug: primary.project.slug,
        name: primary.project.name,
        primary,
        copies,
        assignedThreadIds: [...new Set(copies.flatMap(({ project }) => project.threadIds))],
      };
    }),
    order,
  );
}

export type TopicProjectListedThread = Pick<
  EnvironmentThreadShell,
  | "id"
  | "environmentId"
  | "archivedAt"
  | "settledOverride"
  | "latestUserMessageAt"
  | "updatedAt"
  | "title"
>;

const isSettledTopicProjectThread = (thread: Pick<TopicProjectListedThread, "settledOverride">) =>
  thread.settledOverride === "settled";

export function indexTopicProjectThreadsById<
  Thread extends Pick<TopicProjectListedThread, "id" | "archivedAt">,
>(threads: ReadonlyArray<Thread>): ReadonlyMap<ThreadId, ReadonlyArray<Thread>> {
  const byId = new Map<ThreadId, Thread[]>();
  for (const thread of threads) {
    if (thread.archivedAt !== null) continue;
    const sameId = byId.get(thread.id);
    if (sameId) sameId.push(thread);
    else byId.set(thread.id, [thread]);
  }
  return byId;
}

const lastActiveAt = (thread: TopicProjectListedThread) =>
  Date.parse(thread.latestUserMessageAt ?? thread.updatedAt) || 0;

/**
 * Resolves a merged project's explicitly assigned threads across connected machines.
 * Active (unsettled) chats come first, newest first within each group.
 */
export function topicProjectThreads<Thread extends TopicProjectListedThread>(
  project: Pick<TopicProject, "copies" | "assignedThreadIds">,
  threadsById: ReadonlyMap<ThreadId, ReadonlyArray<Thread>>,
): ReadonlyArray<Thread> {
  const environmentIds = new Set(project.copies.map(({ environmentId }) => environmentId));
  return project.assignedThreadIds
    .flatMap((threadId) => {
      const sameId = threadsById.get(threadId) ?? [];
      // A thread handed off between machines can keep its id on both; prefer the host holding it.
      const copyHostMatch = sameId.find((row) =>
        project.copies.some(
          (copy) =>
            copy.environmentId === row.environmentId && copy.project.threadIds.includes(threadId),
        ),
      );
      const thread =
        copyHostMatch ?? sameId.find((row) => environmentIds.has(row.environmentId)) ?? sameId[0];
      return thread ? [thread] : [];
    })
    .sort(
      (left, right) =>
        Number(isSettledTopicProjectThread(left)) - Number(isSettledTopicProjectThread(right)) ||
        lastActiveAt(right) - lastActiveAt(left) ||
        right.updatedAt.localeCompare(left.updatedAt),
    );
}

/**
 * The main chat that opens for a merged project, from `indexTopicProjectThreadsById`. Each machine
 * can name its own, so the primary copy's wins while it is there. Undefined when none is live.
 */
export function resolveProjectCoordinatorThread<
  Thread extends Pick<TopicProjectListedThread, "id" | "environmentId">,
>(
  project: Pick<TopicProject, "copies">,
  threadsById: ReadonlyMap<ThreadId, ReadonlyArray<Thread>>,
): Thread | undefined {
  for (const { environmentId, project: copy } of project.copies) {
    if (copy.coordinatorThreadId === null) continue;
    const sameId = threadsById.get(copy.coordinatorThreadId) ?? [];
    const thread =
      sameId.find((row) => row.environmentId === environmentId) ??
      // Project files synced from another machine can name a chat that lives there.
      sameId.find((row) =>
        project.copies.some((other) => other.environmentId === row.environmentId),
      );
    if (thread !== undefined) return thread;
  }
  return undefined;
}

/** The same, or the chat the project names while its machine is away and the chat is not loaded. */
export function topicProjectMainChatRef(
  project: Pick<TopicProject, "copies">,
  threadsById: ReadonlyMap<
    ThreadId,
    ReadonlyArray<Pick<EnvironmentThreadShell, "id" | "environmentId">>
  >,
): ScopedThreadRef | null {
  const thread = resolveProjectCoordinatorThread(project, threadsById);
  if (thread !== undefined) return scopeThreadRef(thread.environmentId, thread.id);
  for (const { environmentId, project: copy } of project.copies) {
    if (copy.coordinatorThreadId !== null) {
      return scopeThreadRef(environmentId, copy.coordinatorThreadId);
    }
  }
  return null;
}

/**
 * `scopedThreadKey`s of every project's main chats, which lists of ordinary threads leave out.
 * Covers each machine that holds the project, as `resolveProjectCoordinatorThread` does.
 */
export const projectCoordinatorThreadKeys = (
  projects: ReadonlyArray<Pick<TopicProject, "copies">>,
): ReadonlySet<string> =>
  new Set(
    projects.flatMap(({ copies }) =>
      copies.flatMap(({ project: { coordinatorThreadId } }) =>
        coordinatorThreadId === null
          ? []
          : copies.map(({ environmentId }) =>
              scopedThreadKey(scopeThreadRef(environmentId, coordinatorThreadId)),
            ),
      ),
    ),
  );

export interface TopicProjectMembership {
  readonly project: TopicProject;
  /** The copy that holds the thread: the one on the thread's own machine when there is one. */
  readonly copy: TopicProjectCopy;
}

/** The project a thread belongs to, as its main chat or an assigned one. */
export function findProjectForThread(
  projects: ReadonlyArray<TopicProject>,
  environmentId: EnvironmentId,
  threadId: ThreadId,
): TopicProjectMembership | undefined {
  let elsewhere: TopicProjectMembership | undefined;
  for (const project of projects) {
    for (const copy of project.copies) {
      const { coordinatorThreadId, threadIds } = copy.project;
      if (coordinatorThreadId !== threadId && !threadIds.includes(threadId)) continue;
      if (copy.environmentId === environmentId) return { project, copy };
      elsewhere ??= { project, copy };
    }
  }
  return elsewhere;
}

/**
 * What a mentioned project is now: the mentioned machine's copy, else another's. `readable` says
 * whether that machine's list was read: without any copy or list the mention's snapshot stands. A
 * project keeps its slug, so one missing everywhere was deleted.
 */
export function resolveProjectMention(
  record: Pick<ProjectContextRecord, "environmentId" | "slug" | "name" | "mainThreadId">,
  projects: ReadonlyArray<TopicProject>,
  readable: boolean,
): {
  readonly name: string;
  readonly deleted: boolean;
  /** The machine to open it on. */
  readonly environmentId: EnvironmentId;
  /** Its main chat, which opens in place of the project's page while it is there. */
  readonly mainThreadId: ThreadId | null;
} {
  const project = projects.find(({ slug }) => slug === record.slug);
  if (project) {
    const copy =
      project.copies.find(({ environmentId }) => environmentId === record.environmentId) ??
      project.primary;
    return {
      name: project.name,
      deleted: false,
      environmentId: copy.environmentId,
      mainThreadId: copy.project.coordinatorThreadId,
    };
  }
  return {
    name: record.name,
    deleted: readable,
    environmentId: record.environmentId,
    mainThreadId: readable ? null : record.mainThreadId,
  };
}

/** Text for a preview under its own title, without the `# Heading` that repeats it. */
export const stripLeadingMarkdownHeading = (text: string): string =>
  text.replace(/^(?:[^\S\n]*\n)*#[^\S\n]+[^\n]*(?:\n(?:[^\S\n]*\n)*|$)/u, "");

export interface TopicProjectThreadChange {
  readonly environmentId: EnvironmentId;
  readonly slug: string;
  readonly action: "assign" | "unassign";
}

/**
 * Plans the minimal per-host calls so `thread` ends up assigned to `slug` alone, or unassigned
 * from every project when `slug` is null. Assigning on a host automatically removes the thread
 * from other projects on that same host.
 */
export function planTopicProjectMove(
  projects: ReadonlyArray<TopicProject>,
  thread: { readonly environmentId: EnvironmentId; readonly id: ThreadId },
  slug: string | null,
): ReadonlyArray<TopicProjectThreadChange> {
  const target = slug === null ? undefined : projects.find((project) => project.slug === slug);
  if (slug !== null && target === undefined) return [];
  const destination =
    target &&
    (target.copies.find((copy) => copy.environmentId === thread.environmentId) ?? target.primary);
  const removals = projects.flatMap((project) =>
    project.copies.flatMap((copy): TopicProjectThreadChange[] => {
      const listed = copy.project.threadIds.includes(thread.id);
      return listed &&
        (slug === null ||
          (project.slug !== slug && copy.environmentId !== destination?.environmentId))
        ? [{ environmentId: copy.environmentId, slug: project.slug, action: "unassign" }]
        : [];
    }),
  );
  return destination
    ? [
        {
          environmentId: destination.environmentId,
          slug: destination.project.slug,
          action: "assign",
        },
        ...removals,
      ]
    : removals;
}

const folderName = (path: string) => path.split(/[\\/]/u).findLast(Boolean)?.toLowerCase() ?? "";

const latestThread = (threads: ReadonlyArray<EnvironmentThreadShell>) =>
  threads.reduce<EnvironmentThreadShell | null>(
    (latest, thread) => (latest === null || thread.updatedAt > latest.updatedAt ? thread : latest),
    null,
  );

/** Picks the hidden workspace for a new project chat: linked repo, tracked folder, recent chat, else first. */
export function resolveTopicProjectWorkspace(input: {
  readonly repos: ReadonlyArray<string>;
  readonly workspaces: ReadonlyArray<EnvironmentProject>;
  readonly projectThreads: ReadonlyArray<EnvironmentThreadShell>;
  readonly environmentThreads: ReadonlyArray<EnvironmentThreadShell>;
}): EnvironmentProject | null {
  for (const repo of input.repos) {
    const wanted = repo.toLowerCase();
    const direct = input.workspaces.find(
      (workspace) => folderName(workspace.workspaceRoot) === wanted,
    );
    if (direct) return direct;
  }
  for (const repo of input.repos) {
    const wanted = repo.toLowerCase();
    const tracked = input.workspaces.find(
      (workspace) =>
        workspace.trackedFolders?.some(
          (folder) => folder.name.toLowerCase() === wanted || folderName(folder.path) === wanted,
        ) ?? false,
    );
    if (tracked) return tracked;
  }
  for (const threads of [input.projectThreads, input.environmentThreads]) {
    const recent = latestThread(threads);
    const workspace = input.workspaces.find((candidate) => candidate.id === recent?.projectId);
    if (workspace) return workspace;
  }
  return input.workspaces[0] ?? null;
}

/** The workspace a project's coordinator starts in when the project is made with one tap. */
export const resolveNewTopicProjectWorkspace = (
  workspaces: ReadonlyArray<EnvironmentProject>,
  environmentThreads: ReadonlyArray<EnvironmentThreadShell>,
) =>
  resolveTopicProjectWorkspace({
    repos: [PRIMARY_WORKSPACE_FOLDER],
    workspaces,
    projectThreads: [],
    environmentThreads,
  });

export interface TopicProjectChatMark {
  readonly title: string;
  readonly finishedAt: string | null;
}

/**
 * The projects whose main chat finished a turn or got a new title since `marks`, which is when its
 * agent may have changed the project. The server retitles a main chat with its project, so a new
 * name shows before the turn is over. Nothing pushes project changes, so clients read those again.
 */
export function changedTopicProjects(
  marks: ReadonlyMap<string, TopicProjectChatMark>,
  projects: ReadonlyArray<Pick<TopicProject, "slug" | "copies">>,
  threads: ReadonlyArray<EnvironmentThreadShell>,
) {
  const threadsById = indexTopicProjectThreadsById(threads);
  const next = new Map<string, TopicProjectChatMark>();
  const changed: Array<{ readonly environmentId: EnvironmentId; readonly slug: string }> = [];
  for (const project of projects) {
    const chat = resolveProjectCoordinatorThread(project, threadsById);
    if (chat === undefined) continue;
    const key = scopedThreadKey(scopeThreadRef(chat.environmentId, chat.id));
    const before = marks.get(key);
    const mark = {
      title: chat.title,
      // A turn under way hides when the last one ended.
      finishedAt: chat.latestRun?.completedAt ?? before?.finishedAt ?? null,
    };
    next.set(key, mark);
    if (
      before !== undefined &&
      (before.title !== mark.title || before.finishedAt !== mark.finishedAt)
    ) {
      changed.push({ environmentId: chat.environmentId, slug: project.slug });
    }
  }
  return { marks: next, changed };
}

/** Room left before chats switch to searching, and once they search, before the project is full. */
export function topicProjectCapacity(stats: TopicProjectKbStats) {
  const limitTokens = stats.useSearch ? stats.maxTokens : stats.searchThreshold;
  const used = limitTokens === 0 ? 1 : Math.min(1, stats.knowledgeTokens / limitTokens);
  return {
    limitTokens,
    percent: stats.knowledgeTokens === 0 ? 0 : Math.max(1, Math.round(used * 100)),
  };
}

export interface NewTopicProjectSubmission {
  readonly requestId: string;
  readonly name: string;
  /** The user's first message to the captain, or empty for its greeting. */
  readonly context: string;
}

/**
 * What the new-project form sends. Trying the same text again repeats `previous`, whose answer may
 * only have been lost, so the server does not make a second project. Null without a name.
 */
export function newTopicProjectSubmission(
  form: { readonly name: string; readonly context: string },
  previous: NewTopicProjectSubmission | null,
  newId: () => string,
): NewTopicProjectSubmission | null {
  const name = form.name.trim();
  const context = form.context.trim() === "" ? "" : form.context;
  if (name === "") return null;
  return previous?.name === name && previous.context === context
    ? previous
    : { requestId: newId(), name, context };
}
