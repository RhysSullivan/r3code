import { useKeepMessagesReady } from "../activity/useKeepMessagesReady";
import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  type ResponsibilityReach,
  type ResponsibilityScope,
  type ResponsibilitySource,
  responsibilityClockAtom,
  responsibilityCopy,
} from "@t3tools/client-runtime/responsibilities";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { Responsibility, ResponsibilitySummary } from "@t3tools/contracts/responsibility";
import { useMessages } from "gt-react";
import type { ReactNode } from "react";

import { useCanEditTopicProjects, useProjectResponsibilities } from "../../lib/topicProjects";
import { useConnectedEnvironmentIds } from "../../state/environments";
import { useLinkedEnvironments } from "../../state/peerLinks";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { responsibilityThreadsAtom } from "../../state/threads";
import { useCaptainThreads } from "../chat/CaptainThreadsPanel";

export interface LoadedResponsibilities extends ResponsibilitySource {
  readonly threads: ReturnType<typeof useCaptainThreads>;
  readonly reach: ResponsibilityReach;
  /** The machines the project's own one links to, by name. */
  readonly links: ReadonlyMap<EnvironmentId, string>;
  readonly canEdit: boolean;
  /** False while its machine is away, when this is what it last said. */
  readonly isConnected: boolean;
  /** For a project outside the panel: only what also shows in one of these. */
  readonly onlyIn: ReadonlySet<string> | null;
}

const NO_ENTRIES: ReadonlyArray<ResponsibilitySummary> = [];

/** Loads every project of a panel's scope, one inside the other, and draws with all of them. */
export function ResponsibilitySources(props: {
  readonly hostRef: ScopedThreadRef;
  readonly scope: ReadonlyArray<ResponsibilityScope>;
  readonly loaded?: ReadonlyArray<LoadedResponsibilities>;
  readonly children: (sources: ReadonlyArray<LoadedResponsibilities>) => ReactNode;
}) {
  const { hostRef, scope, loaded = [], children } = props;
  const [next, ...rest] = scope;
  if (next === undefined) return children(loaded);
  return (
    <ProjectSource key={scopedThreadKey(next.chatRef)} hostRef={hostRef} {...next}>
      {(source) => (
        <ResponsibilitySources hostRef={hostRef} scope={rest} loaded={[...loaded, source]}>
          {children}
        </ResponsibilitySources>
      )}
    </ProjectSource>
  );
}

function ProjectSource(
  props: ResponsibilityScope & {
    readonly hostRef: ScopedThreadRef;
    readonly children: (source: LoadedResponsibilities) => ReactNode;
  },
) {
  const { project, chatRef, onlyIn } = props;
  const { environmentId } = chatRef;
  const threads = useCaptainThreads(chatRef, props.hostRef);
  const canEdit = useCanEditTopicProjects(environmentId);
  const copy = responsibilityCopy(project, chatRef).project;
  const overview = copy.responsibilities;
  const kept = overview !== undefined && overview.open.length + overview.closedCount > 0;
  const full = useProjectResponsibilities(environmentId, kept ? copy.slug : null);
  // The overview has what is open, so the panel is never empty while the rest loads.
  const all: ReadonlyArray<ResponsibilitySummary | Responsibility> = kept
    ? (full.data?.responsibilities ?? overview.open)
    : NO_ENTRIES;
  const entries =
    onlyIn === null ? all : all.filter(({ alsoIn }) => alsoIn?.some((slug) => onlyIn.has(slug)));
  const shells = useAtomValue(responsibilityThreadsAtom(entries, environmentId));
  useKeepMessagesReady(
    `entries:${scopedThreadKey(chatRef)}`,
    [...entries]
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
      .flatMap((entry) =>
        "message" in entry && entry.message
          ? [
              {
                threadRef: { environmentId, threadId: entry.message.threadId },
                messageId: entry.message.messageId,
              },
            ]
          : [],
      ),
  );
  const now = useAtomValue(responsibilityClockAtom(entries));
  const schedules = useEnvironmentQuery(
    entries.some(({ handlers }) => handlers.some(({ type }) => type === "schedule"))
      ? serverEnvironment.scheduledTasksLive({ environmentId, input: {} })
      : null,
    useMessages(),
  ).data?.tasks;
  const connected = useConnectedEnvironmentIds();
  const links = useLinkedEnvironments(
    [...shells.keys()].some((key) => !key.startsWith(`${environmentId}:`)) ? environmentId : null,
  );
  return props.children({
    project: { key: scopedThreadKey(chatRef), name: project.name, slug: copy.slug, chatRef },
    entries,
    live: {
      environmentId,
      now,
      shell: (ref) => shells.get(scopedThreadKey(ref)) ?? null,
    },
    over: props.over,
    // What else its captain runs shows with its own project.
    rows: onlyIn === null ? threads.rows : [],
    threads,
    links,
    canEdit,
    isConnected: connected.includes(environmentId),
    onlyIn,
    reach: {
      chatRef,
      canOpen: (ref, as) => {
        if (ref.environmentId !== environmentId) {
          return (
            connected.includes(ref.environmentId) ||
            (as === "thread" && links.has(ref.environmentId))
          );
        }
        // Its chat stays readable without being one of the project's threads.
        if (as === "message") return true;
        // Finished threads are missing until the family has loaded.
        return threads.familyRead !== "settled" || shells.get(scopedThreadKey(ref)) !== null;
      },
      scheduleThread: (id) => {
        const task = schedules?.find((candidate) => candidate.id === id);
        return task === undefined || task.threadMode === "new_thread" ? null : task.threadId;
      },
    },
  });
}
