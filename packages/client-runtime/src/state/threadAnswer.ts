import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import type { MessageId } from "@t3tools/contracts/baseSchemas";

/** Something in the app opened a thread for the user to answer in it. */
export interface ThreadAnswerRequest {
  readonly threadKey: string;
  /** The message of an alert, quoted by the alert's title until the chat has loaded it. */
  readonly alert: { readonly messageId: MessageId; readonly title: string } | null;
  /** Without a message: the title of what they write about. */
  readonly about: string | null;
  /** The one page to answer in, where several show the thread. */
  readonly view: string | null;
  /** Only where the user came to write. After a notification they read first, and it would cover half of that. */
  readonly raisesKeyboard: boolean;
  readonly at: number;
}

export function createThreadAnswer({
  now,
  closeReply,
  openReply,
}: {
  now: () => number;
  closeReply: () => void;
  openReply: (threadKey: string, question: AssistantCitation) => void;
}) {
  // Lapses with the message jump it comes with, so a later plain open raises no keyboard.
  const PENDING_ANSWER_MS = 30_000;
  let pending: ThreadAnswerRequest | null = null;
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };

  /** The chat shows the draft for this answer from now on, or without a message its own. */
  function requestThreadAnswer(
    threadKey: string,
    question: AssistantCitation | null,
    options: Partial<Pick<ThreadAnswerRequest, "alert" | "about" | "view" | "raisesKeyboard">> = {},
  ): void {
    const { alert = null, about = null, view = null, raisesKeyboard = false } = options;
    if (question === null) closeReply();
    else openReply(threadKey, question);
    pending = { threadKey, alert, about, view, raisesKeyboard, at: now() };
    notify();
  }

  const pendingThreadAnswer = (
    threadKey: string,
    view: string | undefined,
  ): ThreadAnswerRequest | null =>
    pending?.threadKey === threadKey &&
    (pending.view === null || pending.view === view) &&
    now() - pending.at < PENDING_ANSWER_MS
      ? pending
      : null;

  /** For when the thread turned out not to have what the user was to answer. */
  function cancelThreadAnswer(): void {
    if (pending === null) return;
    pending = null;
    notify();
  }

  function finishThreadAnswer(request: ThreadAnswerRequest): void {
    if (pending !== request) return;
    pending = null;
    notify();
  }

  function subscribeThreadAnswer(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }
  return {
    requestThreadAnswer,
    pendingThreadAnswer,
    cancelThreadAnswer,
    finishThreadAnswer,
    subscribeThreadAnswer,
  };
}
