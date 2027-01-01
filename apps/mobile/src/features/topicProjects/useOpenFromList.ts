import { StackActions, useNavigation } from "@react-navigation/native";
import type { SubagentThreadTarget } from "@t3tools/client-runtime/state/thread-subagents";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Haptics from "expo-haptics";
import { use, useRef } from "react";

import { rootStackState } from "../../lib/root-stack-reset";
import { useAdaptiveWorkspaceLayout } from "../layout/adaptive-workspace-context";
import { workspaceRoutesOf } from "../layout/workspace-overlay-routes";
import { InspectorSheetContext } from "../layout/workspace-inspector-sheet";
import { linkedThreadRouteParams } from "../threads/linkedThreadRoute";
import { changeProjectList, isSameThread } from "./projectList";

/**
 * Opens chats from a project's list so that the list stays: beside the chat where the window has a
 * column for it, else one step back.
 */
export function useOpenFromList(hostRef: ScopedThreadRef, isInspector: boolean) {
  const navigation = useNavigation();
  const closeInspectorSheet = use(InspectorSheetContext);
  const { coverInspector } = useAdaptiveWorkspaceLayout();
  const isBeside = isInspector && closeInspectorSheet === null;
  /** A message that turns out to be gone sends the user on after the sheet closed. */
  const left = useRef(false);

  const pages = () => {
    const state = rootStackState(navigation);
    return state === undefined
      ? []
      : workspaceRoutesOf(state.routes.slice(0, state.index + 1)).workspace;
  };
  const shows = (page: ReturnType<typeof pages>[number] | undefined, ref: ScopedThreadRef) =>
    page?.name === "Thread" && isSameThread(page.params as ScopedThreadRef | undefined, ref);

  /** Leaves what the list led to before, so going back always ends at its project's chat. */
  const turnTo = (ref: ScopedThreadRef) => {
    const [below, top] = [pages().at(-2), pages().at(-1)];
    if (shows(top, ref)) return;
    if (shows(below, ref)) {
      navigation.dispatch(StackActions.pop());
      return;
    }
    const isFirst = shows(top, hostRef);
    if (isFirst && top !== undefined) coverInspector(top.key);
    navigation.dispatch((isFirst ? StackActions.push : StackActions.replace)("Thread", { ...ref }));
  };

  /** Shows a chat, then runs `then` with the key of its page. */
  const openChat = (
    { environmentId, threadId }: ScopedThreadRef,
    then: (view: string | undefined) => void = () => undefined,
  ) => {
    void Haptics.selectionAsync();
    const ref = { environmentId, threadId };
    const arrive = (go: () => void) => {
      changeProjectList({
        host: hostRef,
        thread: isSameThread(hostRef, ref) ? undefined : ref,
      });
      go();
      then(pages().at(-1)?.key);
    };
    if (closeInspectorSheet !== null && !left.current) {
      closeInspectorSheet(
        () => {
          left.current = true;
          arrive(() => navigation.dispatch(StackActions.push("Thread", ref)));
        },
        { returns: true },
      );
      return;
    }
    if (!isInspector) navigation.goBack();
    arrive(() => turnTo(ref));
  };

  const openThread = (target: SubagentThreadTarget, title: string | null = null) => {
    if (target.linked === undefined) {
      openChat(target);
      return;
    }
    // Only readable through another machine, which is a sheet over the chat.
    void Haptics.selectionAsync();
    const params = linkedThreadRouteParams(target, target.linked, title);
    const open = () => navigation.dispatch(StackActions.push("LinkedThread", params));
    if (closeInspectorSheet !== null) closeInspectorSheet(open, { returns: true });
    else open();
  };
  return { openThread, openChat, isBeside };
}
