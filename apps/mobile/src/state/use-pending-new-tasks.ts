import { groupUpdates } from "@t3tools/client-runtime/state/grouped-updates";
import { useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import * as Atom from "effect/reactivity/Atom";
import { useMessages } from "gt-react-native";
import { useMemo } from "react";
import { visibleThreadRefs } from "@t3tools/client-runtime/state/threads";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { indexTopicProjectThreadsById } from "@t3tools/client-runtime/topic-projects";
import {
  buildPendingNewTasks,
  isQueuedCreationSending,
  type PendingNewTask,
  type ThreadOutboxSendGate,
} from "./pending-new-tasks-model";
import { pendingThreadCreationOutcomesAtom, withLaunchingThreads } from "./pending-thread-creation";
import { flattenQueuedThreadMessages } from "./thread-outbox-model";
import { threadOutboxManager } from "./thread-outbox";
import { environmentsGranting } from "./launch-fresh";
import { environmentThreadShells } from "./threads";
import { newTaskComposerDraftsAtom } from "./use-composer-drafts";
import {
  editingQueuedMessageIdsAtom,
  retryingQueuedMessageIdsAtom,
  threadOutboxShellStatusesAtom,
  useThreadOutboxMessages,
} from "./use-thread-outbox";
import { workspaceConnections } from "./workspace";

export type {
  PendingDraftTask,
  PendingNewTask,
  PendingQueuedTask,
} from "./pending-new-tasks-model";

const threadOutboxSendGateAtom = Atom.make((get): ThreadOutboxSendGate => {
  const shellStatuses = get(threadOutboxShellStatusesAtom);
  const connected = get(workspaceConnections.environmentsAtom).flatMap((environment) =>
    environment.connectionState === "connected" ? [environment.environmentId] : [],
  );
  return {
    connectedEnvironmentIds: new Set(connected),
    operableEnvironmentIds: environmentsGranting(
      get,
      AuthOrchestrationOperateScope,
      connected,
      shellStatuses,
    ),
    shellStatuses,
    retryingMessageIds: get(retryingQueuedMessageIdsAtom),
    heldMessageIds: get(editingQueuedMessageIdsAtom),
  };
}).pipe(Atom.withLabel("mobile:pending-new-tasks:send-gate"));
const shownSendGateAtom = groupUpdates(threadOutboxSendGateAtom);

export function usePendingNewTasks(): ReadonlyArray<PendingNewTask> {
  const resolve = useMessages();
  const queuedMessagesByThreadKey = useThreadOutboxMessages();
  const drafts = useAtomValue(newTaskComposerDraftsAtom);
  const hiddenKeys = useAtomValue(environmentThreadShells.hiddenThreadKeysAtom);
  const sendGate = useAtomValue(shownSendGateAtom);
  // A delivered creation can stay queued after its thread is live and hidden.
  const queuedMessages = visibleThreadRefs(
    flattenQueuedThreadMessages(queuedMessagesByThreadKey),
    hiddenKeys,
  );
  return buildPendingNewTasks(
    {
      queuedMessages,
      drafts,
      sendGate,
    },
    resolve,
  );
}

/** The new chats the outbox is sending or has just delivered. */
const threadLaunchesAtom = Atom.make((get) => {
  const sendGate = get(threadOutboxSendGateAtom);
  return [
    ...flattenQueuedThreadMessages(get(threadOutboxManager.queuedMessagesByThreadKeyAtom)).filter(
      (message) => isQueuedCreationSending(message, sendGate),
    ),
    ...Object.values(get(pendingThreadCreationOutcomesAtom)).flatMap((outcome) =>
      outcome.kind === "delivered" ? [outcome.message] : [],
    ),
  ];
}).pipe(Atom.withLabel("mobile:thread-launches"));

/** The list's threads, with creations the outbox is sending placed as working. */
export function useLaunchingThreads(
  threads: ReadonlyArray<EnvironmentThreadShell>,
): ReadonlyArray<EnvironmentThreadShell> {
  const resolve = useMessages();
  const launches = useAtomValue(threadLaunchesAtom);
  const hiddenThreadKeys = useAtomValue(environmentThreadShells.hiddenThreadKeysAtom);
  return useMemo(
    () => withLaunchingThreads({ threads, launches, hiddenThreadKeys }, resolve),
    [threads, launches, hiddenThreadKeys, resolve],
  );
}

/**
 * Every thread this phone has loaded or is starting, by id, for what only looks them up: one that
 * is starting can have an untranslated title. Holds still while threads only stream.
 */
export const threadsByIdAtom = Atom.make((get) =>
  indexTopicProjectThreadsById(
    withLaunchingThreads({
      threads: get(environmentThreadShells.quietThreadShellsAtom),
      launches: get(threadLaunchesAtom),
      hiddenThreadKeys: get(environmentThreadShells.hiddenThreadKeysAtom),
    }),
  ),
).pipe(Atom.withLabel("mobile:threads-by-id"));
