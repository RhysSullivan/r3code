import type { LegendListRef } from "@legendapp/list/react-native";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { type RefObject, useEffect } from "react";
import { AppState } from "react-native";
import type { SharedValue } from "react-native-reanimated";

import { appAtomRegistry } from "../../state/atom-registry";
import { environmentThreadShells } from "../../state/threads";
import { messagesInFront, observeSeenMessages } from "@t3tools/client-runtime/thread-viewport";
import { onUserTouch, reportSeen, wasTouchWithin } from "../agent-awareness/userPresence";

/** Tells the chat's machine which of its messages the user has in front of them. */
export function useSeenMessages(options: {
  readonly listRef: RefObject<LegendListRef | null>;
  readonly dataKey: string;
  readonly threadRef: ScopedThreadRef;
  /** Rows are placed below it. */
  readonly headerSize: RefObject<number>;
  readonly coveredTop: number;
  readonly coveredBottom: SharedValue<number>;
  /** Not while another page is in front, or its rows are still placed. */
  readonly isShown: boolean;
}) {
  const { listRef, dataKey, headerSize, coveredTop, coveredBottom, isShown } = options;
  const { environmentId, threadId } = options.threadRef;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for touches, to read then what the native list has in view
  useEffect(() => {
    if (!isShown) return;
    const ref = { environmentId, threadId };
    return observeSeenMessages({
      onUserTouch,
      wasTouchWithin,
      inFront: () => {
        const state = listRef.current?.getState();
        if (AppState.currentState !== "active" || state?.dataKey !== dataKey) return [];
        return messagesInFront(state, {
          header: headerSize.current,
          top: coveredTop,
          bottom: coveredBottom.get(),
        });
      },
      card: () =>
        appAtomRegistry.get(environmentThreadShells.quietThreadShellAtom(ref))?.source
          .pendingRuntimeRequest?.id,
      onSeen: (ids) => reportSeen(ref, ids),
    });
  }, [listRef, dataKey, headerSize, environmentId, threadId, coveredTop, coveredBottom, isShown]);
}
