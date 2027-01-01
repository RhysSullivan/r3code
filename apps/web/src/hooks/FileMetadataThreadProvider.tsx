import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import * as DateTime from "effect/DateTime";
import * as Atom from "effect/reactivity/Atom";
import { createContext, useEffect, useRef, type ReactNode } from "react";

import { projectEnvironment } from "../state/projects";
import { useAtomCommand } from "../state/use-atom-command";

export const FileMetadataThreadContext = createContext<ScopedThreadRef | null>(null);
const EMPTY_RETENTION = Atom.make(undefined);

/** Keeps fetched metadata across virtualized message-row unmounts, until a turn may have changed it. */
export function FileMetadataThreadProvider(props: {
  threadRef: ScopedThreadRef | null;
  checkpoints: OrchestrationV2ThreadProjection["checkpoints"] | undefined;
  children?: ReactNode;
}) {
  const { threadRef, checkpoints, children } = props;
  useAtomValue(threadRef ? projectEnvironment.fileMetadataThread(threadRef) : EMPTY_RETENTION);
  const invalidate = useAtomCommand(projectEnvironment.invalidateFileMetadata, {
    reportFailure: false,
  });
  const previous = useRef<{ threadKey: string; endedAt: number } | null>(null);
  // A turn after a rewind reuses the id of the checkpoint it replaces, so only the time tells.
  const endedAt = checkpoints?.reduce(
    (latest, { capturedAt }) => Math.max(latest, DateTime.toEpochMillis(capturedAt)),
    0,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drops the thread's cached file metadata once a turn has ended
  useEffect(() => {
    if (!threadRef || endedAt === undefined) {
      previous.current = null;
      return;
    }
    const before = previous.current;
    const threadKey = scopedThreadKey(threadRef);
    previous.current = { threadKey, endedAt };
    if (before?.threadKey !== threadKey || before.endedAt === endedAt) return;
    void invalidate({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId },
    });
  }, [threadRef, endedAt, invalidate]);

  return <FileMetadataThreadContext value={threadRef}>{children}</FileMetadataThreadContext>;
}
