import { useAtomValue } from "@effect/atom-react";
import {
  type HomeSection,
  lowerSectionTitle,
  newSectionLabel,
  notificationsLabel,
  threadsDotLabel,
  waitingCountText,
} from "@t3tools/client-runtime/home-sections";
import { lowerSectionRows } from "@t3tools/client-runtime/home-section-items";
import type { ProjectFolderDot } from "@t3tools/client-runtime/state/thread-list";
import type { ActivityItem } from "@t3tools/client-runtime/activity";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg } from "gt-i18n";
import { createContext, use, useMemo, useState } from "react";
import { View } from "nitro-ui-renderer";
import { SECTION_TITLE_HEIGHT } from "@t3tools/client-runtime/home-section-places";

import { useMessages } from "../../../i18n/messages.ts";
import { foldedHomeSectionsAtom, foldHomeSection } from "../../../state/homeSections.ts";
import { useBottomInset } from "../../../ui/bottomInsets.ts";
import { useTheme } from "../../../ui/theme.ts";
import { useNotificationRows } from "../../activity/useNotificationRows.tsx";
import { useGroupChatRows } from "../../agentGroups/useGroupChatRows.tsx";
import { useProjectRows } from "../../topicProjects/useProjectRows.tsx";
import type { HomePageRow } from "../HomePageList.tsx";
import { useNavigationTabMarks } from "../HomePageMarks.tsx";
import { type PutAway, ThreadsPutAwayContext } from "../PutAway.tsx";
import { startNewThread } from "../startNewThread.ts";
import { FOLDER_DOT_COLOR } from "../ThreadListParts.tsx";
import { SectionAction, SectionTitle } from "./SectionTitle.tsx";
import { SIDEBAR_FOOTER_HEIGHT, SidebarFooter } from "./SidebarFooter.tsx";

/** The sections that the thread list does not draw itself. */
export type RowSection = Exclude<HomeSection, "threads">;

/** Between the sidebar's edges and what a section draws. Threads bring their own. */
export const SIDEBAR_EDGES = { paddingLeft: 8, paddingRight: 8 } as const;

/** What the sidebar shows around its threads. */
export type HomeSections = ReturnType<typeof useHomeSections>;

/** For the rows of the list, so that only these draw again when something in them changes. */
export const HomeSectionsContext = createContext<HomeSections | null>(null);

/** Folds a section, or goes to it where its title is out of sight. */
export const ToggleSectionContext = createContext<(section: HomeSection) => void>(() => undefined);

/** The same rows as long as their keys and types are, so that the list hears only of others. */
function useSameRows(rows: ReadonlyArray<HomePageRow> | null): ReadonlyArray<HomePageRow> | null {
  const text = JSON.stringify(rows?.map(({ key, type }) => ({ key, type })) ?? null);
  return useMemo(() => JSON.parse(text) as ReadonlyArray<HomePageRow> | null, [text]);
}

export function useHomeSections(input: {
  /** On screen, without search results in its place. */
  readonly isVisible: boolean;
  /** The list row of the open chat, or null beside none. */
  readonly selectedThreadKey: string | null;
  /** The chat beside the list. */
  readonly openChatKey: string | null;
  readonly onOpenThread: (chat: ScopedThreadRef) => void;
  readonly onOpenChat: (chat: ScopedThreadRef) => void;
  readonly onOpenRun: (run: NonNullable<ActivityItem["run"]>) => void;
  readonly threadsDot: ProjectFolderDot | null;
}) {
  const { isVisible, openChatKey, onOpenChat } = input;
  const folded = useAtomValue(foldedHomeSectionsAtom);
  const [showsNewest, setShowsNewest] = useState(false);
  const bottomInset = useBottomInset() + SIDEBAR_FOOTER_HEIGHT;
  const projects = useProjectRows({
    pane: "sidebar",
    isVisible,
    selectedThreadKey: input.selectedThreadKey,
    onOpenThread: input.onOpenThread,
    bottomInset,
  });
  const notifications = useNotificationRows({
    pane: "sidebar",
    isVisible,
    isNewestShown: showsNewest,
    isFolded: folded.includes("notifications"),
    openChatKey,
    onOpenChat,
    onOpenRun: input.onOpenRun,
  });
  const groupChats = useGroupChatRows({ pane: "sidebar", openChatKey, onOpenChat });
  const { putAway } = notifications;
  const lower = lowerSectionRows({ notifications, groupChats });
  const projectRows = useSameRows(projects.rows);
  const notificationRows = useSameRows(lower.notifications);
  const groupChatRows = useSameRows(lower.groupChats);
  return {
    folded,
    fold: (section: HomeSection, folds: boolean) => {
      if (section === "notifications" && folds) putAway?.show(false);
      foldHomeSection(section, folds);
    },
    setShowsNewest,
    projects,
    notifications,
    groupChats,
    rows: useMemo(
      () => ({
        projects: projectRows,
        notifications: notificationRows,
        groupChats: groupChatRows,
      }),
      [projectRows, notificationRows, groupChatRows],
    ),
    threadsDot: input.threadsDot,
  };
}

