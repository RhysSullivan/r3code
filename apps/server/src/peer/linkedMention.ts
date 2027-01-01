import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";

/**
 * Something for the user's Notifications from a thread that works for one in a linked environment.
 * That environment collects it, so it works without a link back to it.
 */
export const LinkedMention = Schema.Struct({
  /** Names it on both sides: collected again under the same id, it is filed once. */
  id: Schema.String,
  /** The environment of the thread it works for, where the user reads their Notifications. */
  home: EnvironmentId,
  worksFor: ThreadId,
  /** The delegated thread, which that environment knows as its task. */
  task: ThreadId,
  /** The thread that sent it: the task's own, or one that works for it. */
  sender: Schema.Struct({ threadId: ThreadId, title: Schema.String }),
  text: Schema.String,
  title: Schema.optionalKey(Schema.String),
  waits: Schema.optionalKey(Schema.Literal(true)),
  isProblem: Schema.optionalKey(Schema.Literal(true)),
  withdraws: Schema.optionalKey(Schema.Literal(true)),
  /** The ids of what this is the newer word on. */
  earlier: Schema.Array(Schema.String),
});
export type LinkedMention = typeof LinkedMention.Type;

/** What became of one in the user's Notifications. */
export const LinkedMentionOutcome = Schema.Union([
  /** `isResolved`: the user had dealt with it, so it only updates what they see in the chat. */
  Schema.Struct({
    type: Schema.Literal("delivered"),
    isResolved: Schema.optionalKey(Schema.Literal(true)),
  }),
  Schema.Struct({ type: Schema.Literal("refused"), reason: Schema.String }),
]);
export type LinkedMentionOutcome = typeof LinkedMentionOutcome.Type;

/** Collects the next one, and says what became of the last. */
export const LinkedMentionRequest = Schema.Struct({
  home: EnvironmentId,
  settled: Schema.optionalKey(Schema.Struct({ id: Schema.String, outcome: LinkedMentionOutcome })),
});
export const LinkedMentionAnswer = Schema.Struct({ mention: Schema.optionalKey(LinkedMention) });

export const LINKED_MENTION_TOOL_NAME = "t3_linked_mention_next";
/** How long a request waits for one to come up. */
export const LINKED_MENTION_WAIT = "50 seconds";
