import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { scopedThreadKey, scopeThreadRef } from "./environment/scoped.ts";
import { type CaptainReach, captainsFor } from "./state/captain.ts";
import type { EnvironmentThreadShell } from "./state/models.ts";
import {
  resolveProjectCoordinatorThread,
  stripLeadingMarkdownHeading,
  topicProjectThreads,
  type TopicProject,
} from "./topicProjects.ts";

/** One machine's copy of a project. */
export interface TopicProjectTarget {
  readonly environmentId: EnvironmentId;
  readonly slug: string;
}

/** Every loaded thread, from `indexTopicProjectThreadsById`. */
export type ThreadsById = ReadonlyMap<ThreadId, ReadonlyArray<EnvironmentThreadShell>>;

/** Threads for a list of ordinary ones: projects' main chats stand under Projects instead. */
export function withoutProjectCoordinators(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  coordinatorKeys: ReadonlySet<string>,
): ReadonlyArray<EnvironmentThreadShell> {
  const isListed = (thread: EnvironmentThreadShell) =>
    !coordinatorKeys.has(scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)));
  // Lists compare by identity, so nothing to leave out must not look like a change.
  return threads.every(isListed) ? threads : threads.filter(isListed);
}

/**
 * The project's chats that neither open with it nor stand in its main chat's list of agents. A
 * main chat another machine named is one of them, as the thread lists leave it out too.
 */
export function otherProjectChats(
  project: TopicProject,
  threadsById: ThreadsById,
  coordinator: EnvironmentThreadShell | undefined,
  agentThreadIds: ReadonlySet<ThreadId>,
): ReadonlyArray<EnvironmentThreadShell> {
  const named = project.copies.flatMap(({ project: copy }) => copy.coordinatorThreadId ?? []);
  return topicProjectThreads(
    {
      copies: project.copies,
      assignedThreadIds: [...new Set([...project.assignedThreadIds, ...named])],
    },
    threadsById,
  ).filter(
    (thread) =>
      coordinator === undefined ||
      thread.environmentId !== coordinator.environmentId ||
      (thread.id !== coordinator.id && !agentThreadIds.has(thread.id)),
  );
}

/** The project whose main chat this is, once it has a captain. */
export function mainChatProject(
  projects: ReadonlyArray<TopicProject>,
  ref: ScopedThreadRef | null,
  threadsById: ThreadsById,
): TopicProject | null {
  return (
    projects.find((project) => {
      const chat = resolveProjectCoordinatorThread(project, threadsById);
      return (
        chat?.captain != null &&
        chat.id === ref?.threadId &&
        chat.environmentId === ref.environmentId
      );
    }) ?? null
  );
}

/**
 * The captain that can take the thread over for the project: the one on the thread's machine, else
 * the project's main one, when its machine is linked to that of the thread.
 */
export function projectCaptainFor(
  project: TopicProject,
  thread: EnvironmentThreadShell,
  threadsById: ThreadsById,
  reach?: CaptainReach,
): EnvironmentThreadShell | undefined {
  const here = project.copies.filter((copy) => copy.environmentId === thread.environmentId);
  return [here, project.copies]
    .flatMap((copies) => resolveProjectCoordinatorThread({ copies }, threadsById) ?? [])
    .find((main) => main.captain && captainsFor([thread], [main], reach).length > 0);
}

/** A note title as a file name the server accepts, or null when nothing usable is left. */
export function topicProjectNoteFileName(title: string): string | null {
  const name = title
    .trim()
    .replace(/\.md$/i, "")
    .replace(/[\p{C}/\\:*?"<>|]+/gu, " ")
    .replace(/\s+/gu, " ")
    .replace(/^[\s.]+|[\s.]+$/gu, "")
    .slice(0, 60)
    .trimEnd();
  return name === "" ? null : `${name}.md`;
}

const PREVIEW_CHARACTERS = 100;

/** The start of a project's instructions or memory as one line, or null when nothing is written. */
export function topicProjectPreview(markdown: string): string | null {
  const lines = stripLeadingMarkdownHeading(markdown)
    .split("\n")
    .filter((line) => line.trim() !== "");
  const body = lines.filter((line) => !/^\s*#{1,6}\s/.test(line));
  const text = (body.length > 0 ? body : lines)
    .map((line) => line.replace(/^\s*(?:#{1,6}|[-*+>]|\d+\.)\s+/, "").trim())
    .join(" ")
    .slice(0, PREVIEW_CHARACTERS + 1);
  if (text === "") return null;
  return text.length > PREVIEW_CHARACTERS
    ? `${text.slice(0, PREVIEW_CHARACTERS).trimEnd()}…`
    : text;
}

/** Whether a picked file came through as text; a binary file decodes with these characters. */
export const isTopicProjectText = (content: string) => !/[\0\uFFFD]/.test(content);

/** The unsent message on a project's page. The machine prefix routes its attachment uploads. */
export const topicProjectDraftKey = (environmentId: EnvironmentId, slug: string) =>
  `${environmentId}:~topic-project~${slug}`;
