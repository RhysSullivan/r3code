import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { wordsBesideQuotes } from "@t3tools/shared/assistantCitations";
import * as Effect from "effect/Effect";

import { quoteBothEnds } from "../orchestration-v2/captainReminderCheck.ts";
import type { ThreadReads } from "./TopicProjectResponsibilities.ts";
import { readIn } from "./TopicProjectWorkDone.ts";
import { owedIn } from "./workDone.ts";

const WORDS_LENGTH = 700;

/**
 * For the prompt of a turn that the user did not begin, while they wait to hear back in that chat:
 * what the agent only writes in such a turn is not brought to them as the answer.
 */
export const owedNotice = Effect.fn("owedNotice")(function* <E>(
  threads: Pick<ThreadReads<E>, "getThreadRecords">,
  threadId: ThreadId,
) {
  const owed = owedIn(yield* readIn(threadId), threadId).filter(
    ({ reply }) => reply.isPending !== true,
  );
  if (owed.length === 0) return "";
  const { turnItems } = yield* threads.getThreadRecords(threadId, ["turnItems"], {
    turnItemIds: owed.map(({ reply }) => reply.itemId),
  });
  const wrote = turnItems.flatMap((item) =>
    item.type === "user_message" ? [wordsBesideQuotes(item.text)] : [],
  );
  return wrote.length === 0
    ? ""
    : `[T3 Code: the user waits to hear back on what they wrote in this chat: ${wrote.map((text) => quoteBothEnds(text, WORDS_LENGTH)).join(" and ")} They did not begin this turn, so the text you write in it does not reach their Notifications. Once you have the result, send it to them with \`send_to_user\`, once and complete. Send nothing before that, and nothing they already have.]`;
});
