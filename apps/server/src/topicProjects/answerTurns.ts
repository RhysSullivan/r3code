import {
  MessageId,
  type RunId,
  type ThreadId,
  type TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import {
  isDelegatedAppThread,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { sentMessageFromToolItem } from "@t3tools/shared/toolOutput";

/**
 * A thread that an agent gave its work, and that reports to it. A project's main chat under another
 * project, and a chat of the user's that a captain only took over, are none.
 */
export const worksForAgent = (
  shell: Pick<OrchestrationV2ThreadShell, "lineage" | "delegatedFrom" | "captain" | "createdBy">,
): boolean => shell.captain == null && shell.createdBy !== "user" && isDelegatedAppThread(shell);

const REMINDER_PREFIX = "message:reply-unanswered:";
/** The message that asks an agent once for an answer the user waits for. */
export const replyReminderId = (
  runId: RunId,
  replies: ReadonlyArray<{ readonly itemId: TurnItemId }>,
) => MessageId.make(`${REMINDER_PREFIX}${runId}:${replies.map(({ itemId }) => itemId).join(":")}`);
export const isReplyReminder = (id: MessageId) => id.startsWith(REMINDER_PREFIX);

type Run = Pick<OrchestrationV2Run, "id" | "userMessageId" | "restartContinuationOfRunId">;

/** The turn a run belongs to, named by its first run: what a restart cut short goes on in the next. */
export const turnOf = (runs: ReadonlyArray<Run>) => {
  const byId = new Map(runs.map((run) => [run.id, run]));
  return (runId: RunId): RunId => {
    const seen = new Set<RunId>();
    let id = runId;
    while (!seen.has(id)) {
      seen.add(id);
      id = byId.get(id)?.restartContinuationOfRunId ?? id;
    }
    return id;
  };
};

/**
 * Which words of an agent can answer the user, whatever they say: those it sends them, and those of
 * a turn that they began or wrote in, or that asks for the answer. In a thread that works for an
 * agent, the last words of a turn are its report, unless nobody but the user wrote in it.
 */
export const answerTurns = ({
  runs,
  items,
  isReport,
  isFromUser,
  isReminder,
}: {
  readonly runs: ReadonlyArray<Run>;
  /** At least what was written in those turns, and what their agent wrote. */
  readonly items: ReadonlyArray<OrchestrationV2TurnItem>;
  /** Whether the thread reports to an agent. */
  readonly isReport: boolean;
  readonly isFromUser: (
    item: Extract<OrchestrationV2TurnItem, { readonly type: "user_message" }>,
  ) => boolean;
  readonly isReminder: (id: MessageId) => boolean;
}) => {
  const turn = turnOf(runs);
  const byId = new Map(runs.map((run) => [run.id, run]));
  const inTurn = Map.groupBy(
    items.toSorted((left, right) => left.ordinal - right.ordinal),
    ({ runId }) => (runId === null ? null : turn(runId)),
  );
  const writtenIn = (runId: RunId) =>
    (inTurn.get(turn(runId)) ?? []).filter(
      ({ type }) => type === "user_message" || type === "notification",
    );
  const isByUser = (item: OrchestrationV2TurnItem | undefined) =>
    item?.type === "user_message" && isFromUser(item);
  const isBegunByUser = (runId: RunId) => isByUser(writtenIn(runId)[0]);
  const isLastWord = ({ id, runId }: OrchestrationV2TurnItem) =>
    runId !== null &&
    (inTurn.get(turn(runId)) ?? []).findLast(
      (item) => item.type === "assistant_message" && item.text.trim() !== "",
    )?.id === id;
  const hasSent = (runId: RunId) =>
    (inTurn.get(turn(runId)) ?? []).some(
      (item) =>
        item.type === "dynamic_tool" &&
        item.status === "completed" &&
        sentMessageFromToolItem(item) !== undefined,
    );
  return {
    isBegunByUser,
    canAnswer: (item: OrchestrationV2TurnItem, replyId: TurnItemId): boolean => {
      if (item.type === "dynamic_tool") return true;
      const { runId } = item;
      if (runId === null) return false;
      const asked = byId.get(turn(runId))?.userMessageId;
      // Asked for the answer, it sent one, and then the rest is for somebody else.
      if (asked !== undefined && isReminder(asked)) return !hasSent(runId);
      const isTheirs = isBegunByUser(runId);
      const written = writtenIn(runId);
      if (!isTheirs && !written.some(({ id }) => id === replyId)) return false;
      if (!isReport || !isLastWord(item)) return true;
      return isTheirs && written.every((one) => one.type !== "user_message" || isByUser(one));
    },
  };
};

/** The thread that gave this one its work, if it is here. */
export const callerIdOf = ({
  lineage,
}: Pick<OrchestrationV2ThreadShell, "lineage">): ThreadId | null =>
  lineage.relationshipToParent === "subagent" ? lineage.parentThreadId : null;
