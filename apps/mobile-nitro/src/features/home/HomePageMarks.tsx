import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { openThreadsDot } from "@t3tools/client-runtime/state/thread-list";
import * as Atom from "effect/reactivity/Atom";
import { useEffect } from "react";

import type { HomePage, NavigationTab } from "../../navigation/navigationTabs.ts";
import { useThreadListNow } from "../../state/threadList.ts";
import { environmentThreadShells } from "../../state/threads.ts";
import { useActivityNews } from "../activity/useActivityNews.ts";
import { useGroupChatNews } from "../agentGroups/useGroupChatRows.tsx";
import {
  useThreadsBesideProjects,
  useTopicProjectChangesRefresh,
  useTopicProjectsRefresh,
} from "../topicProjects/useTopicProjects.ts";

/** As text, so that the bar draws again only when a mark comes or goes. */
const marksAtom = Atom.make("").pipe(Atom.keepAlive, Atom.withLabel("nitro:home-page-marks"));

/** The sections with something new in them, or something that waits for the user. */
export function useNavigationTabMarks(): (tab: NavigationTab) => boolean {
  const marks = useAtomValue(marksAtom).split(",");
  return (tab) => marks.includes(tab);
}

/** Follows every page of Home, the ones that have not been opened too. Put it beside the bar. */
export function HomePageMarks() {
  const setMarks = useAtomSet(marksAtom);
  useTopicProjectsRefresh(true);
  useTopicProjectChangesRefresh();
  const threads = useThreadsBesideProjects(
    useAtomValue(environmentThreadShells.quietThreadShellsAtom),
  );
  const threadsDot = openThreadsDot(threads, useThreadListNow(threads));
  const isMarked: Record<Exclude<HomePage, "projects">, boolean> = {
    notifications: useActivityNews(),
    groupChats: useGroupChatNews(),
    // That one works is neither new nor waiting.
    threads: threadsDot !== null && threadsDot !== "working",
  };
  const marks = Object.entries(isMarked)
    .flatMap(([page, isOn]) => (isOn ? [page] : []))
    .join(",");
  // Hands the marks to the bar, which would draw every page again if it followed them itself.
  useEffect(() => setMarks(marks), [marks, setMarks]);
  return null;
}
