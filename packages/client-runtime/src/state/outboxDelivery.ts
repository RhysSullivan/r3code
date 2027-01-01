import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Atom from "effect/reactivity/Atom";
import * as Option from "effect/Option";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { threadHasCaughtUpTo, type EnvironmentThreadState } from "./threadState.ts";

import { scopedThreadKey } from "../environment/scoped.ts";
import { CommandId, MessageId } from "@t3tools/contracts/baseSchemas";
import type { ChatAttachment, UploadChatAttachment } from "@t3tools/contracts/chatAttachment";
import type { QueuedThreadMessage, ThreadSettingsSnapshot } from "./threadOutboxModel.ts";
import { serializeComposerMessageForServer, uploadedComposerContext } from "./queuedMessage.ts";

type WaitingMessage = Pick<
  QueuedThreadMessage,
  | "commandId"
  | "messageId"
  | "threadId"
  | "text"
  | "context"
  | "createdAt"
  | "freshContext"
  | "dispatchMode"
> & {
  readonly attachments: readonly { readonly id: string }[];
};
export function settingsCommandId(
  message: Pick<QueuedThreadMessage, "commandId">,
  setting: string,
): CommandId {
  return CommandId.make(`${message.commandId}:${setting}`);
}

export function compactionTurn(
  queuedMessage: WaitingMessage,
  sendSettings: ThreadSettingsSnapshot,
) {
  return {
    commandId: settingsCommandId(queuedMessage, "compact"),
    creationSource: "mobile",
    threadId: queuedMessage.threadId,
    message: {
      messageId: MessageId.make(`${queuedMessage.messageId}:compact`),
      role: "user",
      text: "/compact",
      attachments: [],
      idleCompaction: "onReturn",
    },
    modelSelection: sendSettings.modelSelection,
    runtimeMode: sendSettings.runtimeMode,
    interactionMode: sendSettings.interactionMode,
    createdAt: queuedMessage.createdAt,
    dispatchMode: "queue",
    resendAfterSocketLoss: false,
  } as const;
}
export function existingThreadTurn(
  queuedMessage: WaitingMessage,
  sendSettings: ThreadSettingsSnapshot,
  attachments: readonly (ChatAttachment | UploadChatAttachment)[],
  titleSeed: string,
) {
  return {
    commandId: queuedMessage.commandId,
    creationSource: "mobile",
    threadId: queuedMessage.threadId,
    message: {
      messageId: queuedMessage.messageId,
      role: "user",
      ...serializeComposerMessageForServer(
        queuedMessage.text,
        uploadedComposerContext(queuedMessage.context, queuedMessage.attachments, attachments),
      ),
      attachments,
    },
    modelSelection: sendSettings.modelSelection,
    titleSeed,
    runtimeMode: sendSettings.runtimeMode,
    interactionMode: sendSettings.interactionMode,
    createdAt: queuedMessage.createdAt,
    dispatchMode: queuedMessage.dispatchMode ?? "start",
    ...(queuedMessage.freshContext ? { freshContext: true } : {}),
    resendAfterSocketLoss: false,
  } as const;
}
type DraftComposerAttachment = QueuedThreadMessage["attachments"][number];
type DraftContent = Pick<QueuedThreadMessage, "text" | "context" | "attachments">;
export function createFailedThreadDraftRecovery({
  restoredNewTaskDraftKey,
  getComposerDraftSnapshot,
  abortComposerDraftOperations,
  mergeComposerDraftContent,
  updateComposerDraftSettings,
  appendComposerDraftAttachments,
  flushComposerDrafts,
  clearComposerDraftContent,
}: {
  restoredNewTaskDraftKey: (id: MessageId) => string;
  getComposerDraftSnapshot: (key: string) => DraftContent;
  abortComposerDraftOperations: (key: string) => void;
  mergeComposerDraftContent: (key: string, content: DraftContent) => Promise<unknown>;
  updateComposerDraftSettings: (key: string, settings: { captain: true }) => void;
  appendComposerDraftAttachments: (
    key: string,
    files: readonly DraftComposerAttachment[],
    options: { restore: true; appendReference?: true },
  ) => void;
  flushComposerDrafts: () => Promise<unknown>;
  clearComposerDraftContent: (key: string) => void;
}) {
  async function recoverFailedThreadDraft(message: QueuedThreadMessage): Promise<void> {
    const sourceKey = scopedThreadKey(message);
    const targetKey = restoredNewTaskDraftKey(message.messageId);
    const source = getComposerDraftSnapshot(sourceKey);
    if (source.text.length === 0 && source.attachments.length === 0) {
      abortComposerDraftOperations(sourceKey);
      return;
    }

    await mergeComposerDraftContent(targetKey, {
      text: source.text,
      context: source.context,
      attachments: [],
    });
    if (message.creation?.captain) updateComposerDraftSettings(targetKey, { captain: true });
    // Recovery may exceed caps; preserve every file and leave trimming to the editor.
    appendComposerDraftAttachments(
      targetKey,
      attachmentsMissingFrom(targetKey, source.attachments),
      {
        restore: true,
      },
    );
    await flushComposerDrafts();
    abortComposerDraftOperations(sourceKey);
    // A paste still preparing can land in the source during the saves; move it with its reference.
    const sourceIds = new Set(source.attachments.map((attachment) => attachment.id));
    appendComposerDraftAttachments(
      targetKey,
      attachmentsMissingFrom(
        targetKey,
        getComposerDraftSnapshot(sourceKey).attachments.filter(
          (attachment) => !sourceIds.has(attachment.id),
        ),
      ),
      { restore: true, appendReference: true },
    );
    clearComposerDraftContent(sourceKey);
  }

  function attachmentsMissingFrom(
    draftKey: string,
    attachments: ReadonlyArray<DraftComposerAttachment>,
  ) {
    const existingIds = new Set(
      getComposerDraftSnapshot(draftKey).attachments.map((attachment) => attachment.id),
    );
    return attachments.filter((attachment) => !existingIds.has(attachment.id));
  }
  return recoverFailedThreadDraft;
}
type Receipt = ScopedThreadRef & {
  readonly messageId: MessageId;
  readonly sequence?: number | undefined;
};
export function createAcknowledgedMessages<AcknowledgedThreadMessage extends Receipt>(
  appAtomRegistry: AtomRegistry.AtomRegistry,
  stateOf: (ref: ScopedThreadRef) => Atom.Atom<EnvironmentThreadState>,
) {
  // Keep acknowledged rows until the thread catches up; command receipts can precede messages.
  const acknowledgedThreadMessagesAtom = Atom.make<ReadonlyArray<AcknowledgedThreadMessage>>(
    [],
  ).pipe(Atom.keepAlive);

  // Peeks at a thread only when something already has it in the registry: reading
  // it through the registry would open a snapshot load and a live stream of its own.
  function isEchoedInMountedThread(message: AcknowledgedThreadMessage): boolean {
    const stateAtom = stateOf({
      environmentId: message.environmentId,
      threadId: message.threadId,
    });
    const node = appAtomRegistry.getNodes().get(stateAtom);
    if (node === undefined) return false;
    const loaded: Option.Option<Atom.Type<typeof stateAtom>> = node.valueOption();
    return Option.match(loaded, {
      onNone: () => false,
      onSome: (thread) =>
        threadHasCaughtUpTo(message, {
          sequence: thread.sequence,
          messages: Option.getOrUndefined(thread.data)?.messages,
        }),
    });
  }

  function writeAcknowledgedThreadMessages(
    update: (
      current: ReadonlyArray<AcknowledgedThreadMessage>,
    ) => ReadonlyArray<AcknowledgedThreadMessage>,
  ) {
    const current = appAtomRegistry.get(acknowledgedThreadMessagesAtom);
    const next = update(current).filter((entry) => !isEchoedInMountedThread(entry));
    if (next.length === current.length && next.every((entry, index) => entry === current[index])) {
      return;
    }
    appAtomRegistry.set(acknowledgedThreadMessagesAtom, next);
  }

  function retainAcknowledgedThreadMessage(message: AcknowledgedThreadMessage) {
    writeAcknowledgedThreadMessages((current) =>
      current.some((entry) => entry.messageId === message.messageId)
        ? current
        : [...current, message],
    );
  }

  // A bounded window later pages the message out and a remount restarts at sequence 0, so
  // rows must leave as soon as their thread has caught up, not at the next write.
  function pruneCaughtUpAcknowledgedThreadMessages(
    threadKey: string,
    thread: Parameters<typeof threadHasCaughtUpTo>[1],
  ) {
    writeAcknowledgedThreadMessages((current) =>
      current.filter(
        (entry) => scopedThreadKey(entry) !== threadKey || !threadHasCaughtUpTo(entry, thread),
      ),
    );
  }

  function forgetAcknowledgedThreadMessage(message: Pick<QueuedThreadMessage, "messageId">) {
    writeAcknowledgedThreadMessages((current) =>
      current.filter((entry) => entry.messageId !== message.messageId),
    );
  }
  return {
    acknowledgedThreadMessagesAtom,
    retainAcknowledgedThreadMessage,
    forgetAcknowledgedThreadMessage,
    pruneCaughtUpAcknowledgedThreadMessages,
  };
}
// An acknowledged row stops being pending once the thread catches up to it,
// even when the feed hides that message (a rolled-back or cancelled run).
export function selectPendingAcknowledgedMessages<AcknowledgedThreadMessage extends Receipt>(
  acknowledged: ReadonlyArray<AcknowledgedThreadMessage>,
  thread: {
    readonly threadKey: string | null;
    readonly queuedMessages: ReadonlyArray<Pick<QueuedThreadMessage, "messageId">>;
    readonly sequence: number;
    readonly projectedMessages: ReadonlyArray<{ readonly id: string }> | undefined;
  },
): ReadonlyArray<AcknowledgedThreadMessage> {
  return acknowledged.filter(
    (message) =>
      scopedThreadKey(message) === thread.threadKey &&
      !thread.queuedMessages.some((queued) => queued.messageId === message.messageId) &&
      !threadHasCaughtUpTo(message, {
        sequence: thread.sequence,
        messages: thread.projectedMessages,
      }),
  );
}
