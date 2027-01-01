import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { McpProviderSessions } from "@t3tools/provider-core/server/McpProviderSessions";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as McpSchema from "effect/ai/McpSchema";

import * as McpInvocationContext from "../../McpInvocationContext.ts";

/** The id Claude Code gives a call, which its adapter knows the step of. */
const TOOL_USE_ID = "claudecode/toolUseId";
/** No model reads a refusal and writes its next message this fast. */
const NEXT_STEP_MS = 500;

const HELD_BACK = new McpSchema.CallToolResult({
  isError: true,
  content: [
    {
      type: "text",
      text: "Not sent: a message you sent before this one, in the same go, was refused. This one was held back, so that the user does not read them in the wrong order. Correct that one and send it first, then send this one again.",
    },
  ],
});

const isCallToolResult = Schema.is(McpSchema.CallToolResult);

interface Outbox {
  /** Messages can arrive side by side, and one that is checked longer must not go out later. */
  readonly turn: Semaphore.Semaphore;
  /** The last message, if it was refused. */
  refused: { readonly step: string | undefined; readonly at: number } | undefined;
}

/** Holds back what a captain wrote after a message that was refused, before it knew of that. */
export const makeMessageOrder = (sessions: McpProviderSessions["Service"] | undefined) => {
  const outboxes = new Map<ThreadId, Outbox>();
  return Effect.fn("MessageToolkit.inOrder")(function* <A, E, R>(send: Effect.Effect<A, E, R>) {
    const scope = yield* Effect.serviceOption(McpInvocationContext.McpInvocationContext);
    const threadId = Option.getOrUndefined(scope)?.thread?.threadId;
    if (threadId === undefined) return yield* send;
    const arrivedAt = yield* Clock.currentTimeMillis;
    const request = Option.getOrUndefined(yield* Effect.serviceOption(McpSchema.McpRequestContext));
    const metadata: Readonly<Record<string, unknown>> | undefined = request?.requestMetadata;
    const callId = metadata?.[TOOL_USE_ID];
    const step =
      sessions !== undefined && typeof callId === "string"
        ? yield* sessions.toolCallStep(threadId, callId)
        : undefined;
    const outbox: Outbox = outboxes.get(threadId) ?? {
      turn: Semaphore.makeUnsafe(1),
      refused: undefined,
    };
    outboxes.set(threadId, outbox);
    return yield* Effect.gen(function* () {
      const { refused } = outbox;
      const isSameGo =
        refused !== undefined &&
        (step === undefined || refused.step === undefined
          ? arrivedAt - refused.at < NEXT_STEP_MS
          : step === refused.step);
      const exit = yield* Effect.exit<A | McpSchema.CallToolResult, E, R>(
        isSameGo ? Effect.succeed(HELD_BACK) : send,
      );
      if (exit._tag === "Success" || !Cause.hasInterruptsOnly(exit.cause)) {
        const isSent =
          exit._tag === "Success" && !(isCallToolResult(exit.value) && exit.value.isError === true);
        outbox.refused = isSent ? undefined : { step, at: yield* Clock.currentTimeMillis };
      }
      return yield* exit;
    }).pipe(outbox.turn.withPermits(1));
  });
};
