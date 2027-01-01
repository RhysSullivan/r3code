import { useAtomValue } from "@effect/atom-react";
import {
  type CaptainSentElsewhere,
  type CaptainTurns,
  canShowCaptainWork,
  captainStoppedUnanswered,
  selectCaptainConversation,
} from "@t3tools/client-runtime/state/captain";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { requestThreadMessageJump } from "@t3tools/client-runtime/thread-message-jump";
import {
  captainMessageThreadsAmong,
  captainRunsBeforeLoad,
} from "@t3tools/client-runtime/state/captain-message-threads";
import type { MessageHistory } from "@t3tools/client-runtime/state/message-history";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadCaptain } from "@t3tools/contracts/orchestrationV2";
import * as Atom from "effect/reactivity/Atom";
import { type ComponentProps, useLayoutEffect } from "react";
import { useIncrementalTimelineEntries } from "../../hooks/useIncrementalTimelineEntries";
import type { TimelineEntriesInput, TimelineEntry } from "../../session-logic";
import {
  useThreadCatchingUp,
  useThreadNodes,
  useTimelineVisibleTurnItems,
} from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { captainSentElsewhereAtom, threadEnvironment } from "../../state/threads";
import {
  peekRememberedThreadTimeline,
  rememberReadyThreadTimeline,
  resolveThreadSwitchTimeline,
  timelineHasEphemeralPreviewUrls,
} from "../ChatView.logic";
import { OpenedMessageThreadsContext } from "./CaptainMessageThreads";
import { CaptainUnansweredLine } from "./CaptainUnansweredLine";
import { useAtomCommand } from "../../state/use-atom-command";
import { FileLinkOpenerContext } from "../files/fileLinkOpener";
import { openFileLinkFromChat } from "../files/FilePreviewDialog";
import { MessagesTimeline, type MessagesTimelineHistoryControls } from "./MessagesTimeline";
import { useOpenedRows } from "./useOpenedRows";
import { CaptainTimelineContext } from "./TimelineRowParts";

/** The message is there, if not yet what is around it. */
const OPENED_HISTORY: MessageHistory = { _tag: "found" };
const NONE_SENT_ELSEWHERE_ATOM = Atom.make((): CaptainSentElsewhere => new Set());

/**
 * The timeline with the streamed text. ChatView reads the thread through its quiet
 * atoms, which hold through text deltas; this reads the live turn items, so a
 * reasoning delta re-renders the timeline without re-rendering ChatView. Streamed
 * assistant text reaches only its own row, through useAssistantMessageText.
 */
