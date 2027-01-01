import type { ActivityAction, ActivityItem, ActivityPlace } from "@t3tools/client-runtime/activity";
import { activityTitle, needDescription } from "@t3tools/client-runtime/activity-title";
import {
  pickSnoozePreset,
  resolveSnoozePresets,
  snoozeWakeLabel,
} from "@t3tools/client-runtime/state/thread-settled";
import type { SnoozePresetSetting } from "@t3tools/contracts/settings";
import type { MenuAction } from "@react-native-menu/menu";
import { useGT, useMessages } from "gt-react-native";
import { type ComponentProps, useState } from "react";
import { Pressable, useWindowDimensions, View } from "react-native";
import type { SwipeableMethods } from "react-native-gesture-handler/ReanimatedSwipeable";

import { RelativeTime } from "../../components/RelativeTime";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { Menu } from "../../components/ui/Menu";
import { cn } from "../../lib/cn";
import { type ThreadSwipeAccessibility, ThreadSwipeable } from "../home/thread-swipe-actions";
import { CustomSnoozeSheet } from "../threads/CustomSnoozeSheet";
import { useThreadListRowSwipeBackground } from "../threads/thread-list-items";
import { useMessageTimeFormatter } from "../threads/useMessageTimeFormatter";
import { TopicProjectIcon } from "../topicProjects/TopicProjectIcon";
import { ActivityPicture } from "./ActivityPicture";
import { NeedMark } from "./NeedMark";

