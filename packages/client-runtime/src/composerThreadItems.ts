import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ProjectContextRecord } from "@t3tools/contracts/composerContext";
import type { EnvironmentMachineKind, ScopedThreadRef } from "@t3tools/contracts/environment";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";
import {
  foldSearchQuery,
  rankSearchItems,
  scoreSearchTerms,
  scoreThreadSearch,
} from "@t3tools/shared/paletteSearch";
import { fileBasename } from "@t3tools/shared/path";

import { scopedThreadKey, scopeThreadRef } from "./environment/scoped.ts";
import type { EnvironmentProject, EnvironmentThreadShell } from "./state/models.ts";
import { formatRelativeTimeLabel } from "./relativeTime.ts";
import {
  filterWithoutMovedCopies,
  type ThreadOpenLedger,
  type ThreadSearchShell,
} from "./state/threadSearch.ts";
import {
  findProjectForThread,
  indexTopicProjectThreadsById,
  projectCoordinatorThreadKeys,
  resolveProjectCoordinatorThread,
  type TopicProject,
  topicProjectIcon,
  type TopicProjectIcon,
} from "./topicProjects.ts";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";

const COMPOSER_THREAD_RESULT_LIMIT = 5;
const COMPOSER_PROJECT_RESULT_LIMIT = 5;
const PROJECT_LEAD = 1_000;

export type ComposerProjectCandidate = Pick<
  EnvironmentProject,
  "id" | "environmentId" | "title" | "workspaceRoot" | "archivedAt" | "isScratch"
>;

/** Repository folders. Claude Projects come from `matchComposerThreadItems`. */
export function matchComposerProjectItems(
  input: {
    projects: ReadonlyArray<ComposerProjectCandidate>;
    environmentId: EnvironmentId;
    query: string;
  },
  resolve: M = mSource,
) {
  const query = foldSearchQuery(input.query);
  if (query.length === 0) return [];
  const exact: ComposerProjectCandidate[] = [];
  const partial: ComposerProjectCandidate[] = [];
  for (const project of input.projects) {
    if (project.environmentId !== input.environmentId || project.archivedAt || project.isScratch)
      continue;
    const title = foldSearchQuery(project.title);
    // Match the project's own folder; its parent folders are shared with every other project.
    const folder = foldSearchQuery(fileBasename(project.workspaceRoot));
    if (title === query || folder === query) exact.push(project);
    else if (title.includes(query) || folder.includes(query)) partial.push(project);
  }
  return exact
    .concat(partial)
    .slice(0, 5)
    .map((project) => ({
      id: `project:${project.environmentId}:${project.id}`,
      type: "path" as const,
      path: project.workspaceRoot,
      label: project.title,
      description: resolve(msg`Folder · ${{ path: project.workspaceRoot }}`),
    }));
}

export type ComposerThreadCandidate = ThreadSearchShell &
  Pick<EnvironmentThreadShell, "archivedAt" | "lineage"> &
  Partial<Pick<EnvironmentThreadShell, "delegatedFrom" | "handoff" | "movedFrom">>;

export interface ComposerThreadItem {
  readonly id: string;
  readonly type: "thread";
  readonly thread: ScopedThreadRef;
  readonly label: string;
  readonly description: string;
  /** Found only by allowing for a typo in the query. */
  readonly matchedByTypo: boolean;
}

/** A Claude Project, not a repository folder (`matchComposerProjectItems`). */
export interface ComposerTopicProjectItem {
  readonly id: string;
  readonly type: "project";
  /** What `projectContextRecord` takes. */
  readonly project: Pick<ProjectContextRecord, "environmentId" | "slug" | "name" | "mainThreadId">;
  readonly icon: TopicProjectIcon;
  readonly label: string;
  readonly description: string;
  readonly matchedByTypo: boolean;
}

/** The project as an agent on the composer's machine can reach it, or null when it cannot. */
function reachableTopicProject(
  project: TopicProject,
  canReach: (environmentId: EnvironmentId) => boolean,
  shells: ReadonlyArray<ComposerThreadCandidate>,
): ComposerTopicProjectItem["project"] | null {
  const copies = project.copies.filter((copy) => canReach(copy.environmentId));
  const first = copies[0];
  if (first === undefined) return null;
  const chatIds = new Set(copies.map((copy) => copy.project.coordinatorThreadId));
  const chats = shells.filter((shell) => chatIds.has(shell.id));
  const chat = resolveProjectCoordinatorThread({ copies }, indexTopicProjectThreadsById(chats));
  const holder =
    copies.find((copy) => copy.environmentId === chat?.environmentId) ??
    // A main chat this client has not loaded is still the project's, unless it is known archived.
    copies.find(
      ({ environmentId, project: { coordinatorThreadId } }) =>
        coordinatorThreadId !== null &&
        !chats.some(
          (shell) => shell.id === coordinatorThreadId && shell.environmentId === environmentId,
        ),
    );
  return {
    environmentId: (holder ?? first).environmentId,
    slug: project.slug,
    name: project.name,
    mainThreadId: chat?.id ?? holder?.project.coordinatorThreadId ?? null,
  };
}

