import { CommandId, MessageId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";

import { quietCaptainMessage } from "../orchestration-v2/captain.ts";
import type { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import type { ResponsibilityState } from "./responsibilities.ts";
import * as TopicProjectStore from "./TopicProjectStore.ts";
import { askedIn } from "./workDone.ts";

/**
 * Lists once said that an entry waits for the user. Only their Notifications do now, so each captain
 * hears once which of its entries that was, and sends what still matters as a notification.
 */

const clearedText = (
  { entries, cleared = [] }: Pick<ResponsibilityState, "entries" | "cleared">,
  /** The notification that asks the user about an entry now, by its id. */
  askedIn: (id: string) => string | undefined,
) => {
  const lines = cleared.flatMap(({ id, question, isResolved }) => {
    const entry = entries.find((candidate) => candidate.id === id);
    // One that moved on since waits for nobody.
    if (entry === undefined || entry.status !== "in_progress") return [];
    return [
      [
        `- ${id} ${JSON.stringify(entry.title)}`,
        ...(entry.note === undefined ? [] : [`note: ${JSON.stringify(entry.note)}`]),
        ...(question === undefined ? [] : [`you asked: ${JSON.stringify(question)}`]),
        ...(isResolved === true ? ["the user already resolved it in their Notifications"] : []),
        ...(entry.snoozed === undefined ? [] : [`put off until ${entry.snoozed.until}`]),
        ...(askedIn(id) === undefined
          ? []
          : [
              `${askedIn(id)} asks them about it in their Notifications now, so do not send it again`,
            ]),
      ].join("; "),
    ];
  });
  return lines.length === 0
    ? undefined
    : `the status \`needs_you\` is gone, at the user's wish: what waits for them stands only in their Notifications. These entries had it. They are \`in_progress\` now, with their notes, history and schedules, and nothing tells the user about them any more.

${lines.join("\n")}

The user wants to hear again only what is still important and still open. Look at each: if it is, send it as a mention with \`"wait": true\` or a question as its title, and the entry in \`responsibilities\`. Leave out one they resolved or put off, unless work stands still without them. Put related ones into one message. Correct the entries that are over. Send nothing about this change itself.`;
};

/** Tells every captain once. The command's id keeps it at that when the server stops in between. */
export const tellClearedWaits = Effect.fn("clearedWaits.tell")(function* (
  threads: Pick<ThreadManagementService["Service"], "dispatch">,
) {
  const store = yield* TopicProjectStore.TopicProjectStore;
  for (const { slug, coordinatorThreadId: threadId } of yield* store.records) {
    yield* Effect.gen(function* () {
      const state = yield* store.responsibilities(slug);
      // Without a main chat nobody can hear of it yet.
      if (state.cleared === undefined || threadId === null) return;
      const work = yield* store.workDone(slug);
      const text = clearedText(state, (id) => askedIn(work, id)?.id);
      if (text !== undefined) {
        yield* threads.dispatch(
          quietCaptainMessage(
            {
              commandId: CommandId.make(`server:needs-you-cleared:${slug}`),
              threadId,
              messageId: MessageId.make(`message:needs-you-cleared:${slug}`),
            },
            { summary: "What waited for you moved to Notifications", text },
          ),
        );
      }
      yield* store.changeResponsibilities(slug, ({ cleared = [], staleTold = [], ...rest }) =>
        Effect.succeed([
          // It just heard of these, so the check for work left lying need not name them too.
          { ...rest, staleTold: [...new Set([...staleTold, ...cleared.map(({ id }) => id)])] },
          undefined,
        ] as const),
      );
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not tell a captain what no longer waits for the user", {
          slug,
          cause,
        }),
      ),
    );
  }
});
