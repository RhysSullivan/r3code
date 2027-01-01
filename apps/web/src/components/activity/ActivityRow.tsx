import type { ActivityAction, ActivityItem, ActivityPlace } from "@t3tools/client-runtime/activity";
import { activityTitle } from "@t3tools/client-runtime/activity-title";
import { T, useGT, useMessages } from "gt-react";
import { ReplyIcon } from "lucide-react";
import { type Ref, useState } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { textDirection } from "../../textDirection";
import { formatChatTimestampTooltip, formatDayAwareTimestamp } from "../../timestampFormat";
import { SidebarRowAction } from "../sidebar/SidebarRowAction";
import { RelativeTimeLabel } from "../sidebar/SidebarThreadRow";
import { SnoozeMenuButton } from "../sidebar/SnoozeMenuButton";
import { snoozeWakeLabel } from "../Sidebar.snooze";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { TopicProjectIcon } from "../topicProjects/TopicProjectIcon";
import { ActivityPicture } from "./ActivityPicture";
import { NeedMark } from "./NeedMark";

/**
 * The buttons take the end of the title's first line. The rest moves down, and what no longer fits
 * is cut, so that the row stays as high as it was.
 */
function keepHeight(row: HTMLElement) {
  const title = row.querySelector<HTMLElement>("[data-activity-title]");
  const room = title?.querySelector<HTMLElement>("[data-activity-room]");
  if (!title || !room) return;
  title.style.removeProperty("--lines");
  room.style.display = "none";
  const { height } = title.getBoundingClientRect();
  room.style.display = "";
  const lines = Math.round(height / Number.parseFloat(getComputedStyle(title).lineHeight));
  title.style.setProperty("--lines", String(lines));
}

/**
 * One message: what it says in one line, with where it is from and when below it, and what it shows.
 * A click opens it in its chat.
 */
