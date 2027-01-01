export const REMOTE_QUESTION_MESSAGE_PREFIX = "message:remote-question:";

export function remoteQuestionPrefix(taskId: string) {
  return `remote-question:${encodeURIComponent(taskId)}:`;
}

export function remoteQuestionMessagePrefix(taskId: string) {
  return `message:${remoteQuestionPrefix(taskId)}`;
}

const answerIt = (environmentId: string, threadId: string, requestId: string) =>
  `Use t3_pending_request with ${JSON.stringify({ environmentId, threadId, requestId })} for both actions. Read it with action read. If still pending, answer with action respond, from the task, the user's instructions, what you know, or what you can find out. Decide what has a sensible default. If just the user can answer (a decision that is theirs, an approval, a sign-in, or a secret), or you are not sure that you may, ask them first.`;

export function remoteQuestionNotice(
  taskId: string,
  environmentId: string,
  threadId: string,
  requestId: string,
) {
  return `Delegated task ${taskId} has a question. It asks you, not the user. ${answerIt(environmentId, threadId, requestId)}`;
}

/** Names the questions linked tasks left open, for completion messages and task results. */
export function openQuestionsText(
  tasks: ReadonlyArray<{
    readonly id: string;
    readonly status: string;
    readonly remoteChild?:
      | { readonly environmentId: string; readonly threadId: string }
      | undefined;
    readonly openQuestionRequestIds?: ReadonlyArray<string> | undefined;
  }>,
) {
  return tasks
    .flatMap(({ id, status, remoteChild, openQuestionRequestIds = [] }) =>
      // Someone stopped an interrupted task on purpose, and an answer would start it again.
      remoteChild === undefined || (status !== "completed" && status !== "failed")
        ? []
        : openQuestionRequestIds.map(
            (requestId) =>
              `Delegated task (…${id.slice(-4)}) left a question open. ${answerIt(remoteChild.environmentId, remoteChild.threadId, requestId)}\n\n`,
          ),
    )
    .join("");
}

/** That opening, kept when a short form replaces the message. A child's result cannot fake it. */
export function openQuestionsOpening(text: string) {
  return /^(?:Delegated task \(….{4}\) left a question open\. .*\n\n)+/.exec(text)?.[0] ?? "";
}
