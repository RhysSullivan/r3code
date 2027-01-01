import { ThreadId } from "@t3tools/contracts/baseSchemas";

const CHECK_HANDLER_MARK = "[This check is handled for T3 thread ";

/** Matches the prompts `checkHandledFor` finds a thread in, for the thread list's SQL. */
export const CHECK_HANDLER_GLOB = `*\n\n[[]${CHECK_HANDLER_MARK.slice(1)}*]\n*`;

const noteFor = (threadId: ThreadId) => `

${CHECK_HANDLER_MARK}${threadId}]
You are a smaller model with none of that thread's history. Do what is asked above yourself. Send that thread one complete message with \`t3_thread_send\` only when something needs its knowledge, its judgement or its user: what you found, and what you did about it. If you are not sure it can wait, send it. Then end your turn without writing any reply here: nobody reads this thread.`;

/** The prompt as its author wrote it, also when a script's output already follows the note. */
export const withoutCheckHandler = (prompt: string): string => {
  const threadId = checkHandledFor(prompt);
  if (threadId === null) return prompt;
  return prompt
    .replace(noteFor(threadId), "")
    .replaceAll(`${CHECK_HANDLER_MARK}${threadId}]\n`, "");
};

/** The task's prompt, telling the model that handles its runs which thread to bring in, and when. */
export const withCheckHandler = (prompt: string, threadId: ThreadId | undefined): string =>
  withoutCheckHandler(prompt) + (threadId === undefined ? "" : noteFor(threadId));

/**
 * The thread a check is handled for, when its runs go to a model of their own. Kept in the prompt,
 * where the user can read and change it, and where an older server passes it on all the same.
 */
export const checkHandledFor = (prompt: string): ThreadId | null => {
  const at = prompt.indexOf(`\n\n${CHECK_HANDLER_MARK}`);
  if (at < 0) return null;
  const from = at + 2 + CHECK_HANDLER_MARK.length;
  const to = prompt.indexOf("]\n", from);
  return to < 0 ? null : ThreadId.make(prompt.slice(from, to));
};