/** The title of a section, in the list or as its copy at the lower edge. */
export function HomeSectionTitle(props: {
  readonly section: HomeSection;
  readonly isInList: boolean;
}) {
  const m = useMessages();
  const theme = useTheme();
  const isMarked = useNavigationTabMarks();
  const sections = use(HomeSectionsContext);
  const threadsPutAway = use(ThreadsPutAwayContext);
  const toggle = use(ToggleSectionContext);
  if (sections === null) return null;
  const { section } = props;
  const { projects, notifications, threadsDot } = sections;
  const isFolded = sections.folded.includes(section);
  const shared = { expanded: !isFolded, onToggle: () => toggle(section) };
  const putAwayAction = (putAway: PutAway | null, backLabel: string) =>
    putAway === null ? null : (
      <SectionAction
        icon="clock.arrow.circlepath"
        label={putAway.isShown ? backLabel : m(msg("Snoozed and settled"))}
        selected={putAway.isShown}
        onPress={() => {
          if (isFolded) sections.fold(section, false);
          putAway.show(!putAway.isShown);
        }}
      />
    );
  switch (section) {
    case "projects":
      return (
        <SectionTitle
          {...shared}
          action={
            projects.newProject === null ? null : (
              <SectionAction label={m(msg("New project"))} onPress={projects.newProject} />
            )
          }
        >
          {m(msg({ context: "thread list section, topics that group threads" })`Projects`)}
        </SectionTitle>
      );
    case "notifications": {
      const { putAway, markAllRead, rows, waitingCount } = notifications;
      return (
        <SectionTitle
          {...shared}
          expanded={rows.length === 0 && !isFolded ? undefined : !isFolded}
          count={{
            text: waitingCountText(waitingCount),
            label: notificationsLabel(waitingCount, isMarked(section), m),
          }}
          dot={
            isMarked(section) ? { color: theme.primary, label: newSectionLabel(section, m) } : null
          }
          action={
            props.isInList ? (
              <>
                {markAllRead === null || isFolded ? null : (
                  <SectionAction
                    icon="checkmark"
                    label={m(msg("Mark all as read"))}
                    onPress={markAllRead}
                  />
                )}
                {putAwayAction(putAway, m(msg("Back to notifications")))}
              </>
            ) : null
          }
        >
          {lowerSectionTitle(section, m)}
        </SectionTitle>
      );
    }
    case "threads": {
      return (
        <SectionTitle
          {...shared}
          dot={
            threadsDot === null
              ? null
              : {
                  color: FOLDER_DOT_COLOR[threadsDot](theme),
                  label: threadsDotLabel(threadsDot, m),
                }
          }
          action={
            <>
              {props.isInList ? putAwayAction(threadsPutAway, m(msg("Back to threads"))) : null}
              <SectionAction label={m(msg("New thread"))} onPress={startNewThread} />
            </>
          }
        >
          {lowerSectionTitle(section, m)}
        </SectionTitle>
      );
    }
    case "groupChats":
      return (
        <SectionTitle
          {...shared}
          dot={
            isMarked(section) ? { color: theme.primary, label: newSectionLabel(section, m) } : null
          }
        >
          {lowerSectionTitle(section, m)}
        </SectionTitle>
      );
  }
}

/** A row of a section, drawn by what lists it. */
export function SectionRow(props: { readonly section: RowSection; readonly rowKey: string }) {
  const sections = use(HomeSectionsContext);
  return sections?.[props.section].renderRow(props.rowKey, SIDEBAR_SWIPE) ?? null;
}
const SIDEBAR_SWIPE = { fullSwipeWidth: undefined };

/**
 * What stands on the list at its lower edge: the titles of the sections further down, which lead
 * there, above the pages that are no part of Home.
 */
export function SidebarEdge(props: { readonly below: ReadonlyArray<HomeSection> }) {
  const theme = useTheme();
  const bottomInset = useBottomInset();
  return (
    <>
      {props.below.length === 0 ? null : (
        <View
          layout={{
            position: "absolute",
            left: 0,
            right: 0,
            bottom: SIDEBAR_FOOTER_HEIGHT + bottomInset,
            height: props.below.length * SECTION_TITLE_HEIGHT,
            ...SIDEBAR_EDGES,
          }}
          style={{ background: theme.drawer }}
        >
          {props.below.map((section) => (
            <HomeSectionTitle key={section} section={section} isInList={false} />
          ))}
        </View>
      )}
      <SidebarFooter />
    </>
  );
}
