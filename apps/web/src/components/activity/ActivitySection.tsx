import {
  type ActivityItem,
  hasNewMention,
  isActivityUnread,
  NEW_ACTIVITY_READING,
  newActivity,
  newestOf,
  waitsForUser,
  withOpened,
  withRead,
} from "@t3tools/client-runtime/activity";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { notificationsLabel, waitingCountText } from "@t3tools/client-runtime/home-sections";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Schema from "effect/Schema";
import { T, useGT, useMessages } from "gt-react";
import { CheckCheckIcon } from "lucide-react";
import { type PointerEvent, type ReactNode, useEffect, useRef, useState } from "react";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useClientSettings } from "../../hooks/useSettings";
import { observeIntersection } from "../../lib/observeIntersection";
import { registerActivityMenu } from "../../lib/sidebarActivity";
import { readLocalApi } from "../../localApi";
import { useConnectedEnvironmentIds } from "../../state/environments";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useUiStateStore } from "../../uiStateStore";
import { ListEnd } from "../chat/ListEnd";
import {
  SidebarPutAwayAction,
  SidebarPutAwayHeading,
  SidebarSectionAction,
} from "../sidebar/SidebarSectionTitle";
import { BEFORE_NEXT_SECTION, SidebarStickyTitle } from "../sidebar/SidebarStickyTitle";
import { SidebarGroup, useSidebarVisibility } from "../ui/sidebar";
import { ActivityRow } from "./ActivityRow";
import { useActivity, useSeeActivity, useWithoutLookedAt } from "./useActivity";
import { useActivityActions } from "./useActivityActions";
import { useOpenedActivity } from "./useOpenedActivity";
import { useOpenActivity } from "./useOpenActivity";

const now = () => new Date().toISOString();

/** Long enough that the user did not only scroll past. */
const LOOK_MS = 1_000;

const MENTIONS_LOOKED_KEY = "t3code:sidebar:activity-mentions-looked:v1";

/** How many rows before the last one more are read, so that the next one is always there. */
const READ_AHEAD = 3;

/** Runs once the row has been in sight for a moment. */
function watchLook(row: HTMLElement, onLooked: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = observeIntersection(
    row,
    ({ isIntersecting }) => {
      clearTimeout(timer);
      if (isIntersecting) timer = setTimeout(onLooked, LOOK_MS);
    },
    { root: row.closest("[data-slot=scroll-area-viewport]"), threshold: 0.6 },
  );
  return () => {
    clearTimeout(timer);
    stop();
  };
}

