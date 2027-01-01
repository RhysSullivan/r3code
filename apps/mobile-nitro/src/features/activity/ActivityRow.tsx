import type { ActivityAction, ActivityItem, ActivityPlace } from "@t3tools/client-runtime/activity";
import { activityTitle, needDescription } from "@t3tools/client-runtime/activity-title";
import {
  pickSnoozePreset,
  resolveSnoozePresets,
  type SnoozePreset,
  snoozeWakeLabel,
} from "@t3tools/client-runtime/state/thread-settled";
import type { SnoozePresetSetting } from "@t3tools/contracts/settings";
import { formatMessageTimestamp } from "@t3tools/shared/messageTimestamp";
import { msg } from "gt-i18n";
import { useRef } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { ContextMenu, type MenuEntry } from "../../ui/ContextMenu.tsx";
import { TABULAR_FONT } from "../../ui/fonts.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { RelativeTimeText } from "../../ui/RelativeTimeText.tsx";
import { type SwipeActionSpec, SwipeActions } from "../../ui/SwipeActions.tsx";
import { useTheme } from "../../ui/theme.ts";
import { rem, useTextRoles } from "../../ui/typography.ts";
import { chooseCustomSnooze } from "../home/threadListActions.ts";
import { TopicProjectIcon } from "../topicProjects/TopicProjectIcon.tsx";
import { ActivityPicture } from "./ActivityPicture.tsx";
import { NeedMark } from "./NeedMark.tsx";

const ROW_LAYOUT = {
  flexDirection: "row",
  alignItems: "flex-start",
  gap: rem(0.75),
  paddingTop: rem(0.625),
  paddingBottom: rem(0.625),
  paddingLeft: rem(1),
  paddingRight: rem(0.75),
} as const;
const SCREEN_MARGIN = { marginLeft: rem(0.5), marginRight: rem(0.5) } as const;
const WORDS_LAYOUT = { flex: 1, minWidth: 0, gap: rem(0.125) } as const;
const REPLY_LAYOUT = { flexDirection: "row", alignItems: "center", gap: rem(0.25) } as const;
const GROW_LAYOUT = { flex: 1, minWidth: 0 } as const;
const SHRINK_LAYOUT = { flexShrink: 1 } as const;
const KEEP_LAYOUT = { flexShrink: 0 } as const;
const DOT_LAYOUT = { ...KEEP_LAYOUT, marginLeft: rem(0.25), marginRight: rem(0.25) } as const;
const PLACE_LAYOUT = { flexDirection: "row", alignItems: "center" } as const;
const NEED_LAYOUT = { ...KEEP_LAYOUT, marginRight: rem(0.375) } as const;
const PLACE_ICON_LAYOUT = { marginRight: rem(0.25) } as const;
const UNREAD_SIZE = rem(0.5);
/** Beside the first line of the title. */
const UNREAD_LAYOUT = {
  position: "absolute",
  left: rem(-0.75),
  top: rem(0.5),
  width: UNREAD_SIZE,
  height: UNREAD_SIZE,
} as const;
const CORNER_RADIUS = rem(0.75);

/**
 * One message: what it says in one line, with where it is from and when below it, and what it shows.
 * A tap opens it in its chat. It can be swiped and held like a thread, to snooze or settle it.
 */
