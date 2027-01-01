import { StackActions, useNavigation } from "@react-navigation/native";
import type { SubagentThreadTarget } from "@t3tools/client-runtime/state/thread-subagents";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Haptics from "expo-haptics";
import { use } from "react";

import { InspectorSheetContext } from "../layout/workspace-inspector-sheet";
import { useOpenThreadInspector } from "./thread-inspector-navigation";
import { useOpenLinkedThreadRead } from "./useOpenLinkedThread";

/** Opens threads from the sheet or pane that lists what works for `target`, in its place. */
export function useOpenAgentThread(target: ScopedThreadRef, isInspector: boolean) {
  const navigation = useNavigation();
  const openInspector = useOpenThreadInspector();
  const openLinkedRead = useOpenLinkedThreadRead();
  const closeInspectorSheet = use(InspectorSheetContext);

  const openThread = (child: SubagentThreadTarget, title: string | null = null) => {
    void Haptics.selectionAsync();
    if (child.linked !== undefined) {
      if (closeInspectorSheet !== null) {
        closeInspectorSheet(() =>
          openLinkedRead(child, child.linked!, title, {
            source: target,
            replace: false,
            fromAgents: true,
          }),
        );
        return;
      }
      openLinkedRead(child, child.linked, title, {
        source: target,
        replace: !isInspector,
        fromAgents: true,
      });
      return;
    }
    if (
      closeInspectorSheet === null &&
      openInspector(target, {
        type: "thread",
        environmentId: child.environmentId,
        threadId: child.threadId,
        fromAgents: true,
      })
    ) {
      return;
    }
    if (closeInspectorSheet !== null) {
      closeInspectorSheet(() =>
        navigation.dispatch(
          StackActions.push("Thread", {
            environmentId: child.environmentId,
            threadId: child.threadId,
          }),
        ),
      );
      return;
    }
    // Replace a standalone leaf sheet so the child enters the stack cleanly; push if an inspector fell back mid-resize.
    navigation.dispatch(
      (isInspector ? StackActions.push : StackActions.replace)("Thread", {
        environmentId: child.environmentId,
        threadId: child.threadId,
      }),
    );
  };

  /**
   * Uncovers the chat the list belongs to, then runs `then`. A pane beside the chat stays. A
   * keyboard raised while the sheet still closes would come back with the next sheet.
   */
  const showChat = (then: () => void = () => undefined) => {
    void Haptics.selectionAsync();
    if (closeInspectorSheet !== null) {
      closeInspectorSheet(then);
      return;
    }
    if (!isInspector) navigation.goBack();
    then();
  };
  return { openThread, showChat };
}
