import type { ResponsibilityPlace } from "../responsibilities.ts";
import { ASSISTANT_CITATION_MAX_TEXT_LENGTH } from "@t3tools/contracts/assistantCitations";
import {
  createAssistantTextSelector,
  splitsSurrogatePair,
} from "@t3tools/shared/assistantCitations";

/** The captain's message an answer quotes, which ties the two together. */
export function questionOf(
  place: Pick<
    Extract<ResponsibilityPlace, { type: "message" }>,
    "by" | "text" | "threadRef" | "messageId"
  >,
) {
  let end = Math.min(place.text.length, ASSISTANT_CITATION_MAX_TEXT_LENGTH);
  if (splitsSurrogatePair(place.text, end)) end -= 1;
  const selector = place.by === "captain" ? createAssistantTextSelector(place.text, 0, end) : null;
  return selector === null
    ? null
    : { version: 1 as const, ...place.threadRef, messageId: place.messageId, ...selector };
}
