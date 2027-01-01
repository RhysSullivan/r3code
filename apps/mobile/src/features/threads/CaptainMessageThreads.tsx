import { useIsScreenShown } from "../../native/useIsScreenShown";
import { useAtomValue } from "@effect/atom-react";
import {
  captainMessageThreadStatusText,
  captainMessageThreadView,
  captainThreadEnterDelay,
  type CaptainMessageThread,
  type CaptainMessageThreadGroup,
  type CaptainMessageThreadStatus,
} from "@t3tools/client-runtime/state/captain-message-threads";
import { subagentThreadTarget } from "@t3tools/client-runtime/state/thread-subagents";
import { requestThreadMessageJump } from "@t3tools/client-runtime/thread-message-jump";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { StackActions, useNavigation } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";
import { createContext, use, useEffect, useState } from "react";
import { Animated as NativeAnimated, Pressable, useAnimatedValue, View } from "react-native";
import Animated, { FadeInDown, ReduceMotion } from "react-native-reanimated";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useAppActive, useReduceMotionEnabled } from "../../lib/appState";
import { cn } from "../../lib/cn";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { appAtomRegistry } from "../../state/atom-registry";
import { useQuietThreadShell } from "../../state/entities";
import { useLinkedThreadReach } from "../../state/linkedThread";
import { captainMessageThreadsAtom } from "../../state/threads";
import { useOpenThreadInspector } from "./thread-inspector-navigation";
import { useOpenLinkedThreadRead } from "./useOpenLinkedThread";

const DOTS = [0, 1, 2, 3] as const;
const DOT_STEP_MS = 220;
/** Steps in one round of the dots: one for each, then a rest. */
const DOT_STEPS = DOTS.length + 2;
/** What the device can tell of a chat's messages before the chat has loaded. Null once it has. */
export const OpenedMessageThreadsContext = createContext<ReadonlyMap<
  string,
  CaptainMessageThreadGroup
> | null>(null);

function WorkingDots() {
  const appIsActive = useAppActive();
  const reducedMotion = useReduceMotionEnabled();
  const screenIsFocused = useIsScreenShown();
  // Native and stepped, like the work log's shimmer: a thread can work for hours.
  const step = useAnimatedValue(0, { useNativeDriver: true });
  const moves = !reducedMotion && appIsActive && screenIsFocused;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- steps the native dots on a timer while they are on screen, and stops it on cleanup
  useEffect(() => {
    step.setValue(0);
    if (!moves) return;
    let current = 0;
    const timer = setInterval(() => {
      current = (current + 1) % DOT_STEPS;
      step.setValue(current);
    }, DOT_STEP_MS);
    return () => clearInterval(timer);
  }, [moves, step]);
  return (
    <View className="flex-row items-center gap-1" accessibilityElementsHidden>
      {DOTS.map((dot) => (
        <NativeAnimated.View
          key={dot}
          className="size-1 rounded-full bg-foreground-muted"
          style={{
            opacity: step.interpolate({
              inputRange: [dot, dot + 1, dot + 2],
              outputRange: [0.45, 1, 0.45],
              extrapolate: "clamp",
            }),
          }}
        />
      ))}
    </View>
  );
}

function ThreadStatus({ status }: { readonly status: CaptainMessageThreadStatus }) {
  const text = captainMessageThreadStatusText(status, useMessages());
  if (status === "working") return <WorkingDots />;
  if (status === "done") {
    return <SymbolView name="checkmark" size={11} tintColorClassName="accent-icon-subtle" />;
  }
  return (
    <Text
      className={cn(
        "shrink-0 text-xs",
        status === "failed" ? "text-adaptive-rose-600-400" : "text-foreground-muted",
      )}
    >
      {text}
    </Text>
  );
}

/**
 * Opens a captain's thread where it last wrote to it: beside its chat where there is room, else on
 * top of it, so Back returns.
 */
function useOpenMessageThread(
  captainRef: ScopedThreadRef,
  { target, messageId }: CaptainMessageThread,
) {
  const navigation = useNavigation();
  const openInspector = useOpenThreadInspector();
  const openLinkedRead = useOpenLinkedThreadRead();
  const reach = useLinkedThreadReach(captainRef.environmentId, [target]);
  return (title: string) => {
    const thread = subagentThreadTarget(
      target,
      captainRef.environmentId,
      reach.ownConnection,
      reach.isLinked,
    );
    if (thread === null) return;
    const { environmentId, threadId, linked } = thread;
    if (messageId !== null) {
      requestThreadMessageJump(scopedThreadKey(environmentId, threadId), messageId);
    }
    if (linked !== undefined) {
      openLinkedRead(thread, linked, title, { source: captainRef });
    } else if (!openInspector(captainRef, { type: "thread", environmentId, threadId })) {
      navigation.dispatch(StackActions.push("Thread", { environmentId, threadId }));
    }
  };
}

function MessageThreadRow(props: {
  readonly thread: CaptainMessageThread;
  readonly captainRef: ScopedThreadRef;
}) {
  const gt = useGT();
  const m = useMessages();
  const { thread, captainRef } = props;
  const { title: knownTitle, status } = captainMessageThreadView(
    thread,
    useQuietThreadShell(thread.ref),
  );
  const title = knownTitle ?? gt`Untitled thread`;
  const open = useOpenMessageThread(captainRef, thread);
  // Read once: a row scrolled out and back in, or moved to another message, must not start over.
  const [entering] = useState(() => {
    const delay = captainThreadEnterDelay(
      appAtomRegistry.get(captainMessageThreadsAtom(captainRef)),
      thread,
      Date.now(),
    );
    return delay === null
      ? undefined
      : FadeInDown.duration(180)
          .delay(Math.max(0, delay))
          .withInitialValues({ opacity: 0, transform: [{ translateY: 4 }] })
          .reduceMotion(ReduceMotion.System);
  });
  return (
    <Animated.View {...(entering === undefined ? {} : { entering })}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={
          status === null ? title : `${title}, ${captainMessageThreadStatusText(status, m)}`
        }
        onPress={() => open(title)}
        className="min-h-9 flex-row items-center gap-2 active:opacity-60"
      >
        <View className="size-3.5 -translate-y-1.5 rounded-bl-xl border-b border-l border-foreground/25" />
        <SymbolView name="bubble.left" size={14} tintColorClassName="accent-icon-muted" />
        <Text numberOfLines={1} className="min-w-0 shrink text-sm text-foreground-secondary">
          {title}
        </Text>
        {status === null ? null : <ThreadStatus status={status} />}
      </Pressable>
    </Animated.View>
  );
}

function MessageThreadList(props: {
  readonly captainRef: ScopedThreadRef;
  readonly group: CaptainMessageThreadGroup;
}) {
  const { captainRef, group } = props;
  return (
    <View className="mt-1">
      {group.threads.map((thread) => (
        <MessageThreadRow key={thread.key} thread={thread} captainRef={captainRef} />
      ))}
    </View>
  );
}

/** The threads one message of a captain put to work, right under it. Nothing in other chats. */
export function CaptainMessageThreads(props: {
  readonly captainRef: ScopedThreadRef;
  /** The message's `messageId`, or the turn item that sent it. */
  readonly anchor: string;
}) {
  const opened = use(OpenedMessageThreadsContext);
  const loaded = useAtomValue(captainMessageThreadsAtom(props.captainRef), ({ groups }) =>
    groups.get(props.anchor),
  );
  const group = opened === null ? loaded : opened.get(props.anchor);
  return group === undefined ? null : (
    <MessageThreadList captainRef={props.captainRef} group={group} />
  );
}
