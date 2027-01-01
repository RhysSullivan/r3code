import {
  awaitsCaptainReply,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";

import { htmlRenderFromToolItem, sentMessageFromToolItem } from "./toolOutput.ts";

/** What an item of a captain's turn means for the reply that turn shows. */
export type CaptainTurnPart =
  /** The user wrote to the captain, which owes them a real message. */
  | "asked"
  /** Another message the chat shows, such as one from another agent. */
  | "prompt"
  /** The captain sent the user a message or a page. */
  | "said"
  /** The captain's own text, which reaches nobody by itself. */
  | "note";

export function captainTurnPart(item: OrchestrationV2TurnItem): CaptainTurnPart | null {
  switch (item.type) {
    case "user_message":
      if (awaitsCaptainReply(item)) return "asked";
      return item.createdBy === "user" ||
        (item.creationSource !== "server" && item.scheduledTaskId === undefined)
        ? "prompt"
        : null;
    case "assistant_message":
      return item.status === "completed" && item.text.trim() !== "" ? "note" : null;
    case "dynamic_tool":
      return item.status === "completed" &&
        (sentMessageFromToolItem(item) !== undefined || htmlRenderFromToolItem(item) !== undefined)
        ? "said"
        : null;
    case "user_input_request":
      return "said";
    default:
      return null;
  }
}

/**
 * The closing notes a captain's chat shows as replies. A turn that said something has its reply.
 * One that owes the user an answer gets a real message, so its note must not pass for one.
 */
export function captainClosingNotes(
  items: Iterable<OrchestrationV2TurnItem>,
): ReadonlySet<OrchestrationV2TurnItem> {
  const prompted = new Set<string>();
  const settled = new Set<string>();
  const last = new Map<string, OrchestrationV2TurnItem>();
  for (const item of items) {
    if (item.runId === null) continue;
    const part = captainTurnPart(item);
    if (part === "note") last.set(item.runId, item);
    else if (part !== null) (part === "prompt" ? prompted : settled).add(item.runId);
  }
  return new Set(
    [...last].flatMap(([runId, item]) =>
      prompted.has(runId) && !settled.has(runId) ? [item] : [],
    ),
  );
}