export function ActivityRow(props: {
  readonly item: ActivityItem;
  /** Its project or group chat. */
  readonly place: ActivityPlace;
  readonly isUnread: boolean;
  /** It is the one last opened, and its chat is on screen. */
  readonly isOpen: boolean;
  readonly isOffline: boolean;
  /** The time, for when a snoozed one comes back. */
  readonly now: string;
  readonly rowRef?: Ref<HTMLLIElement> | undefined;
  readonly onOpen: () => void;
  readonly onAct: (action: ActivityAction) => void;
  readonly onOpenMenu: (position: { readonly x: number; readonly y: number }) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { item, place, isUnread, isOpen } = props;
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const row = `activity:${item.key}`;
  const canAct = item.targets !== null;
  const isActive = item.state === "active";
  const name = props.isOffline ? gt`${{ project: place.name }} (offline)` : place.name;
  const time =
    item.until === null ? (
      <SharedTooltipTrigger
        render={<time dateTime={item.at} />}
        label={formatChatTimestampTooltip(item.at, "locale", m)}
      >
        {isActive && item.wokeAt !== undefined ? (
          gt`Snoozed until ${{ time: formatDayAwareTimestamp(item.wokeAt, timestampFormat, undefined, undefined, m) }}`
        ) : (
          <RelativeTimeLabel timestamp={item.at} />
        )}
      </SharedTooltipTrigger>
    ) : (
      snoozeWakeLabel(item.until, { now: props.now }, m)
    );
  const title = activityTitle(item, m);
  const need = item.state === "settled" ? undefined : item.needs;
  /** Where the buttons come up, on the first line. */
  const room = canAct ? (
    <span
      aria-hidden
      data-activity-room=""
      className={cn(
        "float-right hidden h-5 group-any-hover/sidebar-row:block group-has-[[data-activity-actions]_:focus-visible]/sidebar-row:block group-has-[[data-activity-picture]]/sidebar-row:hidden!",
        isActive ? "w-13" : "w-6.5",
        isMenuOpen && "block",
      )}
    />
  ) : null;
  return (
    <li
      ref={props.rowRef}
      className="group/sidebar-row relative [contain-intrinsic-size:auto_4.5rem] [content-visibility:auto]"
      onPointerEnter={(event) => keepHeight(event.currentTarget)}
      onFocus={(event) => keepHeight(event.currentTarget)}
      onContextMenu={(event) => {
        if (!canAct) return;
        event.preventDefault();
        props.onOpenMenu({ x: event.clientX, y: event.clientY });
      }}
    >
      <button
        type="button"
        data-activity={item.key}
        data-sidebar-row={row}
        data-unread={isUnread ? "" : undefined}
        aria-current={isOpen ? "page" : undefined}
        onClick={props.onOpen}
        className={cn(
          "relative flex w-full cursor-pointer items-start gap-2 rounded-(--control-radius) py-2 ps-4 pe-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
          isOpen ? "bg-sidebar-row-active" : "group-any-hover/sidebar-row:bg-sidebar-row-hover",
        )}
      >
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          {item.reply === undefined ? null : (
            <span className="flex h-4 min-w-0 items-center text-xs text-muted-foreground">
              <ReplyIcon aria-hidden className="me-1 size-3 shrink-0" />
              <span className="sr-only">
                <T>You wrote:</T>{" "}
              </span>
              <span dir={textDirection(item.reply)} className="truncate">
                {item.reply}
              </span>
              {room}
            </span>
          )}
          <span className="relative">
            {isUnread ? (
              <span
                role="img"
                aria-label={gt`Unread`}
                className="absolute -start-2.5 top-2.5 size-1.5 -translate-y-1/2 rounded-full bg-info"
              />
            ) : null}
            <span
              data-activity-title=""
              dir={textDirection(title)}
              className={cn(
                "line-clamp-(--lines) text-sm [--lines:4] leading-5 wrap-anywhere",
                isUnread
                  ? "font-medium text-foreground"
                  : isActive
                    ? "text-foreground/80"
                    : "text-muted-foreground",
              )}
            >
              {item.reply === undefined ? room : null}
              {title}
            </span>
          </span>
          {item.preview === undefined ? null : (
            <span
              dir={textDirection(item.preview)}
              className="truncate text-xs text-muted-foreground"
            >
              {item.preview}
            </span>
          )}
          <span className="flex h-4 min-w-0 items-center text-xs text-muted-foreground tabular-nums">
            {need === undefined ? null : <NeedMark need={need} className="me-1.5" />}
            {place.icon === undefined ? null : (
              <TopicProjectIcon icon={place.icon} className="me-1 size-3" />
            )}
            <span dir={textDirection(place.name)} className="truncate">
              {name}
            </span>
            <span aria-hidden className="whitespace-pre">
              {" · "}
            </span>
            <span className="shrink-0">{time}</span>
          </span>
        </span>
        <span
          className={cn(
            "contents",
            canAct &&
              "group-any-hover/sidebar-row:invisible group-has-[[data-activity-actions]_:focus-visible]/sidebar-row:invisible",
            isMenuOpen && "invisible",
          )}
        >
          <ActivityPicture chatRef={place.chatRef} item={item} />
        </span>
      </button>
      {canAct ? (
        <span
          data-activity-actions=""
          className={cn(
            "pointer-events-none absolute end-1 top-2 flex h-5 items-stretch opacity-0 has-[:focus-visible]:pointer-events-auto has-[:focus-visible]:opacity-100 group-any-hover/sidebar-row:pointer-events-auto group-any-hover/sidebar-row:opacity-100",
            isMenuOpen && "pointer-events-auto opacity-100",
          )}
        >
          {item.state === "active" ? (
            <>
              <SnoozeMenuButton
                label={gt`Snooze notification`}
                open={isMenuOpen}
                onOpenChange={setIsMenuOpen}
                onSnooze={({ snoozedUntil }) =>
                  props.onAct({ type: "snooze", until: snoozedUntil })
                }
                timestampFormat={timestampFormat}
                environmentId={place.chatRef.environmentId}
                onDismissWoke={null}
              />
              <SidebarRowAction
                action="settle"
                row={row}
                label={gt`Settle notification`}
                onClick={() => props.onAct({ type: "settle" })}
              />
            </>
          ) : item.state === "snoozed" ? (
            <SidebarRowAction
              action="wake"
              row={row}
              label={gt`Wake notification now`}
              onClick={() => props.onAct({ type: "wake" })}
            />
          ) : (
            <SidebarRowAction
              action="unsettle"
              row={row}
              label={gt`Un-settle notification`}
              onClick={() => props.onAct({ type: "unsettle" })}
            />
          )}
        </span>
      ) : null}
    </li>
  );
}