export function ActivityRow(props: {
  readonly pane: "screen" | "sidebar";
  readonly item: ActivityItem;
  /** Its project or group chat. */
  readonly place: ActivityPlace;
  readonly isUnread: boolean;
  /** It is the one last opened, with its chat beside the list. */
  readonly isOpen: boolean;
  readonly isOffline: boolean;
  /** The time, for when a snoozed one comes back. */
  readonly now: string;
  readonly snoozePresets: ReadonlyArray<SnoozePresetSetting> | undefined;
  readonly onPress: () => void;
  /** Resolves false when nothing changed in the end, so that the row slides back. */
  readonly onAct: (action: ActivityAction) => Promise<boolean>;
}) {
  const m = useMessages();
  const theme = useTheme();
  const textSize = useTextRoles();
  const { pane, item, place, isUnread, isOpen, onAct } = props;
  /** What the open menu offers, whose times stay as they were shown. */
  const shownPresets = useRef<ReadonlyArray<SnoozePreset>>([]);
  const small = { fontSize: textSize("footnote"), color: theme.muted };
  const smallLine = { ...small, numberOfLines: 1, iosRenderer: "core-text" } as const;
  const bodySize = textSize("body");
  const isActive = item.state === "active";
  const title = activityTitle(item, m);
  const need = item.state === "settled" ? undefined : item.needs;
  const name = props.isOffline ? m(msg`${{ project: place.name }} (offline)`) : place.name;
  const time =
    item.until !== null
      ? snoozeWakeLabel(item.until, { now: props.now }, m)
      : isActive && item.wokeAt !== undefined
        ? m(msg`Snoozed until ${{ time: formatMessageTimestamp(item.wokeAt) }}`)
        : null;
  const margin = pane === "screen" ? SCREEN_MARGIN : {};
  const row = (
    <Pressable
      onPress={props.onPress}
      accessibilityTitle={[
        isUnread ? m(msg("Unread")) : null,
        need === undefined ? null : needDescription(need, m),
        title,
        item.reply === undefined ? null : m(msg`You wrote: ${{ reply: item.reply }}`),
        name,
      ]
        .filter(Boolean)
        .join(", ")}
      layout={ROW_LAYOUT}
      style={{
        cornerRadius: CORNER_RADIUS,
        ...(isOpen ? { background: theme.threadSelected } : {}),
      }}
    >
      <View layout={WORDS_LAYOUT}>
        {item.reply === undefined ? null : (
          <View layout={REPLY_LAYOUT}>
            <Icon name="arrowshape.turn.up.left" size={13} color={theme.iconMuted} />
            <Text {...smallLine} layout={GROW_LAYOUT}>
              {item.reply}
            </Text>
          </View>
        )}
        <View>
          {isUnread ? (
            <View
              layout={UNREAD_LAYOUT}
              style={{ background: theme.primary, cornerRadius: UNREAD_SIZE / 2 }}
            />
          ) : null}
          <Text
            fontSize={bodySize}
            lineHeight={Math.round((bodySize * 23) / 16)}
            fontWeight={isUnread ? "bold" : "regular"}
            color={isUnread || isActive ? theme.foreground : theme.muted}
            numberOfLines={4}
            iosRenderer="label"
          >
            {title}
          </Text>
        </View>
        {item.preview === undefined ? null : <Text {...smallLine}>{item.preview}</Text>}
        <View layout={PLACE_LAYOUT}>
          {need === undefined ? null : (
            <View layout={NEED_LAYOUT}>
              <NeedMark need={need} />
            </View>
          )}
          {place.icon === undefined ? null : (
            <View layout={PLACE_ICON_LAYOUT}>
              <TopicProjectIcon icon={place.icon} size={13} color={theme.iconMuted} />
            </View>
          )}
          <Text {...smallLine} layout={SHRINK_LAYOUT}>
            {name}
          </Text>
          <Text {...smallLine} layout={DOT_LAYOUT}>
            ·
          </Text>
          {time === null ? (
            <RelativeTimeText
              {...smallLine}
              font={TABULAR_FONT}
              timestamp={item.at}
              layout={KEEP_LAYOUT}
            />
          ) : (
            <Text {...smallLine} font={TABULAR_FONT} layout={KEEP_LAYOUT}>
              {time}
            </Text>
          )}
        </View>
      </View>
      <ActivityPicture chatRef={place.chatRef} item={item} />
    </Pressable>
  );
  if (item.targets === null) return <View layout={margin}>{row}</View>;

  const presetSettings = props.snoozePresets ? { presets: props.snoozePresets } : {};
  const snoozeEntries = (): MenuEntry[] => {
    shownPresets.current = resolveSnoozePresets(new Date(), presetSettings, m);
    return [
      ...shownPresets.current.map(({ id, label, whenLabel }) => ({
        id: `snooze:${id}`,
        title: label,
        subtitle: whenLabel,
      })),
      { id: "snooze:custom", title: m(msg({ context: "custom snooze time" })`Custom…`) },
    ];
  };
  const run = async (id: string): Promise<boolean> => {
    if (id === "settle" || id === "unsettle" || id === "wake") return onAct({ type: id });
    if (id === "snooze:custom") {
      const until = await chooseCustomSnooze();
      return until !== undefined && onAct({ type: "snooze", until });
    }
    const picked = pickSnoozePreset({
      shown: shownPresets.current,
      id: id.slice("snooze:".length),
      now: new Date(),
      ...presetSettings,
      resolve: m,
    });
    return picked !== undefined && onAct({ type: "snooze", until: picked.snoozedUntil });
  };
  const settle =
    item.state === "settled"
      ? {
          id: "unsettle",
          systemImage: "arrow.uturn.backward",
          title: m(msg({ context: "verb, thread action" })`Un-settle`),
        }
      : {
          id: "settle",
          systemImage: "checkmark",
          title: m(msg({ context: "verb, thread action" })`Settle`),
        };
  const wake = {
    id: "wake",
    systemImage: "clock",
    title: m(msg({ context: "verb, thread action" })`Wake`),
  };
  const snooze = {
    id: "snooze",
    systemImage: "clock",
    title: m(msg({ context: "verb, thread action" })`Snooze`),
  };
  const primary = item.state === "snoozed" ? wake : settle;
  const swipeActions = (): SwipeActionSpec[] => [
    { ...primary, accessibilityLabel: `${primary.title}, ${title}`, tone: "primary" },
    ...(isActive
      ? [
          {
            ...snooze,
            accessibilityLabel: `${snooze.title}, ${title}`,
            tone: "secondary" as const,
            fullSwipe: "none" as const,
            menu: { title: m(msg("Snooze until")), items: snoozeEntries() },
          },
        ]
      : []),
  ];
  return (
    <SwipeActions
      actions={swipeActions}
      resetKey={`${item.key}:${item.state}`}
      background={isOpen ? theme.threadSelected : pane === "sidebar" ? theme.drawer : theme.screen}
      layout={margin}
      style={{ cornerRadius: CORNER_RADIUS }}
      onAction={run}
    >
      <ContextMenu
        items={() => [
          settle,
          item.state === "snoozed" ? wake : { ...snooze, children: snoozeEntries() },
        ]}
        onSelect={(id) => void run(id)}
      >
        {row}
      </ContextMenu>
    </SwipeActions>
  );
}
