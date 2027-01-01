import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { lowerSectionRows, type SectionItem } from "@t3tools/client-runtime/home-section-items";
import {
  type HomeSection,
  type LowerHomeSection,
  lowerSectionTitle,
  newSectionLabel,
  notificationsLabel,
  threadsDotLabel,
  waitingCountText,
  withFoldedHomeSection,
} from "@t3tools/client-runtime/home-sections";
import type { ProjectFolderDot } from "@t3tools/client-runtime/state/thread-list";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT, useMessages } from "gt-react-native";
import { createContext, type ReactNode, use, useState } from "react";

import { mobilePreferencesAtom, saveMobilePreferences } from "../../../state/preferences";
import { useAtomCommand } from "../../../state/use-atom-command";
import type { RowSwipe } from "../../activity/ActivityRow";
import { useNotificationRows } from "../../activity/useNotificationRows";
import { useGroupChatRows } from "../../agentGroups/useGroupChatRows";
import { STATUS_DOT_CLASS_NAME } from "../../threads/thread-list-items";
import { useNavigationTabMarks } from "../HomePageMarks";
import { type PutAway, ThreadsPutAwayContext } from "../PutAway";
import { SectionAction, SectionTitle } from "./SectionTitle";

const NONE_FOLDED: ReadonlyArray<HomeSection> = [];

/** What the sidebar shows around its threads, which the thread list draws itself. */
export type HomeSections = ReturnType<typeof useHomeSections>;

/** For the rows of the list, so that only these draw again when something in them changes. */
export const HomeSectionsContext = createContext<HomeSections | null>(null);

export function useHomeSections(input: {
  /** On screen, without search results in its place. */
  readonly isVisible: boolean;
  /** The chat beside the list. */
  readonly openChatKey: string | null;
  readonly onOpenChat: (chat: ScopedThreadRef) => void;
  readonly threadsDot: ProjectFolderDot | null;
  readonly onNewThread: () => void;
}) {
  const navigation = useNavigation();
  const { isVisible, openChatKey, onOpenChat } = input;
  const folded = useAtomValue(mobilePreferencesAtom, (preferences) =>
    AsyncResult.isSuccess(preferences)
      ? (preferences.value.foldedHomeSections ?? NONE_FOLDED)
      : NONE_FOLDED,
  );
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const [showsNewest, setShowsNewest] = useState(false);
  const notifications = useNotificationRows({
    pane: "sidebar",
    isVisible,
    isNewestShown: showsNewest,
    isFolded: folded.includes("notifications"),
    openChatKey,
    onOpenChat,
    onOpenRun: ({ environmentId, id }) =>
      navigation.navigate("WorkflowRun", { environmentId, runId: id }),
  });
  const groupChats = useGroupChatRows({ pane: "sidebar", openChatKey, onOpenChat });
  const { putAway } = notifications;
  return {
    folded,
    fold: (section: HomeSection, folds: boolean) => {
      if (section === "notifications" && folds) putAway?.show(false);
      void savePreferences({
        transform: ({ foldedHomeSections = [] }) => ({
          foldedHomeSections: withFoldedHomeSection(foldedHomeSections, section, folds),
        }),
      });
    },
    setShowsNewest,
    notifications,
    groupChats,
    rows: lowerSectionRows({ notifications, groupChats }),
    threadsDot: input.threadsDot,
    onNewThread: input.onNewThread,
  };
}

/** The title of a section, in the list or as its copy at the lower edge. */
export function LowerSectionTitle(props: {
  readonly section: LowerHomeSection;
  readonly isInList: boolean;
  readonly onToggle: (section: LowerHomeSection) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const isMarked = useNavigationTabMarks();
  const sections = use(HomeSectionsContext);
  const threadsPutAway = use(ThreadsPutAwayContext);
  if (sections === null) return null;
  const { section } = props;
  const { notifications, threadsDot } = sections;
  const isFolded = sections.folded.includes(section);
  const shared = { expanded: !isFolded, onToggle: () => props.onToggle(section) };
  const putAwayAction = (putAway: PutAway | null, backLabel: string, testID: string) =>
    putAway === null ? null : (
      <SectionAction
        icon="clock.arrow.circlepath"
        label={putAway.isShown ? backLabel : gt`Snoozed and settled`}
        selected={putAway.isShown}
        testID={testID}
        onPress={() => {
          if (isFolded) sections.fold(section, false);
          putAway.show(!putAway.isShown);
        }}
      />
    );
  switch (section) {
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
            isMarked(section)
              ? { className: "bg-primary", label: newSectionLabel(section, m) }
              : null
          }
          action={
            props.isInList ? (
              <>
                {markAllRead === null || isFolded ? null : (
                  <SectionAction
                    icon="checkmark"
                    label={gt`Mark all as read`}
                    testID="notifications-read"
                    onPress={markAllRead}
                  />
                )}
                {putAwayAction(putAway, gt`Back to notifications`, "notifications-put-away")}
              </>
            ) : null
          }
        >
          {lowerSectionTitle(section, m)}
        </SectionTitle>
      );
    }
    case "threads":
      return (
        <SectionTitle
          {...shared}
          dot={
            threadsDot === null
              ? null
              : {
                  className: STATUS_DOT_CLASS_NAME[threadsDot],
                  label: threadsDotLabel(threadsDot, m),
                }
          }
          action={
            <>
              {props.isInList
                ? putAwayAction(threadsPutAway, gt`Back to threads`, "threads-put-away")
                : null}
              <SectionAction
                label={gt`New thread`}
                testID="threads-new"
                onPress={sections.onNewThread}
              />
            </>
          }
        >
          {lowerSectionTitle(section, m)}
        </SectionTitle>
      );
    case "groupChats":
      return (
        <SectionTitle
          {...shared}
          dot={
            isMarked(section)
              ? { className: "bg-primary", label: newSectionLabel(section, m) }
              : null
          }
        >
          {lowerSectionTitle(section, m)}
        </SectionTitle>
      );
  }
}

/** One of the items around the threads. */
export function SectionListRow(props: {
  readonly item: SectionItem;
  readonly swipe: RowSwipe;
  readonly onToggle: (section: LowerHomeSection) => void;
  /** Stands under the title of Threads while there are none. */
  readonly noThreads: ReactNode;
}) {
  const sections = use(HomeSectionsContext);
  const { item } = props;
  if (sections === null) return null;
  switch (item.type) {
    case "section-title":
      return <LowerSectionTitle section={item.section} isInList onToggle={props.onToggle} />;
    case "section-no-threads":
      return props.noThreads;
    case "section-row":
      return sections[item.section].renderRow(item.row.key, props.swipe);
  }
}
