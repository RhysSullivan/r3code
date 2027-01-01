import { use } from "react";

import { NativePrimaryColumnContext } from "../../native/v5-workspace-context";
import { openThreadsDot } from "@t3tools/client-runtime/state/thread-list";
import { useThreadListNow } from "../threads/use-thread-list-now";
import { HomeScreen, type HomeScreenProps } from "./HomeScreen";
import { HomeSectionsContext, useHomeSections } from "./sidebar/useHomeSections";

/**
 * Everything on Home in one list, the way the desktop's sidebar has it, for a window with room
 * for the open chat beside it.
 */
export function HomeSidebar(props: Omit<HomeScreenProps, "sections">) {
  const { onOpenThread, threads } = props;
  const sections = useHomeSections({
    isVisible: props.visible && props.searchQuery.trim() === "",
    openChatKey: use(NativePrimaryColumnContext)?.selectedThreadKey ?? null,
    onOpenChat: ({ environmentId, threadId }) =>
      onOpenThread({ environmentId: String(environmentId), threadId: String(threadId) }),
    threadsDot: openThreadsDot(threads, useThreadListNow(threads)),
    onNewThread: props.onStartNewTask,
  });
  return (
    <HomeSectionsContext value={sections}>
      <HomeScreen {...props} sections={sections} />
    </HomeSectionsContext>
  );
}
