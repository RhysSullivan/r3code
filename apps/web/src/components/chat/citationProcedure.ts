import { useAtomValue } from "@effect/atom-react";
import {
  createMessageHistoryAtom,
  type MessageHistory,
} from "@t3tools/client-runtime/state/message-history";
import * as Atom from "effect/reactivity/Atom";
import { getMessages, msg } from "gt-react";
import { useEffect } from "react";

import type { TimelineEntry } from "../../session-logic";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { toastManager } from "../ui/toast";
import type { AssistantCitationRequest } from "./AssistantCitationSource";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";

export type CitationPhase =
  | { readonly _tag: "loading" }
  | { readonly _tag: "expanding" }
  | { readonly _tag: "ready"; readonly rowId: string }
  | { readonly _tag: "failed" };

const QUOTE_FAILURES = {
  load: {
    title: msg("Could not load the cited response"),
    description: msg(
      "Load earlier turns, then click the citation to try again. Your saved quote is unchanged.",
    ),
  },
  gone: {
    title: msg("The cited response is unavailable"),
    description: msg(
      "It may have been removed. The selected text is still saved in your citation.",
    ),
  },
  notAssistant: {
    title: msg("The citation does not refer to an assistant response"),
    description: msg("The selected text is still saved in your citation."),
  },
} as const;

/** Where the citation stands for the rows the timeline currently shows. */
export function resolveCitationPhase(input: {
  readonly history: MessageHistory;
  readonly messageId: string;
  readonly anyAuthor?: boolean;
  readonly entries: ReadonlyArray<TimelineEntry>;
  readonly rows: ReadonlyArray<MessagesTimelineRow>;
}): CitationPhase {
  if (input.history._tag === "failed") return { _tag: "failed" };
  const source = input.entries.find(
    (entry) =>
      (entry.kind === "message" && entry.message.id === input.messageId) ||
      ((entry.kind === "html-render" ||
        entry.kind === "sent-message" ||
        entry.kind === "proposed-plan") &&
        entry.id === input.messageId),
  );
  // The history store can hold the message a render before the entries do.
  if (!source) return { _tag: "loading" };
  if (source.kind === "message" && source.message.role !== "assistant" && input.anyAuthor !== true)
    return { _tag: "failed" };
  const row = input.rows.find(
    (candidate) =>
      (candidate.kind === "message" && candidate.message.id === input.messageId) ||
      ((candidate.kind === "html-render" ||
        candidate.kind === "sent-message" ||
        candidate.kind === "proposed-plan") &&
        candidate.id === input.messageId),
  );
  if (row) return { _tag: "ready", rowId: row.id };
  return { _tag: "expanding" };
}

const messageHistoryAtom = createMessageHistoryAtom({
  details: environmentThreadDetails,
  loadEarlierHistory: threadEnvironment.loadEarlierHistory,
});
const NO_HISTORY_ATOM = Atom.make<MessageHistory>({ _tag: "loading" });

/** Pages history toward the message a location or something in the app asks for. */
export function useCitedHistory(request: AssistantCitationRequest | null): MessageHistory {
  const isQuote = request !== null && "text" in request.citation;
  const history = useAtomValue(
    request === null
      ? NO_HISTORY_ATOM
      : messageHistoryAtom({
          key: request.key,
          environmentId: request.citation.environmentId,
          threadId: request.citation.threadId,
          messageId: request.citation.messageId,
          anyAuthor: !isQuote,
          sentAt: request.known?.at,
        }),
  );
  // Whoever asked for a whole message hears of it from `useMessageReveal`.
  const failed = isQuote && history._tag === "failed" ? history : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- says once that the quote's source could not be loaded
  useEffect(() => {
    if (failed === null) return;
    const { title, description } = QUOTE_FAILURES[failed.why];
    void getMessages().then((m) =>
      toastManager.add({ type: "warning", title: m(title), description: m(description) }),
    );
  }, [failed]);
  return history;
}
