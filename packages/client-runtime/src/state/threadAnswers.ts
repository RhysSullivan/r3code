import type { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type OrchestrationMessageContext,
  ResponseContextRecord,
} from "@t3tools/contracts/composerContext";
import { collectAssistantCitations } from "@t3tools/shared/assistantCitations";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { scopedThreadKey } from "../environment/scoped.ts";
import type { StartThreadTurnInput } from "../operations/commands.ts";
import type { AtomCommand } from "./runtime.ts";

/**
 * What the user answered on this device: with a message that quotes it, or with the buttons of a
 * card. It counts until their machine says what became of the notification.
 */
export interface ThreadAnswer {
  /** The user's message, or the request they answered. */
  readonly id: string;
  readonly chat: string;
  /** The messages it quotes, or the request itself. */
  readonly to: ReadonlySet<string>;
  readonly at: string;
}

/**
 * Long enough for the lists to be read again, also from a machine that is slow. If it lost the
 * answer, the question must come back by itself.
 */
const COUNTS_FOR = "10 minutes";

/** The answers their machines have, or are getting this moment. What still waits is in the outbox. */
export const threadAnswersAtom = Atom.make<ReadonlyMap<string, ThreadAnswer>>(new Map()).pipe(
  Atom.keepAlive,
  Atom.withLabel("thread-answers"),
);

const isQuote = Schema.is(ResponseContextRecord);

/** Null for a message that quotes nothing. Only its machine can tell whether that answers something. */
export function answerInMessage(message: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly messageId: MessageId;
  readonly text: string;
  readonly context?: OrchestrationMessageContext | undefined;
  readonly createdAt: string;
}): ThreadAnswer | null {
  const to = new Set<string>([
    ...(message.context?.records ?? []).flatMap((record) =>
      isQuote(record) ? [record.itemId, record.citation.messageId] : [],
    ),
    ...collectAssistantCitations(message.text).map(({ citation }) => citation.messageId),
  ]);
  return to.size === 0
    ? null
    : { id: message.messageId, chat: scopedThreadKey(message), to, at: message.createdAt };
}

export const answerInTurn = (
  {
    environmentId,
    input: { message, threadId, createdAt },
  }: { readonly environmentId: EnvironmentId; readonly input: StartThreadTurnInput },
  now: string,
) =>
  // Sent again, a message keeps the time the user wrote it.
  answerInMessage({ ...message, environmentId, threadId, createdAt: createdAt ?? now });

const forget = (registry: AtomRegistry.AtomRegistry, isMeant: (answer: ThreadAnswer) => boolean) =>
  registry.update(threadAnswersAtom, (all) => {
    const rest = [...all].filter(([, answer]) => !isMeant(answer));
    return rest.length === all.size ? all : new Map(rest);
  });

/** Counts what the command answers from the moment it runs, and no longer once it failed. */
export const answering = <W, A, E>(
  command: AtomCommand<W, A, E>,
  answerOf: (target: W, now: string) => ThreadAnswer | null,
): AtomCommand<W, A, E> => ({
  label: command.label,
  run: Effect.fnUntraced(function* (registry: AtomRegistry.AtomRegistry, target: W) {
    const answer = answerOf(target, DateTime.formatIso(yield* DateTime.now));
    if (answer === null) return yield* command.run(registry, target);
    const forgetThis = Effect.sync(() => forget(registry, (other) => other === answer));
    // Where a sender waits for more than the command, its own note of the same answer stays.
    registry.update(threadAnswersAtom, (all) =>
      all.has(answer.id) ? all : new Map(all).set(answer.id, answer),
    );
    return yield* command
      .run(registry, target)
      .pipe(
        Effect.onExit((exit) =>
          Exit.isFailure(exit)
            ? forgetThis
            : Effect.forkDetach(Effect.andThen(Effect.sleep(COUNTS_FOR), forgetThis)),
        ),
      );
  }),
});