/** Tells one machine's threads with the same title apart by their project, else by when they were last used. */
function threadDetails(
  shells: ReadonlyArray<ComposerThreadCandidate>,
  input: {
    readonly projects: ReadonlyArray<TopicProject>;
    readonly workspaces: ReadonlyArray<Pick<EnvironmentProject, "id" | "environmentId" | "title">>;
    readonly now: number;
  },
  resolve: M,
): ReadonlyMap<ComposerThreadCandidate, string> {
  const byTitle = new Map<string, ComposerThreadCandidate[]>();
  for (const shell of shells) {
    // Threads on two machines already say which one they are on.
    const key = JSON.stringify([shell.environmentId, foldSearchQuery(shell.title)]);
    byTitle.set(key, [...(byTitle.get(key) ?? []), shell]);
  }
  const details = new Map<ComposerThreadCandidate, string>();
  const lastUsedAt = (shell: ComposerThreadCandidate) =>
    shell.latestUserMessageAt ?? shell.updatedAt;
  const choices: ReadonlyArray<(shell: ComposerThreadCandidate) => string> = [
    (shell) =>
      findProjectForThread(input.projects, shell.environmentId, shell.id)?.project.name ?? "",
    (shell) =>
      input.workspaces.find(
        (workspace) =>
          workspace.environmentId === shell.environmentId && workspace.id === shell.projectId,
      )?.title ?? "",
    (shell) => formatRelativeTimeLabel(lastUsedAt(shell), resolve, input.now),
    (shell) =>
      new Intl.DateTimeFormat(undefined, {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      }).format(Date.parse(lastUsedAt(shell))),
  ];
  for (const sameTitle of byTitle.values()) {
    if (sameTitle.length < 2) continue;
    const detail =
      choices.find((choice) => new Set(sameTitle.map(choice)).size === sameTitle.length) ??
      choices.at(-1)!;
    for (const shell of sameTitle) details.set(shell, detail(shell));
  }
  return details;
}

/**
 * Claude Projects and threads to mention, ranked like the command palette, a project before threads
 * that match as well. The agent reaches only its own server and the machines it links to. Subagents,
 * other threads' side chats and a listed project's main chat are left out.
 */
