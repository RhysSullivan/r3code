import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  captainMenuState,
  type CaptainReach,
  captainsFor,
} from "@t3tools/client-runtime/state/captain";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import {
  resolveProjectCoordinatorThread,
  resolveTopicProjectWorkspace,
  type TopicProject,
  topicProjectThreads,
} from "@t3tools/client-runtime/topic-projects";
import { scheduledTaskDefaultModel } from "@t3tools/client-runtime/scheduled-task-model";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ContextMenuItem } from "@t3tools/contracts/ipc";
import type { ManagedPolicySummary } from "@t3tools/contracts/managedPolicy";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { UnifiedSettings } from "@t3tools/contracts/settings";
import type { TopicProjectKbStats, TopicProjectListItem } from "@t3tools/contracts/topicProject";
import { isModelHidden, projectCoordinatorDefaultModel } from "@t3tools/shared/listedModels";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";
import { msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";
import { findThreadTopicProjects } from "../../lib/topicProjects";
import { providerInstanceEntriesFor } from "../../providerInstances";

export { resolveTopicProjectWorkspace };

/**
 * The model a project's main chat starts on: the one for projects, else the workspace's, else the
 * last one used, else any. The configured fallback replaces a default whose usage limit is reached.
 */
export function resolveTopicProjectModel(input: {
  readonly settings: UnifiedSettings;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly managedPolicy: ManagedPolicySummary | undefined;
  readonly workspace: EnvironmentProject | null;
  readonly stickyModel: ModelSelection | null;
  readonly now: number;
}): ModelSelection | null {
  const { settings, providers, managedPolicy, workspace, stickyModel, now } = input;
  const source = { settings, providers, managedPolicy };
  const projectId = workspace?.id ?? null;
  const { defaultModelSelection, fallbackModelSelection } = resolveProjectSettings(
    settings,
    projectId,
    workspace ?? undefined,
  ).settings;
  const entries = providerInstanceEntriesFor(providers, settings, projectId);
  // A provider that is not checked yet stays usable; a hidden, signed-out or unavailable one cannot answer.
  const usable = (selection: ModelSelection | null) => {
    const entry = entries.find((candidate) => candidate.instanceId === selection?.instanceId);
    return selection !== null &&
      entry?.enabled &&
      entry.snapshot.availability !== "unavailable" &&
      entry.snapshot.auth.status !== "unauthenticated" &&
      !isModelHidden(settings, entry.snapshot, selection.model)
      ? selection
      : null;
  };
  const configured =
    projectCoordinatorDefaultModel(source, projectId, defaultModelSelection?.instanceId ?? null) ??
    usable(defaultModelSelection);
  const lastUsed = configured === null ? usable(stickyModel) : null;
  return resolveNewThreadModelSelection({
    defaultSelection:
      configured ?? (lastUsed === null ? scheduledTaskDefaultModel(source, workspace) : null),
    explicitSelection: lastUsed,
    fallbackSelection: fallbackModelSelection,
    providers,
    settings,
    projectId,
    now,
  }).selection;
}

export type CapacityTone = "ok" | "warning" | "full";

/** How full a project's files leave it. */
export function resolveTopicProjectCapacity(stats: TopicProjectKbStats) {
  const percent =
    stats.maxTokens === 0 ? 0 : Math.min(100, (stats.knowledgeTokens / stats.maxTokens) * 100);
  const tone: CapacityTone = percent >= 90 ? "full" : percent >= 70 ? "warning" : "ok";
  return {
    percent,
    tone,
    /** Rounded for reading. Null when there is some knowledge but less than one percent. */
    label: percent > 0 && percent < 1 ? null : Math.round(percent),
  };
}

/** The words of a Markdown file for a short preview. A heading with nothing under it is left out. */
export function markdownPreview(markdown: string): string {
  const lines = markdown.split(/\r?\n/u).filter((line) => line.trim() !== "");
  const isHeading = (line: string | undefined) => line !== undefined && /^\s*#{1,6}\s/u.test(line);
  return lines
    .filter(
      (line, index) =>
        !isHeading(line) || !(index + 1 === lines.length || isHeading(lines[index + 1])),
    )
    .map((line) =>
      line
        .replace(/^\s*(?:#{1,6}|>)\s+/u, "")
        .replace(/^(\s*)[-*+]\s+/u, "$1• ")
        .replace(/\*\*|__|`/gu, ""),
    )
    .join("\n");
}

/** A pasted note's title as the plain file name the server accepts. */
export function noteFileName(title: string): string {
  const name = title
    .trim()
    .replace(/[\\/:*?"<>|\p{Cc}]+/gu, "-")
    .replace(/^\.+/u, "")
    .trim();
  if (name === "") return "";
  return /\.[A-Za-z0-9]{1,8}$/u.test(name) ? name : `${name}.md`;
}

/** Whether text read from an uploaded file is really binary data. */
export const looksBinary = (text: string) => text.slice(0, 8_000).includes("\0");

type ThreadsById = ReadonlyMap<ThreadId, ReadonlyArray<EnvironmentThreadShell>>;

const keyOf = (thread: Pick<EnvironmentThreadShell, "environmentId" | "id">) =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

/**
 * A project's chats without its main one. Another machine's main chat is among them, because the
 * sidebar shows neither. `leftOut` holds the keys of threads the user can already reach.
 */
export function otherTopicProjectChats(
  project: Pick<TopicProject, "copies" | "assignedThreadIds">,
  threadsById: ThreadsById,
  leftOut: ReadonlySet<string> = new Set(),
): ReadonlyArray<EnvironmentThreadShell> {
  const main = resolveProjectCoordinatorThread(project, threadsById);
  const mainIds = project.copies.flatMap(({ project: { coordinatorThreadId } }) =>
    coordinatorThreadId === null ? [] : [coordinatorThreadId],
  );
  return topicProjectThreads(
    {
      copies: project.copies,
      assignedThreadIds: [...new Set([...project.assignedThreadIds, ...mainIds])],
    },
    threadsById,
  ).filter((thread) => thread !== main && !leftOut.has(keyOf(thread)));
}

/** The captain a thread reports to once it joins a project. Null when it stays on its own. */
export function captainForProjectMove(
  project: Pick<TopicProject, "copies">,
  thread: EnvironmentThreadShell,
  threadsById: ThreadsById,
  reach?: CaptainReach,
): EnvironmentThreadShell | null {
  const main = resolveProjectCoordinatorThread(project, threadsById);
  if (!main?.captain || keyOf(main) === keyOf(thread)) return null;
  return captainsFor([thread], [main], reach).length > 0 ? main : null;
}

/**
 * How a chat can take the captain role for its project: as its main chat, or as its only chat,
 * which becomes the main one first. Null for every other chat.
 */
export function projectCaptainOffer(
  project: Pick<TopicProject, "copies" | "assignedThreadIds">,
  thread: EnvironmentThreadShell,
  threadsById: ThreadsById,
): "main" | "only" | null {
  if (captainMenuState(thread, false, true) !== false) return null;
  const main = resolveProjectCoordinatorThread(project, threadsById);
  if (main !== undefined) return keyOf(main) === keyOf(thread) ? "main" : null;
  const [only, ...rest] = topicProjectThreads(project, threadsById);
  return only !== undefined &&
    rest.length === 0 &&
    keyOf(only) === keyOf(thread) &&
    project.copies.some(({ environmentId }) => environmentId === thread.environmentId)
    ? "only"
    : null;
}

export type TopicProjectMenuId =
  | "topic-project"
  | "topic-project-new"
  | "topic-project-remove"
  | `topic-project:${string}`;

export const isTopicProjectMenuId = (id: string): id is TopicProjectMenuId =>
  id.startsWith("topic-project");

/** The project items of a thread's context menu, or none where the server has no projects. */
export function buildTopicProjectMenuItems(
  input: {
    readonly projects: ReadonlyArray<TopicProjectListItem> | null;
    readonly threadId: ThreadId;
    readonly canEdit: boolean;
  },
  resolve: MessageResolver,
): ReadonlyArray<ContextMenuItem<TopicProjectMenuId>> {
  if (input.projects === null) return [];
  const { assigned } = findThreadTopicProjects(input.projects, input.threadId);
  const lock = input.canEdit ? {} : { disabled: true };
  const others = input.projects.filter((project) => project.slug !== assigned?.slug);
  return [
    {
      id: "topic-project",
      label: assigned ? resolve(msg("Move to Project…")) : resolve(msg("Add to Project…")),
      ...lock,
      children: [
        ...others.map((project) => ({
          id: `topic-project:${project.slug}` as const,
          label: project.name,
          ...lock,
        })),
        {
          id: "topic-project-new",
          label: resolve(msg("New project…")),
          separatorBefore: others.length > 0,
          ...lock,
        },
      ],
    },
    ...(assigned
      ? [
          {
            id: "topic-project-remove" as const,
            label: resolve(msg("Remove from Project")),
            detail: assigned.name,
            ...lock,
          },
        ]
      : []),
  ];
}