/** What agents have for the user, newest first, like Slack's Activity. */
export function ActivitySection(props: {
  /** How many more sections there are after this one. */
  readonly titlesBelow: 1 | 2;
  /** The chat on screen. */
  readonly chatRef: ScopedThreadRef | null;
  /** The user opened a message, which takes the page. */
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const isCollapsed = useUiStateStore((store) => store.sidebarActivityCollapsed);
  const setCollapsed = useUiStateStore((store) => store.setSidebarActivityCollapsed);
  const isSidebarVisible = useSidebarVisibility();
  const [mentionsLookedAt, setMentionsLookedAt] = useLocalStorage(
    MENTIONS_LOOKED_KEY,
    "",
    Schema.String,
  );
  const wantsPutAway = useUiStateStore((store) => store.sidebarShowsPutAway);
  const setShowsPutAway = useUiStateStore((store) => store.setSidebarShowsPutAway);
  const activity = useActivity(wantsPutAway && !isCollapsed);
  const { projects, visits, now: clock, snoozed, settled } = activity;
  const openChat = props.chatRef === null ? null : scopedThreadKey(props.chatRef);
  const items = useWithoutLookedAt(activity.items, openChat);
  const { settledCount, hasMore, showMore } = activity;
  const hasPutAway = snoozed.length + settledCount > 0;
  const showsPutAway = wantsPutAway && hasPutAway && !isCollapsed;
  const space = useHeldSpace();
  const connected = useConnectedEnvironmentIds();
  const openInChat = useOpenActivity();
  const visit = useAtomCommand(threadEnvironment.visit, { reportFailure: false });
  const [reading, setReading] = useState(NEW_ACTIVITY_READING);

  // The dot goes once the newest row has been in sight for a moment.
  const newest = newestOf(items)?.key;
  const [looked, setLooked] = useState<string | undefined>();
  const hasLooked = newest !== undefined && looked === newest;
  const onLooked = () => {
    setLooked(newest);
    setMentionsLookedAt(now());
  };
  useSeeActivity(activity, hasLooked && isSidebarVisible);
  const hasNew =
    !hasLooked &&
    (newActivity(projects, visits, clock).length > 0 ||
      hasNewMention(items, visits, mentionsLookedAt));

  const byKey = new Map(projects.map((project) => [project.key, project]));
  const placeOf = (item: ActivityItem) => item.group ?? item.chat ?? byKey.get(item.project);
  const unread = items.filter((item) => isActivityUnread(item, reading, visits));
  const unreadKeys = new Set(unread.map(({ key }) => key));
  const waiting = items.filter(waitsForUser).length;
  const visitChat = (item: ActivityItem, visitedAt: string) => {
    const chatRef = placeOf(item)?.chatRef;
    if (chatRef === undefined) return;
    const { environmentId, threadId } = chatRef;
    void visit({ environmentId, input: { threadId, visitedAt } });
  };
  const markAllRead = () => {
    const visitedAt = now();
    setReading(withRead(reading, unread));
    for (const item of new Map(unread.map((item) => [item.project, item])).values()) {
      visitChat(item, visitedAt);
    }
  };
  const { openItem, open, leave, isDone } = useOpenedActivity({
    items,
    snoozed,
    openChat,
    show: (item) => {
      const place = placeOf(item);
      if (place === undefined) return;
      const openedAt = now();
      setReading((before) => withOpened(before, item, visits, openedAt));
      // The chat itself counts a visit up to its last change, and one that was snoozed comes back
      // later than that.
      if (unreadKeys.has(item.key)) visitChat(item, openedAt);
      if (hasMore && items.indexOf(item) >= items.length - READ_AHEAD) showMore();
      openInChat(item, place);
    },
    // What they left in the chats they were in then counts as read.
    onElsewhere: () => setReading(NEW_ACTIVITY_READING),
  });
  const { act, menuOf } = useActivityActions(
    useClientSettings((store) => store.timestampFormat),
    leave,
  );
  const menuOfRow = (row: string | null) => {
    const all = [...items, ...snoozed, ...settled];
    const listed =
      (row === null ? undefined : all.find(({ key }) => key === row)) ??
      all.find(({ id }) => id === openItem?.id);
    // It is in none of the open lists once it is settled.
    const item = listed ?? (openItem && { ...openItem, state: "settled" as const });
    const place = item && placeOf(item);
    if (!item || !place) return null;
    return menuOf(item, place, isDone(item));
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- offers the open message to the keyboard and the command palette, which are outside this list
  useEffect(() => registerActivityMenu(menuOfRow));
  const openMenu = async (item: ActivityItem, position: { x: number; y: number }) => {
    const place = placeOf(item);
    const menu = place && menuOf(item, place);
    const picked = menu && (await readLocalApi()?.contextMenu.show(menu.items, position, "mouse"));
    if (menu && picked) await menu.run(picked);
  };
  if (projects.length + items.length === 0 && !hasPutAway) return null;
  const isEmpty = items.length === 0 && !showsPutAway;
  const rowOf = (item: ActivityItem) => {
    const place = placeOf(item);
    if (place === undefined) return null;
    return (
      <ActivityRow
        key={item.key}
        item={item}
        place={place}
        isUnread={unreadKeys.has(item.key)}
        isOpen={openItem?.key === item.key}
        isOffline={!connected.includes(place.chatRef.environmentId)}
        now={clock}
        rowRef={
          item.key === newest && !hasLooked
            ? (row) => (row ? watchLook(row, onLooked) : undefined)
            : undefined
        }
        onOpen={() => {
          open(item);
          props.onOpen();
        }}
        onAct={(action) => {
          if (items.length === 1) space.hold();
          void act(item, place, action);
        }}
        onOpenMenu={(position) => void openMenu(item, position)}
      />
    );
  };
  return (
    <>
      <SidebarStickyTitle
        section="notifications"
        titlesBelow={props.titlesBelow}
        isCollapsed={isCollapsed}
        isEmpty={isEmpty}
        count={waitingCountText(waiting)}
        label={notificationsLabel(waiting, hasNew, m)}
        setCollapsed={(collapses) => {
          setCollapsed(collapses);
          if (collapses) setShowsPutAway(false);
        }}
        action={
          <>
            {unread.length === 0 || isCollapsed || showsPutAway ? null : (
              <SidebarSectionAction
                label={gt`Mark all as read`}
                icon={<CheckCheckIcon />}
                onClick={markAllRead}
              />
            )}
            {hasPutAway ? (
              <SidebarPutAwayAction
                isShown={showsPutAway}
                backLabel={gt`Back to notifications`}
                onToggle={() => {
                  setCollapsed(false);
                  setShowsPutAway(!showsPutAway);
                }}
              />
            ) : null}
          </>
        }
      >
        <T>Notifications</T>
        {hasNew ? (
          <span
            aria-hidden
            className="ms-1.5 inline-block size-1.5 -translate-y-px rounded-full bg-info"
          />
        ) : null}
      </SidebarStickyTitle>
      {isEmpty ? (
        <span data-activity-empty="" tabIndex={-1} className="sr-only">
          <T>Nothing new</T>
        </span>
      ) : null}
      {isCollapsed || (isEmpty && !hasMore && space.height === null) ? null : (
        <SidebarGroup className="-mt-(--sidebar-content-inset)">
          {showsPutAway ? (
            <>
              <PutAway name={gt({ context: "sidebar section" })`Snoozed`}>
                {snoozed.map(rowOf)}
              </PutAway>
              <PutAway name={gt({ context: "sidebar section" })`Settled`}>
                {settled.map(rowOf)}
              </PutAway>
              {activity.hasMoreSettled ? (
                <ListEnd
                  key={settled.length}
                  margin={BEFORE_NEXT_SECTION}
                  onNear={activity.showMoreSettled}
                />
              ) : null}
            </>
          ) : (
            <>
              <ul
                ref={space.ref}
                style={{ minHeight: space.height ?? undefined }}
                onPointerLeave={space.release}
                className="flex flex-col gap-px"
              >
                {items.map(rowOf)}
              </ul>
              {hasMore ? (
                <ListEnd key={items.length} margin={BEFORE_NEXT_SECTION} onNear={showMore} />
              ) : null}
            </>
          )}
        </SidebarGroup>
      )}
    </>
  );
}

/** Snoozed or settled ones, under their name. */
function PutAway(props: { readonly name: string; readonly children: ReadonlyArray<ReactNode> }) {
  if (props.children.length === 0) return null;
  return (
    <section aria-label={props.name}>
      <SidebarPutAwayHeading>{props.name}</SidebarPutAwayHeading>
      <ul className="flex flex-col gap-px">{props.children}</ul>
    </section>
  );
}

/** Longer than a second click takes that was meant for the row that is gone. */
const HOLD_MS = 1_500;

/**
 * Keeps the space of the last row once it is settled with the pointer on it. What is below would
 * otherwise come up under the pointer, and take the next click.
 */
function useHeldSpace() {
  const ref = useRef<HTMLUListElement>(null);
  const [height, setHeight] = useState<number | null>(null);
  return {
    ref,
    height,
    hold: () => {
      if (ref.current?.matches(":hover") !== true) return;
      setHeight(ref.current.offsetHeight);
      setTimeout(() => setHeight(null), HOLD_MS);
    },
    release: (event: PointerEvent) => {
      // A finger leaves with every tap.
      if (event.pointerType === "mouse") setHeight(null);
    },
  };
}
