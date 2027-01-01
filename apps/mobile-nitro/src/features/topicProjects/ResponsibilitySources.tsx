import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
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
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type { ReactNode } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { serverEnvironment, useEnvironmentScope } from "../../state/server.ts";
import {
  environmentThreadDetails,
  environmentThreadShells,
  responsibilityThreadsAtom,
} from "../../state/threads.ts";
import { useKeepMessagesReady } from "../activity/useKeepMessagesReady.ts";
import { useLinkedThreadReach } from "../thread/ThreadAgentsScreen.tsx";
import { useProjectResponsibilities } from "./useProjectResponsibilities.ts";
import { useLoadThreadFamily, useTopicProjectHosts } from "./useTopicProjects.ts";

export type { LoadedResponsibilities } from "@t3tools/client-runtime/responsibility-list";

const NO_SCHEDULES = Atom.make(AsyncResult.initial<never>());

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
    <ProjectSource key={scopedThreadKey(next.chatRef)} {...next}>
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
  const chat = useAtomValue(environmentThreadShells.quietThreadShellAtom(chatRef));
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
    `entries:${scopedThreadKey(chatRef)}`,
    responsibilityMessages(entries, environmentId),
  );
  const now = useAtomValue(responsibilityClockAtom(entries));
  const schedules = AsyncResult.getOrElse(
    useAtomValue(
      hasScheduledResponsibility(entries)
        ? serverEnvironment.scheduledTasksLive({ environmentId, input: {} })
        : NO_SCHEDULES,
    ),
    () => null,
  )?.tasks;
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