export function ThreadTimeline({
  threadDetailRef,
  entriesInput,
  draftEntries,
  activeThreadKey,
  syncing,
  detailLoading,
  captain,
  onShowCaptainActivity,
  ...timelineProps
}: Omit<ComponentProps<typeof MessagesTimeline>, "timelineEntries"> & {
  /** Null until the thread's detail may load; see resolveThreadDetailRef. */
  threadDetailRef: ScopedThreadRef | null;
  /** Without the nodes: every tool call replaces them, so the timeline reads them itself. */
  entriesInput: Omit<TimelineEntriesInput, "visibleTurnItems" | "nodes">;
  /** A local draft's optimistic rows; null for a server thread. */
  draftEntries: ReadonlyArray<TimelineEntry> | null;
  activeThreadKey: string | null;
  syncing: boolean;
  detailLoading: boolean;
  /** Set while the thread is a captain whose work stays hidden. */
  captain: ThreadCaptain | null;
  onShowCaptainActivity: () => void;
  /** The captain's threads that need the user; also set while its work shows. */
}) {
  const loadedTurnItems = useTimelineVisibleTurnItems(threadDetailRef);
  const openedFailed = timelineProps.citationHistory?._tag === "failed";
  const openedHistoryControls = {
    hasMoreHistory: true,
    loading: !openedFailed,
    // The notice says so. A line of its own here would push the message down.
    error: null,
    gaps: [],
    onLoadEarlier: () => {
      const request = timelineProps.citationRequest;
      if (!openedFailed || request == null) return;
      requestThreadMessageJump(
        scopedThreadKey(request.citation),
        request.citation.messageId,
        request,
      );
    },
    onLoadGap: async () => {},
  } satisfies MessagesTimelineHistoryControls;
  const sentElsewhere = useAtomValue(
    captain === null || threadDetailRef === null
      ? NONE_SENT_ELSEWHERE_ATOM
      : captainSentElsewhereAtom(threadDetailRef),
  );
  const showWork = useAtomValue(
    serverEnvironment.configValueAtom(threadDetailRef?.environmentId ?? null),
    canShowCaptainWork,
  );
  const showConversation = (rows: typeof loadedTurnItems, runs: CaptainTurns["runs"]) =>
    selectCaptainConversation(rows, captain, {
      showWork,
      runs,
      latestRun: timelineProps.latestRun,
      sentElsewhere,
    });
  const loadEarlierHistory = useAtomCommand(threadEnvironment.loadEarlierHistory, {
    label: "load what came before a message",
    reportFailure: false,
  });
  const openedRuns = captainRunsBeforeLoad(timelineProps.latestRun);
  const loadedConversation = showConversation(loadedTurnItems, timelineProps.runs);
  const {
    rows: openedRows,
    place: openedPlace,
    letGo: letGoOfOpened,
  } = useOpenedRows(
    timelineProps.citationRequest ?? null,
    loadedConversation,
    loadedTurnItems,
    async () =>
      threadDetailRef &&
      loadEarlierHistory({
        environmentId: threadDetailRef.environmentId,
        input: { threadId: threadDetailRef.threadId },
      }),
    timelineProps.listRef,
  );
  const visibleTurnItems =
    openedRows === null ? loadedConversation : showConversation(openedRows, openedRuns);
  const openedEnvironmentId = timelineProps.citationRequest?.citation.environmentId;
  const openedThreads =
    openedRows === null || openedEnvironmentId === undefined
      ? null
      : captainMessageThreadsAmong(
          openedRows,
          captain,
          openedEnvironmentId,
          timelineProps.latestRun,
          showWork,
        );
  const stoppedUnanswered =
    captain !== null &&
    openedRows === null &&
    !detailLoading &&
    captainStoppedUnanswered(visibleTurnItems, timelineProps.isWorking);
  const nodes = useThreadNodes(threadDetailRef);
  // A thread reopened from memory reads "live" until its sync answers, so `syncing` misses it.
  // Only a working thread follows its end smoothly, so only that one listens.
  const awaitingSync = useThreadCatchingUp(timelineProps.isWorking ? threadDetailRef : null);
  const remembered = peekRememberedThreadTimeline<ReadonlyArray<TimelineEntry>>(activeThreadKey);
  const serverEntries = useIncrementalTimelineEntries(
    activeThreadKey,
    {
      ...entriesInput,
      nodes,
      visibleTurnItems,
    },
    remembered,
  );
  const entries = draftEntries ?? serverEntries;
  const displayedEntries = resolveThreadSwitchTimeline({
    loading: entries.length === 0 && syncing,
    activeThreadKey,
    nextEntries: entries,
    rememberedForActive: remembered,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stores the committed ready timeline in the module-level cache used during thread switches
  useLayoutEffect(() => {
    if (
      openedRows !== null ||
      detailLoading ||
      entries.length === 0 ||
      timelineHasEphemeralPreviewUrls(entries)
    ) {
      return;
    }
    rememberReadyThreadTimeline({ threadKey: activeThreadKey, entries });
  }, [activeThreadKey, detailLoading, entries, openedRows]);
  return (
    <FileLinkOpenerContext value={openFileLinkFromChat}>
      <CaptainTimelineContext value={captain !== null}>
        <OpenedMessageThreadsContext value={openedThreads}>
          <MessagesTimeline
            {...timelineProps}
            {...(stoppedUnanswered
              ? {
                  footer: (
                    <>
                      <CaptainUnansweredLine onShowActivity={onShowCaptainActivity} />
                      {timelineProps.footer}
                    </>
                  ),
                }
              : {})}
            {...(openedRows === null
              ? {}
              : {
                  citationRequest: timelineProps.citationRequest && {
                    ...timelineProps.citationRequest,
                    isAlone: true,
                  },
                  citationHistory: OPENED_HISTORY,
                  historyControls: openedHistoryControls,
                  leadsFromAbove: true,
                  onLeaveForEnd: letGoOfOpened,
                })}
            keptPlace={openedPlace}
            sentMessagesAreReplies={captain !== null}
            syncing={syncing}
            awaitingSync={awaitingSync}
            timelineEntries={displayedEntries}
          />
        </OpenedMessageThreadsContext>
      </CaptainTimelineContext>
    </FileLinkOpenerContext>
  );
}
