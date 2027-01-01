import { useIsScreenShown } from "../../native/useIsScreenShown";
import { useEffect, useState } from "react";
import { AccessibilityInfo } from "react-native";

import { useMessages } from "gt-react-native";

import { useAppActive } from "../../lib/appState";
import {
  createThreadStatusSpeaker,
  type ThreadActivityInput,
} from "@t3tools/client-runtime/thread-viewport";

/** Tells VoiceOver and TalkBack when the open thread starts working, needs the user, or finishes. */
export function useThreadStatusAnnouncements({
  threadKey,
  subject,
  detailBehind,
  approvalRequestId,
  userInputRequestId,
  shellRequestId,
  shellPendingUserInput,
  working,
  run,
}: ThreadActivityInput & {
  /** Null when nothing should be announced, such as a provider subagent's thread. */
  readonly threadKey: string | null;
  /** The thread's title, said after each status when another thread is on screen beside it. */
  readonly subject: string | null;
  /** See isDetailBehindShell. */
  readonly detailBehind: boolean;
}) {
  const m = useMessages();
  // A retained route stays mounted under the screen above it; it speaks only while shown,
  // and starts from a silent baseline when it is shown again.
  const focused = useIsScreenShown();
  const appActive = useAppActive();
  const activeKey = focused && appActive ? threadKey : null;
  const [nextStatus] = useState(createThreadStatusSpeaker);
  const runId = run?.runId ?? null;
  const runStatus = run?.status ?? null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- speaks committed status changes through the platform screen reader
  useEffect(() => {
    const announcement = nextStatus(
      {
        key: activeKey,
        subject,
        detailBehind,
        approvalRequestId,
        userInputRequestId,
        shellRequestId,
        shellPendingUserInput,
        working,
        run: runId === null || runStatus === null ? null : { runId, status: runStatus },
      },
      m,
    );
    if (announcement !== null)
      AccessibilityInfo.announceForAccessibilityWithOptions(announcement, { queue: true });
  }, [
    m,
    nextStatus,
    activeKey,
    subject,
    detailBehind,
    approvalRequestId,
    userInputRequestId,
    shellRequestId,
    shellPendingUserInput,
    working,
    runId,
    runStatus,
  ]);
}
