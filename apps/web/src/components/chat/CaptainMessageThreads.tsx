import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { SideThreadOpenIntent } from "@t3tools/client-runtime/side-thread";
import {
  captainMessageThreadStatusText,
  captainMessageThreadView,
  captainThreadEnterDelay,
  type CaptainMessageThread,
  type CaptainMessageThreadGroup,
  type CaptainMessageThreadStatus,
} from "@t3tools/client-runtime/state/captain-message-threads";
import { requestThreadMessageJump } from "@t3tools/client-runtime/thread-message-jump";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useNavigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import { CheckIcon, MessageCircleIcon } from "lucide-react";
import { createContext, use, useState } from "react";

import { useSideThreadTrigger } from "~/hooks/useSideThreadTrigger";
import { openSideThread } from "~/lib/sideChatPane";
import { cn } from "~/lib/utils";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useQuietThreadShell } from "~/state/entities";
import { useLinkedThreadOpener } from "~/state/linkedThreadView";
import { captainMessageThreadsAtom } from "~/state/threads";
import { textDirection } from "~/textDirection";
import { buildThreadRouteParams } from "~/threadRoutes";

import { TimelineRowCtx } from "./timelineRowContext";
import { CaptainTimelineContext } from "./TimelineRowParts";

/** What the device can tell of a chat's messages before the chat has loaded. Null once it has. */
export const OpenedMessageThreadsContext = createContext<ReadonlyMap<
  string,
  CaptainMessageThreadGroup
> | null>(null);

/** Opens a captain's thread where it last wrote to it, by a plain click beside its chat. */
function useOpenMessageThread(
  captainRef: ScopedThreadRef,
  { ref, target, messageId }: CaptainMessageThread,
  title: string,
) {
  const navigate = useNavigate();
  const remote = useLinkedThreadOpener(captainRef, target.remoteChild, title);
  return (intent: SideThreadOpenIntent) => {
    const asked = intent === "primary" ? "panel" : intent === "alternate" ? "main" : intent;
    if (messageId !== null) requestThreadMessageJump(scopedThreadKey(ref), messageId);
    if (remote !== null) {
      remote.open(asked);
      return;
    }
    openSideThread({
      threadRef: ref,
      panelRef: captainRef,
      intent: asked,
      navigate: (to) =>
        void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(to) }),
    });
  };
}

function WorkingDots() {
  return (
    <span ref={observeVisibleAnimation} aria-hidden className="flex shrink-0 gap-1">
      {[0, 1, 2, 3].map((dot) => (
        <span
          key={dot}
          // A thread can work for hours: the dots move when they appear and then rest.
          className="size-1 rounded-full bg-current [animation-iteration-count:2]! [animation-play-state:var(--visible-animation-state,paused)]! [animation-timing-function:steps(6)]! motion-safe:animate-pulse"
          style={{ animationDelay: `${dot * 160}ms` }}
        />
      ))}
    </span>
  );
}

function ThreadStatus({ status }: { readonly status: CaptainMessageThreadStatus }) {
  const text = captainMessageThreadStatusText(status, useMessages());
  switch (status) {
    case "working":
    case "done":
      return (
        <>
          {status === "working" ? (
            <WorkingDots />
          ) : (
            <CheckIcon aria-hidden className="size-3.5 shrink-0 opacity-70" />
          )}
          <span className="sr-only">{text}</span>
        </>
      );
    default:
      return (
        <span className={cn("shrink-0 text-xs", status === "failed" && "text-destructive")}>
          {text}
        </span>
      );
  }
}

function MessageThreadRow(props: {
  readonly thread: CaptainMessageThread;
  readonly captainRef: ScopedThreadRef;
}) {
  const gt = useGT();
  const sideThreadTrigger = useSideThreadTrigger();
  const { thread, captainRef } = props;
  const view = captainMessageThreadView(thread, useQuietThreadShell(thread.ref));
  const title = view.title ?? gt`Untitled thread`;
  const open = useOpenMessageThread(captainRef, thread, title);
  // Read once: a row scrolled out and back in, or moved to another message, must not start over.
  const [enterDelay] = useState(() =>
    captainThreadEnterDelay(
      appAtomRegistry.get(captainMessageThreadsAtom(captainRef)),
      thread,
      Date.now(),
    ),
  );
  return (
    <li
      className={cn("flex h-7 items-center", enterDelay !== null && "motion-safe:animate-step-in")}
      style={
        enterDelay === null
          ? undefined
          : { animationDelay: `${enterDelay}ms`, animationFillMode: "backwards" }
      }
    >
      <span
        aria-hidden
        className="me-2 h-3.5 w-3.5 shrink-0 -translate-y-1.5 rounded-es-xl border-s border-b border-muted-foreground/40"
      />
      <button
        type="button"
        data-captain-message-thread={thread.ref.threadId}
        data-status={view.status ?? undefined}
        {...sideThreadTrigger(open)}
        className="flex h-7 min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1 text-start text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <MessageCircleIcon aria-hidden className="size-3.5 shrink-0" />
        <span dir={textDirection(title)} className="truncate">
          {title}
        </span>
        {view.status === null ? null : <ThreadStatus status={view.status} />}
      </button>
    </li>
  );
}

function MessageThreadList(props: {
  readonly captainRef: ScopedThreadRef;
  readonly group: CaptainMessageThreadGroup;
}) {
  const gt = useGT();
  const { captainRef, group } = props;
  return (
    <ul aria-label={gt`Threads this message put to work`} className="mt-1 flex flex-col">
      {group.threads.map((thread) => (
        <MessageThreadRow key={thread.key} thread={thread} captainRef={captainRef} />
      ))}
    </ul>
  );
}

/** The threads one message of a captain put to work, right under it. Nothing in other chats. */
export function CaptainMessageThreads(props: {
  /** The message's `messageId`, or the turn item that sent it. */
  readonly anchor: string;
}) {
  const { threadRef } = use(TimelineRowCtx);
  // Its hidden work is on screen while the user looks at it, and shows the threads itself.
  const captainRef = use(CaptainTimelineContext) ? threadRef : null;
  return captainRef === null ? null : (
    <AnchoredThreads captainRef={captainRef} anchor={props.anchor} />
  );
}

function AnchoredThreads(props: { readonly captainRef: ScopedThreadRef; readonly anchor: string }) {
  const opened = use(OpenedMessageThreadsContext);
  const loaded = useAtomValue(captainMessageThreadsAtom(props.captainRef), ({ groups }) =>
    groups.get(props.anchor),
  );
  const group = opened === null ? loaded : opened.get(props.anchor);
  return group === undefined ? null : (
    <MessageThreadList captainRef={props.captainRef} group={group} />
  );
}
