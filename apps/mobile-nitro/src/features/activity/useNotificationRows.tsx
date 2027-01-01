import type { ActivityItem, ActivityPlace } from "@t3tools/client-runtime/activity";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { questionOf } from "@t3tools/client-runtime/state/question-of";

import { useOptionalSplitView } from "../../navigation/splitView.ts";
import { closeReply } from "../../state/openReply.ts";
import { impactHaptic } from "../../ui/uikit.ts";
import type { RowSwipe } from "../home/HomePageList.tsx";
import { PutAwayHeading } from "../home/PutAway.tsx";
import { requestThreadAnswer } from "../thread/threadAnswer.ts";
import { ActivityRow } from "./ActivityRow.tsx";
import { useNotificationList } from "./useNotificationList.ts";

/** What the user writes in the chat that opens answers this message. */
function prepareAnswer(chatRef: ActivityPlace["chatRef"], message: ActivityItem["message"] | null) {
  // What waits elsewhere than in a message has its own place to answer.
  if (message == null) return closeReply();
  requestThreadAnswer(
    scopedThreadKey(chatRef),
    questionOf({
      by: "captain",
      threadRef: chatRef,
      messageId: message.id,
      text: message.text,
    }),
  );
}

/**
 * What every project finished and what agents ask, newest first, or in its place what the user put
 * away. The same for the page and for the sidebar.
 */
export function useNotificationRows(input: {
  readonly pane: "screen" | "sidebar";
  readonly isVisible: boolean;
  /** The user has the one that came last in front of them. */
  readonly isNewestShown: boolean;
  readonly isFolded: boolean;
  /** The chat beside the list, if there is room for one. */
  readonly openChatKey: string | null;
  readonly onOpenChat: (chat: ActivityPlace["chatRef"]) => void;
  readonly onOpenRun: (run: NonNullable<ActivityItem["run"]>) => void;
}) {
  const { pane, ...listInput } = input;
  // As on an unfolded phone held upright. Opening something there would close the list.
  const closesOnPick = useOptionalSplitView()?.displayMode === "sidebarOverDetail";
  const { rowOf, ...list } = useNotificationList({
    ...listInput,
    closesOnPick,
    onAnswer: prepareAnswer,
  });
  return {
    ...list,
    renderRow: (key: string, _swipe: RowSwipe) => {
      const row = rowOf(key);
      if (row === null) return null;
      if (row.type === "shelf") return <PutAwayHeading pane={pane} of={row.of} />;
      const { type: _type, onPress, ...message } = row;
      return (
        <ActivityRow
          // The list reuses its rows, and a picture remembers that it could not load.
          key={key}
          pane={pane}
          {...message}
          onPress={() => {
            impactHaptic();
            onPress();
          }}
        />
      );
    },
  };
}