export function matchComposerProjectAndThreadItems(
  input: {
    shells: ReadonlyArray<ComposerThreadCandidate>;
    environmentId: EnvironmentId;
    /** The machines the composer's environment links to, by name. */
    linkedEnvironments: ReadonlyMap<EnvironmentId, string>;
    excludeThreadId: ThreadId | null;
    query: string;
    /** Recency is measured against this time. */
    now: number;
    /** This client's own opens, which rank like the palette's. */
    threadOpens: ThreadOpenLedger;
    /** The projects to offer; none where a message cannot carry one. */
    projects: ReadonlyArray<TopicProject>;
    /** Repository folders, whose names tell apart threads with one title. */
    workspaces?: ReadonlyArray<Pick<EnvironmentProject, "id" | "environmentId" | "title">>;
  },
  resolve: M = mSource,
): Array<ComposerThreadItem | ComposerTopicProjectItem> {
  const query = foldSearchQuery(input.query);
  if (query.length === 0) return [];
  const canReach = (environmentId: EnvironmentId) =>
    environmentId === input.environmentId || input.linkedEnvironments.has(environmentId);
  const machineOf = (environmentId: EnvironmentId) =>
    environmentId === input.environmentId ? undefined : input.linkedEnvironments.get(environmentId);
  // Closing an unused side chat deletes it, so only one with a message is offered.
  const isOwnSideChat = (shell: ComposerThreadCandidate) =>
    shell.lineage.sideChat === true &&
    shell.environmentId === input.environmentId &&
    shell.lineage.parentThreadId === input.excludeThreadId &&
    shell.latestUserMessageAt !== null;
  const threads = filterWithoutMovedCopies(
    input.shells,
    (shell) =>
      canReach(shell.environmentId) &&
      !(shell.environmentId === input.environmentId && shell.id === input.excludeThreadId) &&
      shell.archivedAt === null &&
      shell.delegatedFrom == null &&
      (isListedThreadLineage(shell.lineage) || isOwnSideChat(shell)),
  );
  const projects = input.projects.filter((project) =>
    project.copies.some((copy) => canReach(copy.environmentId)),
  );
  type Candidate =
    | { readonly kind: "project"; readonly project: TopicProject }
    | { readonly kind: "thread"; readonly shell: ComposerThreadCandidate };
  const score = (candidate: Candidate, options: { readonly typos: boolean }) => {
    if (candidate.kind === "thread") {
      return scoreThreadSearch(query, input.threadOpens.subject(candidate.shell, null), input.now, {
        ...options,
        picks: false,
      });
    }
    const match = scoreSearchTerms(query, [candidate.project.name], options);
    // Above any use a thread's score counts, so only a better class of match passes the project.
    return match && { ...match, wholeWords: true, score: match.score + PROJECT_LEAD };
  };
  const ranked = rankSearchItems<Candidate, NonNullable<ReturnType<typeof score>>>(
    [
      ...projects.map((project) => ({ kind: "project" as const, project })),
      ...threads.map((shell) => ({ kind: "thread" as const, shell })),
    ],
    score,
  ).map(({ item }) => item);
  const listedProjects = ranked
    .flatMap((item) => (item.kind === "project" ? [item.project] : []))
    .slice(0, COMPOSER_PROJECT_RESULT_LIMIT);
  const mainChats = projectCoordinatorThreadKeys(listedProjects);
  const listedThreads = ranked
    .flatMap((item) => (item.kind === "thread" ? [item.shell] : []))
    .filter(
      (shell) => !mainChats.has(scopedThreadKey(scopeThreadRef(shell.environmentId, shell.id))),
    )
    .slice(0, COMPOSER_THREAD_RESULT_LIMIT);
  const details = threadDetails(
    listedThreads,
    { projects, workspaces: input.workspaces ?? [], now: input.now },
    resolve,
  );
  return ranked.flatMap((item): Array<ComposerThreadItem | ComposerTopicProjectItem> => {
    const matchedByTypo = () => score(item, { typos: false }) === null;
    if (item.kind === "project") {
      const project = listedProjects.includes(item.project)
        ? reachableTopicProject(item.project, canReach, input.shells)
        : null;
      if (project === null) return [];
      const machine = machineOf(project.environmentId);
      return [
        {
          id: `topic-project:${project.environmentId}:${project.slug}`,
          type: "project",
          project,
          icon: topicProjectIcon(item.project),
          label: project.name,
          description:
            machine === undefined
              ? resolve(msg({ context: "noun, search result type" })`Project`)
              : resolve(msg`Project on ${{ machine }}`),
          matchedByTypo: matchedByTypo(),
        },
      ];
    }
    const { shell } = item;
    if (!listedThreads.includes(shell)) return [];
    const machine = machineOf(shell.environmentId);
    const description = isOwnSideChat(shell)
      ? resolve(msg("Side chat"))
      : machine === undefined
        ? resolve(msg({ context: "noun, search result type" })`Thread`)
        : resolve(msg`Thread on ${{ machine }}`);
    const detail = details.get(shell);
    return [
      {
        id: `thread:${shell.environmentId}:${shell.id}`,
        type: "thread",
        thread: { environmentId: shell.environmentId, threadId: shell.id },
        label: shell.title,
        description: detail ? `${description} · ${detail}` : description,
        matchedByTypo: matchedByTypo(),
      },
    ];
  });
}

/** `matchComposerProjectAndThreadItems` for a client without Claude Projects. */
export const matchComposerThreadItems = (
  input: Omit<Parameters<typeof matchComposerProjectAndThreadItems>[0], "projects">,
  resolve?: M,
): ComposerThreadItem[] =>
  matchComposerProjectAndThreadItems({ ...input, projects: [] }, resolve).filter(
    (item) => item.type === "thread",
  );

export interface ComposerEnvironmentCandidate {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly machine: EnvironmentMachineKind;
}

export interface ComposerEnvironmentItem {
  readonly id: string;
  readonly type: "environment";
  readonly environmentId: EnvironmentId;
  readonly machine: EnvironmentMachineKind;
  readonly label: string;
  readonly description: string;
}

/**
 * The machines the `@` picker offers, so the agent can link or work there: the client's paired
 * machines and those the composer's environment links to. The composer's own environment is
 * left out. Like threads, they need a query: bare `@` stays a file picker.
 */
export function matchComposerEnvironmentItems(
  input: {
    environments: ReadonlyArray<ComposerEnvironmentCandidate>;
    /** The machines the composer's environment links to, by name. */
    linkedEnvironments: ReadonlyMap<EnvironmentId, string>;
    environmentId: EnvironmentId;
    query: string;
  },
  resolve: M = mSource,
): ComposerEnvironmentItem[] {
  const query = foldSearchQuery(input.query);
  if (query.length === 0) return [];
  const paired = new Set(input.environments.map((environment) => environment.environmentId));
  const linkedOnly = Array.from(input.linkedEnvironments, ([environmentId, label]) => ({
    environmentId,
    label,
    machine: "server" as const,
  })).filter((environment) => !paired.has(environment.environmentId));
  return [...input.environments, ...linkedOnly]
    .filter(
      (environment) =>
        environment.environmentId !== input.environmentId &&
        foldSearchQuery(environment.label).includes(query),
    )
    .map((environment) => ({
      id: `environment:${environment.environmentId}`,
      type: "environment",
      environmentId: environment.environmentId,
      machine: environment.machine,
      label: environment.label,
      description: resolve(msg({ context: "noun, search result type" })`Machine`),
    }));
}
