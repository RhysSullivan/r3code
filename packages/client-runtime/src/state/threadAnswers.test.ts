import { expect, it } from "@effect/vitest";
import { EnvironmentId, MessageId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import { ComposerContextId, type ResponseContextRecord } from "@t3tools/contracts/composerContext";
import { serializeAssistantCitation } from "@t3tools/shared/assistantCitations";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as TestClock from "effect/testing/TestClock";

import type { AtomCommand } from "./runtime.ts";
import { answering, answerInMessage, threadAnswersAtom } from "./threadAnswers.ts";

const environmentId = EnvironmentId.make("studio");
const threadId = ThreadId.make("captain");
const target = { environmentId, input: { threadId } };
const command = <A, E>(result: Effect.Effect<A, E>): AtomCommand<typeof target, A, E> => ({
  label: "test",
  run: () => result,
});
const answerOf = (id: string) => (_: typeof target, at: string) => ({
  id,
  chat: "studio:captain",
  to: new Set(["m1"]),
  at,
});
const setUp = Effect.acquireRelease(
  Effect.sync(() => AtomRegistry.make()),
  (registry) => Effect.sync(() => registry.dispose()),
).pipe(
  Effect.map((registry) => ({
    registry,
    answers: () => [...registry.get(threadAnswersAtom).keys()],
  })),
);

it.effect("counts an answer while it is sent and after, but not once that failed", () =>
  Effect.gen(function* () {
    const { registry, answers } = yield* setUp;
    const reached = yield* Deferred.make<string>();
    const sending = yield* answering(command(Deferred.await(reached)), answerOf("first"))
      .run(registry, target)
      .pipe(Effect.forkChild({ startImmediately: true }));
    expect(answers()).toEqual(["first"]);
    // The second one fails, and the first stays as it is.
    const failed = yield* answering(command(Effect.fail("refused")), answerOf("second"))
      .run(registry, target)
      .pipe(Effect.flip);
    expect(failed).toBe("refused");
    expect(answers()).toEqual(["first"]);
    yield* Deferred.succeed(reached, "sent");
    expect(yield* Fiber.join(sending)).toBe("sent");
    // A machine that is slow must not bring the question back, but a lost answer has to.
    yield* TestClock.adjust("9 minutes");
    expect(answers()).toEqual(["first"]);
    yield* TestClock.adjust("2 minutes");
    expect(answers()).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect("keeps the note of a sender that has its answer in another way", () =>
  Effect.gen(function* () {
    const { registry, answers } = yield* setUp;
    // The run ended, which proves that the message arrived, so nobody waits for the command.
    const sender = command(
      Effect.raceFirst(
        answering(command(Effect.never), answerOf("reply")).run(registry, target),
        Effect.void,
      ),
    );
    yield* answering(sender, answerOf("reply")).run(registry, target);
    expect(answers()).toEqual(["reply"]);
  }).pipe(Effect.scoped),
);

it("knows what a message answers by its quotes alone", () => {
  const message = {
    environmentId,
    threadId,
    messageId: MessageId.make("reply"),
    text: "Yes, in red.",
    createdAt: "2026-12-30T20:00:00.000Z",
  };
  const citation = {
    version: 1 as const,
    environmentId,
    threadId,
    messageId: MessageId.make("m1"),
    text: "Print it in red?",
    start: 0,
    end: 16,
    prefix: "",
    suffix: "",
  };
  const record: ResponseContextRecord = {
    version: 1,
    kind: "response",
    contextId: ComposerContextId.make("response_m1"),
    label: "Print it",
    citation,
    itemId: TurnItemId.make("item-1"),
  };
  expect(answerInMessage(message)).toBeNull();
  const { text, createdAt: at } = message;
  const inText = { ...message, text: `${serializeAssistantCitation(citation)} ${text}` };
  expect(answerInMessage(inText)).toEqual({
    id: "reply",
    chat: "studio:captain",
    to: new Set(["m1"]),
    at,
  });
  const asCard = { ...message, context: { version: 1 as const, records: [record] } };
  expect(answerInMessage(asCard)?.to).toEqual(new Set(["item-1", "m1"]));
});