/** How a list lets one of its rows be swiped at a time, and not while it scrolls. */
export interface RowSwipe {
  readonly fullSwipeWidth: number | undefined;
  readonly simultaneousGesture: ComponentProps<typeof ThreadSwipeable>["simultaneousWith"];
  readonly onWillOpen: (methods: SwipeableMethods) => void;
  readonly onClose: (methods: SwipeableMethods) => void;
}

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
  readonly swipe: RowSwipe;
  readonly onPress: () => void;
  readonly onAct: (action: ActivityAction) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { width: windowWidth } = useWindowDimensions();
  const swipeBackgroundColor = useThreadListRowSwipeBackground(props.pane, props.isOpen);
  const [isPickingTime, setIsPickingTime] = useState(false);
  const { item, place, isUnread, isOpen, onAct } = props;
  const formatTime = useMessageTimeFormatter();
  const name = props.isOffline ? gt`${{ project: place.name }} (offline)` : place.name;
  const isActive = item.state === "active";
  const time =
    item.until === null ? (
      isActive && item.wokeAt !== undefined ? (
        gt`Snoozed until ${{ time: formatTime(item.wokeAt) }}`
      ) : (
        <RelativeTime timestamp={item.at} />
      )
    ) : (
      snoozeWakeLabel(item.until, { now: props.now }, m)
    );
  const title = activityTitle(item, m);
  const need = item.state === "settled" ? undefined : item.needs;
  const row = (accessibility?: ThreadSwipeAccessibility) => (
    <Pressable
      {...accessibility}
      testID={`activity:${item.key}`}
      accessibilityRole="button"
      accessibilityLabel={[
        isUnread ? gt`Unread` : null,
        need === undefined ? null : needDescription(need, m),
        title,
        item.reply === undefined ? null : gt`You wrote: ${{ reply: item.reply }}`,
        name,
      ]
        .filter(Boolean)
        .join(", ")}
      accessibilityState={{ selected: isOpen }}
      onPress={props.onPress}
      className={cn(
        "flex-row items-start gap-3 rounded-xl py-2.5 pl-4 pr-3 active:opacity-60",
        props.pane === "screen" && "mx-2",
        isOpen && "bg-thread-selected",
      )}
    >
      <View className="min-w-0 flex-1 gap-0.5">
        {item.reply === undefined ? null : (
          <View className="flex-row items-center gap-1">
            <SymbolView
              name="arrowshape.turn.up.left"
              size={13}
              tintColorClassName="accent-icon-muted"
              type="monochrome"
            />
            <Text numberOfLines={1} className="min-w-0 flex-1 text-sm text-foreground-muted">
              {item.reply}
            </Text>
          </View>
        )}
        <View>
          {isUnread ? (
            <View className="absolute -left-3 top-2 size-2 rounded-full bg-primary" />
          ) : null}
          <Text
            numberOfLines={4}
            className={cn(
              "text-base",
              isUnread
                ? "font-t3-bold text-foreground"
                : isActive
                  ? "text-foreground"
                  : "text-foreground-muted",
            )}
          >
            {title}
          </Text>
        </View>
        {item.preview === undefined ? null : (
          <Text numberOfLines={1} className="text-sm text-foreground-muted">
            {item.preview}
          </Text>
        )}
        <View className="flex-row items-center">
          {need === undefined ? null : (
            <View className="mr-1.5">
              <NeedMark need={need} />
            </View>
          )}
          {place.icon === undefined ? null : (
            <View className="mr-1">
              <TopicProjectIcon
                icon={place.icon}
                size={13}
                tintColorClassName="accent-icon-muted"
              />
            </View>
          )}
          <Text numberOfLines={1} className="shrink text-sm text-foreground-muted">
            {name}
          </Text>
          <Text className="shrink-0 text-sm tabular-nums text-foreground-muted">
            {" · "}
            {time}
          </Text>
        </View>
      </View>
      <ActivityPicture chatRef={place.chatRef} item={item} />
    </Pressable>
  );
  if (item.targets === null) return row();

  const presetSettings = props.snoozePresets ? { presets: props.snoozePresets } : {};
  const presets = () => resolveSnoozePresets(new Date(), presetSettings, m);
  const run = (id: string) => {
    if (id === "settle" || id === "unsettle" || id === "wake") {
      onAct({ type: id });
      return;
    }
    if (id === "snooze:custom") {
      setIsPickingTime(true);
      return;
    }
    const picked = pickSnoozePreset({
      shown: presets(),
      id: id.slice("snooze:".length),
      now: new Date(),
      ...presetSettings,
      resolve: m,
    });
    if (picked) onAct({ type: "snooze", until: picked.snoozedUntil });
  };
  const snoozeActions = (): MenuAction[] => [
    ...presets().map(({ id, label, whenLabel }) => ({
      id: `snooze:${id}`,
      title: label,
      subtitle: whenLabel,
    })),
    { id: "snooze:custom", title: gt({ context: "custom snooze time" })`Custom…` },
  ];
  const settle =
    item.state === "settled"
      ? {
          id: "unsettle",
          icon: "arrow.uturn.backward" as const,
          label: gt({ context: "verb, thread action" })`Un-settle`,
        }
      : {
          id: "settle",
          icon: "checkmark" as const,
          label: gt({ context: "verb, thread action" })`Settle`,
        };
  const wake = {
    id: "wake",
    icon: "clock" as const,
    label: gt({ context: "verb, thread action" })`Wake`,
  };
  const snoozeLabel = gt({ context: "verb, thread action" })`Snooze`;
  const primary = item.state === "snoozed" ? wake : settle;
  return (
    <View collapsable={false}>
      {isPickingTime ? (
        <CustomSnoozeSheet
          onClose={() => setIsPickingTime(false)}
          onSnooze={(until) => onAct({ type: "snooze", until })}
        />
      ) : null}
      <ThreadSwipeable
        threadKey={item.id}
        resetKey={`${item.key}:${item.state}`}
        threadTitle={title}
        backgroundColor={swipeBackgroundColor}
        enableTrackpadSwipe
        listAnimatesLayout
        fullSwipeAction="primary"
        fullSwipeWidth={props.swipe.fullSwipeWidth ?? windowWidth - 32}
        simultaneousWith={props.swipe.simultaneousGesture}
        onSwipeableWillOpen={props.swipe.onWillOpen}
        onSwipeableClose={props.swipe.onClose}
        onDelete={() => {}}
        primaryAction={{
          accessibilityLabel: `${primary.label}, ${title}`,
          icon: primary.icon,
          label: primary.label,
          onPress: () => run(primary.id),
        }}
        secondaryAction={
          item.state === "active"
            ? {
                accessibilityLabel: `${snoozeLabel}, ${title}`,
                icon: "clock",
                label: snoozeLabel,
                menu: {
                  actions: snoozeActions(),
                  onPressAction: ({ nativeEvent }) => run(nativeEvent.event),
                  title: gt`Snooze until`,
                },
                onPress: () =>
                  Dialog.choose(
                    gt`Snooze until`,
                    snoozeActions().map(({ id = "", title, subtitle }) => ({
                      text: [title, subtitle].filter(Boolean).join(" · "),
                      onPress: () => run(id),
                    })),
                  ),
              }
            : null
        }
      >
        {(_close, accessibility) => (
          <Menu
            {...accessibility}
            accessibilityLabel={title}
            shouldOpenOnLongPress
            onPressAction={({ nativeEvent }) => run(nativeEvent.event)}
            actions={[
              { id: settle.id, title: settle.label, image: settle.icon },
              item.state === "snoozed"
                ? { id: wake.id, title: wake.label, image: wake.icon }
                : {
                    id: "snooze",
                    title: snoozeLabel,
                    image: "clock",
                    subactions: snoozeActions(),
                  },
            ]}
          >
            {row(accessibility)}
          </Menu>
        )}
      </ThreadSwipeable>
    </View>
  );
}
