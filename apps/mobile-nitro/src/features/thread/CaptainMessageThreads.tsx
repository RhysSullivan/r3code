import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { requestThreadMessageJump } from "@t3tools/client-runtime/thread-message-jump";
import {
  captainMessageThreadStatusText,
  captainMessageThreadView,
  captainThreadEnterDelay,
  type CaptainMessageThread,
  type CaptainMessageThreadGroup,
  type CaptainMessageThreadStatus,
} from "@t3tools/client-runtime/state/captain-message-threads";
import {
  subagentThreadTarget,
  type SubagentThreadTarget,
} from "@t3tools/client-runtime/state/thread-subagents";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg } from "gt-i18n";
import { AnimationCurve, Text, View, type ViewRef } from "nitro-ui-renderer";
import { createContext, use, useLayoutEffect, useRef, useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { captainMessageThreadsAtom, environmentThreadShells } from "../../state/threads.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { colorWithAlpha, useTheme } from "../../ui/theme.ts";
import { WorkingDots } from "../../ui/WorkingDots.tsx";
import { useLinkedThreadReach } from "./ThreadAgentsScreen.tsx";

const ENTER_SECONDS = 0.18;
const ENTER_OFFSET = 4;
const ROW_LAYOUT = { minHeight: 36, flexDirection: "row", alignItems: "center", gap: 8 } as const;
const CONNECTOR_SIZE = 14;
// Borders go all around, so the connector is the bottom left quarter of a rounded box.
const CONNECTOR_CLIP = {
  width: CONNECTOR_SIZE,
  height: CONNECTOR_SIZE,
  overflow: "hidden",
} as const;
const CONNECTOR_BOX = {
  position: "absolute",
  left: 0,
  bottom: 0,
  width: CONNECTOR_SIZE * 2,
  height: CONNECTOR_SIZE * 2,
  borderWidth: 1,
} as const;

function ThreadStatus({ status }: { readonly status: CaptainMessageThreadStatus }) {
  const theme = useTheme();
  const m = useMessages();
  switch (status) {
    case "working":
      return <WorkingDots color={theme.muted} />;
    case "done":
      return <Icon name="checkmark" size={11} color={theme.iconSubtle} />;
    default:
      return (
        <Text
          fontSize={12}
          fontWeight="medium"
          color={status === "failed" ? theme.danger : theme.muted}
          numberOfLines={1}
          iosRenderer="label"
        >
          {captainMessageThreadStatusText(status, m)}
        </Text>
      );
  }
}

type OpenThread = (target: SubagentThreadTarget, title: string) => void;

function MessageThreadRow(props: {
  readonly thread: CaptainMessageThread;
  readonly captainRef: ScopedThreadRef;
  readonly onOpen: OpenThread;
}) {
  const theme = useTheme();
  const m = useMessages();
  const { thread, captainRef } = props;
  const shell = useAtomValue(environmentThreadShells.quietThreadShellAtom(thread.ref));
  const view = captainMessageThreadView(thread, shell);
  const title = view.title ?? m(msg("Untitled thread"));
  const reach = useLinkedThreadReach(captainRef.environmentId, [thread.target]);
  const rowRef = useRef<ViewRef | null>(null);
  // Read once: a row scrolled out and back in, or moved to another message, must not start over.
  const [enterDelay] = useState(() =>
    captainThreadEnterDelay(
      appAtomRegistry.get(captainMessageThreadsAtom(captainRef)),
      thread,
      Date.now(),
    ),
  );
  useLayoutEffect(() => {
    const row = rowRef.current;
    if (row === null || enterDelay === null) return;
    const rest = () => {
      row.opacity = 1;
      row.setTranslation(0, 0, 0);
    };
    row.opacity = 0;
    row.setTranslation(0, ENTER_OFFSET, 0);
    const enter = row.animate(ENTER_SECONDS, AnimationCurve.EaseOut, rest);
    enter.startAnimation(Math.max(0, enterDelay) / 1000);
    return () => {
      enter.stopAnimation(true);
      rest();
    };
  }, [enterDelay]);
  return (
    <View ref={rowRef}>
      <Pressable
        accessibilityTitle={
          view.status === null
            ? title
            : `${title}, ${captainMessageThreadStatusText(view.status, m)}`
        }
        onPress={() => {
          const target = subagentThreadTarget(
            thread.target,
            captainRef.environmentId,
            reach.ownConnection,
            reach.isLinked,
          );
          if (target === null) return;
          // It opens where the captain last wrote to it.
          if (thread.messageId !== null) {
            requestThreadMessageJump(scopedThreadKey(target), thread.messageId);
          }
          props.onOpen(target, title);
        }}
        layout={ROW_LAYOUT}
      >
        <View layout={CONNECTOR_CLIP} style={{ translateY: -6 }}>
          <View
            layout={CONNECTOR_BOX}
            style={{ borderColor: colorWithAlpha(theme.foreground, 0.25), cornerRadius: 12 }}
          />
        </View>
        <Icon name="bubble.left" size={14} color={theme.iconMuted} />
        <Text
          fontSize={14}
          color={theme.secondary}
          numberOfLines={1}
          iosRenderer="label"
          layout={{ flexShrink: 1, minWidth: 0 }}
        >
          {title}
        </Text>
        {view.status === null ? null : <ThreadStatus status={view.status} />}
      </Pressable>
    </View>
  );
}

function MessageThreadList(props: {
  readonly captainRef: ScopedThreadRef;
  readonly group: CaptainMessageThreadGroup;
  readonly inset: number;
  readonly onOpen: OpenThread;
}) {
  const { captainRef, group } = props;
  return (
    <View layout={{ marginTop: 4, paddingLeft: props.inset, paddingRight: props.inset }}>
      {group.threads.map((thread) => (
        <MessageThreadRow
          key={thread.key}
          thread={thread}
          captainRef={captainRef}
          onOpen={props.onOpen}
        />
      ))}
    </View>
  );
}

export const OpenedMessageThreadsContext = createContext<ReadonlyMap<
  string,
  CaptainMessageThreadGroup
> | null>(null);

/** The threads one message of a captain put to work, right under it. Nothing in other chats. */
export function CaptainMessageThreads(props: {
  readonly captainRef: ScopedThreadRef;
  /** The message's `messageId`, or the turn item that sent it. */
  readonly anchor: string;
  /** Space on either side, where the message leaves none. */
  readonly inset?: number;
  readonly onOpen: OpenThread;
}) {
  const opened = use(OpenedMessageThreadsContext);
  const loaded = useAtomValue(captainMessageThreadsAtom(props.captainRef), ({ groups }) =>
    groups.get(props.anchor),
  );
  const group = opened === null ? loaded : opened.get(props.anchor);
  return group === undefined ? null : (
    <MessageThreadList
      captainRef={props.captainRef}
      group={group}
      inset={props.inset ?? 0}
      onOpen={props.onOpen}
    />
  );
}
