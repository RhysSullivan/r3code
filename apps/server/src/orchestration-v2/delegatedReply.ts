import { CommandId, MessageId, type RunId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2Command,
  OrchestrationV2ConversationMessage,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";
import { compactDynamicToolOutput } from "@t3tools/shared/toolOutput";
import * as DateTime from "effect/DateTime";
import * as Predicate from "effect/Predicate";

const STOPPED_NOTE = "[T3 Code: this turn was stopped before it finished.]";
const STILL_OPEN_NOTE =
  "[T3 Code: this is how the turn ended that your message was part of. The thread still has other work under way, so its task stays open and reports to you again when that ends.]";

export const childReplyMessageId = (runId: RunId): MessageId =>
  MessageId.make(`message:child-reply:${runId}`);

/** Brings a child's answer to its parent while the child's task stays open. Its ids make a repeat a no-op. */
export const childReplyMessage = (input: {
  readonly parentThreadId: ThreadId;
  readonly childThreadId: ThreadId;
  readonly runId: RunId;
  readonly text: string;
  /** Someone stopped the turn, so the text may not be all of the answer. */
  readonly stopped: boolean;
}): Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }> => ({
  type: "message.dispatch",
  commandId: CommandId.make(`server:child-reply:${input.runId}`),
  threadId: input.parentThreadId,
  messageId: childReplyMessageId(input.runId),
  senderThreadId: input.childThreadId,
  text: [input.text, ...(input.stopped ? [STOPPED_NOTE] : []), STILL_OPEN_NOTE].join("\n\n"),
  attachments: [],
  dispatchMode: { type: "start_immediately" },
  deliveryIntent: "auto",
  createdBy: "agent",
  creationSource: "server",
});

/** Whether the parent wrote something the run answers, other than the task it began with. */
export const answersParent = (
  messages: ReadonlyArray<
    Pick<
      OrchestrationV2ConversationMessage,
      "id" | "role" | "senderThreadId" | "notification" | "delegatedCompletion"
    >
  >,
  parentThreadId: ThreadId,
  taskMessageId: MessageId | undefined,
): boolean =>
  messages.some(
    (message) =>
      message.role === "user" &&
      message.senderThreadId === parentThreadId &&
      message.notification === undefined &&
      message.delegatedCompletion === undefined &&
      message.id !== taskMessageId,
  );

type ToolItem = Extract<OrchestrationV2TurnItem, { readonly type: "dynamic_tool" }>;

const namesThread = (item: ToolItem, threadId: ThreadId) =>
  Predicate.isObject(item.input) && item.input.threadId === threadId;

/**
 * Whether the run sent the parent its news itself and did nothing after, so that `text`, its last
 * words, repeats it. A much shorter message was only a word ahead of the answer.
 */
export function toldParentItself(
  items: ReadonlyArray<OrchestrationV2TurnItem>,
  parentThreadId: ThreadId,
  text: string,
): boolean {
  const last = items
    .filter((item) =>
      item.type === "dynamic_tool"
        ? resolveT3McpToolId(item.toolName) !== "t3_background_wait"
        : ["command_execution", "file_change", "web_search", "file_search", "subagent"].includes(
            item.type,
          ),
    )
    .toSorted((left, right) => right.ordinal - left.ordinal)[0];
  return (
    last?.type === "dynamic_tool" &&
    last.status === "completed" &&
    resolveT3McpToolId(last.toolName) === "t3_thread_send" &&
    namesThread(last, parentThreadId) &&
    Predicate.isObject(last.input) &&
    typeof last.input.message === "string" &&
    last.input.message.length * 2 >= text.length &&
    compactDynamicToolOutput(last.output, last.toolName)?.isError !== true
  );
}

/** Whether the parent got the run's end from its own `t3_thread_wait` on the child. */
export const waitedForReply = (
  parentItems: ReadonlyArray<OrchestrationV2TurnItem>,
  childThreadId: ThreadId,
  completedAt: DateTime.Utc,
): boolean =>
  parentItems.some(
    (item) =>
      item.type === "dynamic_tool" &&
      resolveT3McpToolId(item.toolName) === "t3_thread_wait" &&
      namesThread(item, childThreadId) &&
      (item.completedAt === null || DateTime.isGreaterThanOrEqualTo(item.completedAt, completedAt)),
  );
