import { useAtomValue } from "@effect/atom-react";
import {
  captainRowLine,
  captainRowStatus,
  captainWork,
  projectRowStatus,
  type CaptainWorker,
} from "@t3tools/client-runtime/state/captain";
import { resolveThreadWorkingStartedAt } from "@t3tools/client-runtime/state/models";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  resolveThreadListRowStatus,
  resolveThreadListStatus,
  threadHasUnseenCompletion,
} from "@t3tools/client-runtime/state/thread-list";
import * as Atom from "effect/reactivity/Atom";
import { useMessages } from "gt-react-native";

import { environmentThreadShells } from "../../state/threads";

const NO_CAPTAIN_WORKERS_ATOM = Atom.make<ReadonlyArray<CaptainWorker>>([]);
const NOT_RUNNING_ATOM = Atom.make(false);

/** What a thread's row says of its work: a captain's also covers the threads it runs. */
export function useCaptainRowStatus(
  thread: EnvironmentThreadShell,
  {
    preview = false,
    isProject = false,
  }: {
    /** The row of the project whose main chat this is. */
    readonly isProject?: boolean | undefined;
    /** A sample row, without live lookups. */
    readonly preview?: boolean | undefined;
  } = {},
) {
  const m = useMessages();
  const ref =
    thread.captain && !preview
      ? { environmentId: thread.environmentId, threadId: thread.id }
      : null;
  const workers = useAtomValue(
    ref === null ? NO_CAPTAIN_WORKERS_ATOM : environmentThreadShells.captainWorkersAtom(ref),
  );
  const running = useAtomValue(
    ref === null ? NOT_RUNNING_ATOM : environmentThreadShells.captainIsRunningAtom(ref),
  );
  const rowStatus = resolveThreadListRowStatus(thread);
  const ownStatus = isProject ? projectRowStatus(rowStatus) : rowStatus;
  const { status, workingSince } = thread.captain
    ? captainRowStatus(ownStatus, thread, captainWork(workers))
    : { status: ownStatus, workingSince: null };
  return {
    rawStatus: resolveThreadListStatus(thread),
    status,
    timerStartedAt:
      workingSince ??
      (status === "preparing" || status === "working"
        ? resolveThreadWorkingStartedAt(thread)
        : status === "waiting"
          ? (thread.latestRun?.completedAt ?? null)
          : null),
    line: captainRowLine(thread, { running, unread: threadHasUnseenCompletion(thread) }, m),
  };
}
