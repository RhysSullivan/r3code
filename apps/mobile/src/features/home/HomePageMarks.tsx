import { useAtomSet, useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import { useEffect } from "react";

import { environmentThreadShells } from "../../state/threads";
import { useActivityNews } from "../activity/useActivity";
import { mentionedGroupsAtom } from "../agentGroups/agentGroupsApi";
import { openHomePageAtom } from "../layout/workspace/homePage";
import {
  type HomePage,
  isHomePage,
  type NavigationTab,
} from "../layout/workspace/navigation-tab-order";
import { openThreadsDot } from "@t3tools/client-runtime/state/thread-list";
import { useThreadListNow } from "../threads/use-thread-list-now";
import {
  useThreadsBesideProjects,
  useTopicProjectChangesRefresh,
  useTopicProjectsRefresh,
} from "../topicProjects/useTopicProjects";

/** As text, so that the bar draws again only when a mark comes or goes. */
const marksAtom = Atom.make("").pipe(Atom.keepAlive, Atom.withLabel("mobile:home-page-marks"));

/** The sections with something new in them, or something that waits for the user. */
export function useNavigationTabMarks(): (tab: NavigationTab | "settings") => boolean {
  const marks = useAtomValue(marksAtom).split(",");
  return (tab) => marks.includes(tab);
}

/** Follows every page of Home, the ones that have not been opened too. Put it beside the bar. */
export function HomePageMarks(props: { readonly selectedTab: NavigationTab }) {
  const { selectedTab } = props;
  const setMarks = useAtomSet(marksAtom);
  const setOpenPage = useAtomSet(openHomePageAtom);
  useTopicProjectsRefresh(true);
  useTopicProjectChangesRefresh();
  const threads = useThreadsBesideProjects(
    useAtomValue(environmentThreadShells.quietThreadShellsAtom),
  );
  const threadsDot = openThreadsDot(threads, useThreadListNow(threads));
  const isMarked: Record<Exclude<HomePage, "projects">, boolean> = {
    notifications: useActivityNews(),
    groupChats: useAtomValue(mentionedGroupsAtom) !== "",
    // That one works is neither new nor waiting.
    threads: threadsDot !== null && threadsDot !== "working",
  };
  const marks = Object.entries(isMarked)
    .flatMap(([page, isOn]) => (isOn ? [page] : []))
    .join(",");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands the marks to the bar, which would draw every page again if it followed them itself
  useEffect(() => setMarks(marks), [marks, setMarks]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells a sidebar that stands above the navigator which page is open in it
  useEffect(() => {
    if (isHomePage(selectedTab)) setOpenPage(selectedTab);
  }, [selectedTab, setOpenPage]);
  return null;
}
