import { useAtomValue } from "@effect/atom-react";
import { isProjectListBeside } from "@t3tools/client-runtime/project-list";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { useEffect, useMemo } from "react";

import { useIsFocused } from "../../lib/screenState.ts";
import { getTabSplitController, useOptionalSplitView } from "../../navigation/splitView.ts";
import type { DetailRoutes } from "../../routes.ts";
import {
  isSameThread,
  openProjectList,
  projectListAtom,
  startWithConversation as closeProjectList,
  useProjectListHost,
} from "../../state/projectList.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { useMainChatProject } from "./useTopicProjects.ts";

/** The page whose sheet with the list gave way to what the list led to. */
let coveredSheetOf: string | null = null;

/** The sheet over this page shows its list again when the user comes back from there. */
export const resumeProjectListSheet = (routeKey: string) => {
  coveredSheetOf = routeKey;
};

/** Call where the user picks a chat, other than in a list: it starts with its conversation. */
export function startWithConversation() {
  coveredSheetOf = null;
  // The page of the picked chat may be open already, with the column once asked for.
  if (appAtomRegistry.get(projectListAtom).isOpen) getTabSplitController("Chats")?.hideInspector();
  closeProjectList();
}

/** The list of a project for a chat: null where it has none. `toggle` is its button in the bar. */
export function useChatProjectList(
  chat: ScopedThreadRef,
  { hasColumn, isInColumn }: { readonly hasColumn: boolean; readonly isInColumn: boolean },
) {
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const split = useOptionalSplitView();
  const isFocused = useIsFocused();
  const host = useProjectListHost(chat);
  const isMainChat = useMainChatProject(chat) !== null;
  const hasList = useMainChatProject(host) !== null;
  const isOpen = useAtomValue(projectListAtom, (list) => isProjectListBeside(list, chat));
  const { key: routeKey } = useRoute();
  // Beside the chats it stays open by itself.
  useEffect(() => {
    if (!isFocused || !hasList || hasColumn || coveredSheetOf !== routeKey) return;
    coveredSheetOf = null;
    navigation.push("ThreadAgents", chat);
  }, [chat, hasColumn, hasList, isFocused, navigation, routeKey]);
  const isInspectorVisible = split?.isInspectorVisible === true;
  const hideInspector = split?.hideInspector;
  // Held while equal: the chat's bar and its timeline take it.
  return useMemo(() => {
    if (!hasList) return null;
    return {
      isOpen,
      toggle: (openColumn: () => void) => {
        const isOwn = !isMainChat || isSameThread(host, chat);
        if (!isOwn) closeProjectList();
        if (!hasColumn) {
          navigation.push("ThreadAgents", chat);
          return;
        }
        if (isOwn && isInColumn && isInspectorVisible) {
          hideInspector?.();
          return;
        }
        openProjectList(isOwn ? host : chat, chat);
        openColumn();
      },
    };
  }, [
    chat,
    hasColumn,
    hasList,
    hideInspector,
    host,
    isInColumn,
    isInspectorVisible,
    isMainChat,
    isOpen,
    navigation,
  ]);
}
