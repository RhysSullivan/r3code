import { useAtomValue } from "@effect/atom-react";
import { openThreadsDot } from "@t3tools/client-runtime/state/thread-list";

import { useThreadListNow } from "../../state/threadList.ts";
import { environmentThreadShells } from "../../state/threads.ts";
import { useThreadsBesideProjects } from "../topicProjects/useTopicProjects.ts";
import type { HomeChats } from "./HomeRouteScreen.tsx";
import { HomeScreen } from "./HomeScreen.tsx";
import { HomeSectionsContext, useHomeSections } from "./sidebar/useHomeSections.tsx";

/**
 * Everything on Home in one list, the way the desktop's sidebar has it, for a window with room
 * for the open chat beside it.
 */
export function HomeSidebar(props: HomeChats & { readonly isVisible: boolean }) {
  const { isVisible, ...chats } = props;
  const threads = useThreadsBesideProjects(
    useAtomValue(environmentThreadShells.quietThreadShellsAtom),
  );
  const sections = useHomeSections({
    ...chats,
    isVisible,
    threadsDot: openThreadsDot(threads, useThreadListNow(threads)),
  });
  return (
    <HomeSectionsContext value={sections}>
      <HomeScreen query="" visible={isVisible} sections={sections} />
    </HomeSectionsContext>
  );
}
