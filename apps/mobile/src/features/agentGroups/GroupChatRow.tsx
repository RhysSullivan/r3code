import type { ListedAgentGroup } from "@t3tools/client-runtime/agent-groups";
import { useGT } from "gt-react-native";
import { Pressable, View } from "react-native";

import { RelativeTime } from "../../components/RelativeTime";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";

/** One group chat in the thread list: its name and its last word, shaped like Activity's rows. */
export function GroupChatRow(props: {
  readonly pane: "screen" | "sidebar";
  readonly group: ListedAgentGroup;
  /** An agent wrote to the user in it, and they have not opened it since. */
  readonly isMentioned: boolean;
  /** Its chat is beside the list. */
  readonly isOpen: boolean;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  const { group, isMentioned, isOpen } = props;
  const { lastPost } = group;
  const closed = gt({ context: "a group chat that is over" })`Closed`;
  const line = group.closed
    ? [closed, group.outcome].filter(Boolean).join(" · ")
    : lastPost === undefined
      ? group.purpose
      : `${lastPost.from}: ${lastPost.text}`;
  return (
    <Pressable
      testID={`group-chat:${group.threadId}`}
      accessibilityRole="button"
      accessibilityLabel={[
        isMentioned ? gt`Mentioned you` : null,
        group.name,
        group.private ? gt`Private` : null,
        line,
      ]
        .filter(Boolean)
        .join(", ")}
      accessibilityState={{ selected: isOpen }}
      onPress={props.onPress}
      className={cn(
        "gap-0.5 rounded-xl py-2.5 pl-4 pr-3 active:opacity-60",
        props.pane === "screen" && "mx-2",
        isOpen && "bg-thread-selected",
      )}
    >
      {isMentioned ? (
        <View className="absolute left-1 top-4.5 size-2 rounded-full bg-primary" />
      ) : null}
      <View className="flex-row items-center gap-1.5">
        {group.private ? (
          <SymbolView
            name="lock"
            size={13}
            tintColorClassName="accent-foreground-muted"
            type="monochrome"
          />
        ) : null}
        <Text
          numberOfLines={1}
          className={cn(
            "min-w-0 flex-1 text-base",
            isMentioned && "font-t3-bold",
            group.closed && !isMentioned ? "text-foreground-muted" : "text-foreground",
          )}
        >
          {group.name}
        </Text>
        <Text className="shrink-0 text-sm tabular-nums text-foreground-muted">
          <RelativeTime timestamp={group.lastPostAt} />
        </Text>
      </View>
      <Text
        numberOfLines={1}
        className={cn("text-sm", isMentioned ? "text-foreground" : "text-foreground-muted")}
      >
        {line}
      </Text>
    </Pressable>
  );
}
