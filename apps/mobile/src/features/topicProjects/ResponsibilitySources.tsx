import { useAtomValue } from "@effect/atom-react";
import {
  type ResponsibilityScope,
  responsibilityClockAtom,
} from "@t3tools/client-runtime/responsibilities";
import {
  hasScheduledResponsibility,
  type LoadedResponsibilities,
  loadedResponsibilities,
  responsibilityListOf,
  responsibilityMessages,
  responsibilitySubagents,
  shownResponsibilities,
} from "@t3tools/client-runtime/responsibility-list";
import { resolveThreadWorkingStartedAt } from "@t3tools/client-runtime/state/models";
import { deriveThreadSubagentsOverview } from "@t3tools/client-runtime/state/thread-subagents";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { useMessages } from "gt-react-native";
import type { ReactNode } from "react";

import { scopedThreadKey } from "../../lib/scopedEntities";
import { useQuietThreadShell } from "../../state/entities";
import { useLinkedThreadReach } from "../../state/linkedThread";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import {
  environmentThreadDetails,
  environmentThreadShells,
  responsibilityThreadsAtom,
} from "../../state/threads";
import { useKeepMessagesReady } from "../activity/useKeepMessagesReady";
import { useLoadThreadFamily } from "./useLoadThreadFamily";
import { useProjectResponsibilities } from "./useProjectResponsibilities";
import { useTopicProjectHosts } from "./useTopicProjects";

export type { LoadedResponsibilities } from "@t3tools/client-runtime/responsibility-list";

/** Loads every project of a list's scope, one inside the other, and draws with all of them. */
export function ResponsibilitySources(props: {
  readonly scope: ReadonlyArray<ResponsibilityScope>;
  readonly loaded?: ReadonlyArray<LoadedResponsibilities>;
  readonly children: (sources: ReadonlyArray<LoadedResponsibilities>) => ReactNode;
}) {
  const { scope, loaded = [], children } = props;
  const [next, ...rest] = scope;
  if (next === undefined) return children(loaded);
  return (
    <ProjectSource
      key={scopedThreadKey(next.chatRef.environmentId, next.chatRef.threadId)}
      {...next}
    >
      {(source) => (
        <ResponsibilitySources scope={rest} loaded={[...loaded, source]}>
          {children}
        </ResponsibilitySources>
      )}
    </ProjectSource>
  );
}

function ProjectSource(
  props: ResponsibilityScope & {
    readonly children: (source: LoadedResponsibilities) => ReactNode;
  },
) {
  const { children, ...scope } = props;
  const { chatRef, onlyIn } = scope;
  const { environmentId, threadId } = chatRef;
  const m = useMessages();
  const canEdit = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const isConnected = useTopicProjectHosts().some(
    (host) => host.connected && host.environmentId === environmentId,
  );
  const familyRead = useLoadThreadFamily(chatRef);
  const chat = useQuietThreadShell(chatRef);
  const { rows } = deriveThreadSubagentsOverview({
    currentThreadId: threadId,
    projection: useAtomValue(environmentThreadDetails.subagentsSourceAtom(chatRef)),
    shells: useAtomValue(environmentThreadShells.descendantSubagentsAtom(chatRef)),
    takenOverThere: useAtomValue(environmentThreadShells.takenOverThereAtom(chatRef)),
    excludedChildIds: useAtomValue(environmentThreadShells.excludedSubagentIdsAtom(chatRef)),
    resolve: m,
  });
  const { slug, open } = responsibilityListOf(scope);
  const full = useProjectResponsibilities(environmentId, open === null ? null : slug);
  const entries = shownResponsibilities(open, full, onlyIn);
  const shells = useAtomValue(responsibilityThreadsAtom(entries, environmentId));
  useKeepMessagesReady(
    `entries:${scopedThreadKey(environmentId, threadId)}`,
    responsibilityMessages(entries, environmentId),
  );
  const now = useAtomValue(responsibilityClockAtom(entries));
  const schedules = useEnvironmentQuery(
    hasScheduledResponsibility(entries)
      ? serverEnvironment.scheduledTasksLive({ environmentId, input: {} })
      : null,
  ).data?.tasks;
  const reach = useLinkedThreadReach(
    environmentId,
    responsibilitySubagents(entries, environmentId),
  );
  return children(
    loadedResponsibilities(scope, {
      entries,
      rows,
      now,
      shells,
      familyRead,
      canEdit,
      isConnected,
      captainWorks: chat !== null && resolveThreadWorkingStartedAt(chat) !== null,
      schedules,
      ...reach,
    }),
  );
}
