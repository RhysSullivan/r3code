import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { shouldRetryThreadOutboxDelivery } from "@t3tools/client-runtime/state/thread-outbox";
import {
  type AtomCommand,
  type AtomCommandResult,
  isAtomCommandInterrupted,
  isAtomCommandOutcomeUnknown,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { CommandId, type EnvironmentId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { OrchestrationV2DispatchCommandError } from "@t3tools/contracts/orchestrationV2";
import { remapComposerContextAttachments } from "@t3tools/shared/composerContextReferences";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { getMessages, msg } from "gt-react";

import { stackedThreadToast, toastManager } from "../components/ui/toast";
import {
  type ComposerFileAttachment,
  type ComposerImageAttachment,
  markPromotedDraftThreadByRef,
  useComposerDraftStore,
} from "../composerDraftStore";
import { prepareTurnAttachments } from "../components/chat/chatViewSend";
import { environmentCatalog } from "../connection/catalog";
import {
  readAttachmentUpload,
  releaseDraftAttachments,
  retryAttachmentUpload,
  startAttachmentUpload,
} from "../lib/attachmentUploadQueue";
import { randomUUID } from "../lib/utils";
import { readVoiceRecording } from "../lib/voiceRecordingStore";
import type { AppRouter } from "../router";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentPresentations } from "../state/presentation";
import { environmentServerConfigsAtom } from "../state/server";
import { readEnvironmentScope, readEnvironmentScopeDenied } from "../state/session";
import { startComposerTurn, threadEnvironment } from "../state/threads";
import { buildThreadRouteParams } from "../threadRoutes";
import {
  answersOnTheWay,
  createSendOutbox,
  type OutboxAttempt,
  type OutboxEntry,
  type OutboxEvent,
  type OutboxSend,
} from "./sendOutbox";
import { createBrowserSendOutboxStorage } from "./sendOutboxStorage";

const NAME = "t3code:send-outbox";
const isDispatchError = Schema.is(OrchestrationV2DispatchCommandError);
/** A tab the browser froze can sit on the lock; a second send of the same command is harmless. */
const LOCK_WAIT_MS = 20_000;

let router: AppRouter | null = null;

export const newCommandId = () => CommandId.make(randomUUID());

const isConnected = (environmentId: EnvironmentId) =>
  Option.exists(
    AsyncResult.value(appAtomRegistry.get(environmentCatalog.stateAtom(environmentId))),
    (state) => state.phase === "connected",
  );

const watchConnection = (environmentId: EnvironmentId, changed: () => void) =>
  appAtomRegistry.subscribe(environmentCatalog.stateAtom(environmentId), changed);

/** Resolves to true once connected, and to false when the environment is removed or `signal` aborts. */
export function whenConnected(environmentId: EnvironmentId, signal: AbortSignal) {
  return new Promise<boolean>((resolve) => {
    const watching: Array<() => void> = [];
    const settle = (connected: boolean) => {
      for (const stop of watching.splice(0)) stop();
      resolve(connected);
    };
    const check = () => {
      if (signal.aborted) settle(false);
      else if (isConnected(environmentId)) settle(true);
      else if (!appAtomRegistry.get(environmentPresentations.presentationsAtom).has(environmentId))
        settle(false);
    };
    signal.addEventListener("abort", check, { once: true });
    watching.push(
      () => signal.removeEventListener("abort", check),
      watchConnection(environmentId, check),
      appAtomRegistry.subscribe(environmentPresentations.presentationsAtom, check),
    );
    check();
  });
}

const run = <W, A, E>(command: AtomCommand<W, A, E>, value: W) =>
  runAtomCommand(appAtomRegistry, command, value, { reportFailure: false });

async function failureReason(error: unknown) {
  const m = await getMessages();
  return errorDisplayMessage(error, m) ?? m(msg("Failed to send message."));
}

/** What a failed step means for the message. */
async function failedAttempt(
  result: Extract<AtomCommandResult<unknown, unknown>, { readonly _tag: "Failure" }>,
): Promise<OutboxAttempt> {
  const error = squashAtomCommandFailure(result);
  const outcomeUnknown = isAtomCommandInterrupted(result) || isAtomCommandOutcomeUnknown(result);
  const connectionLost = shouldRetryThreadOutboxDelivery(error);
  const failure = {
    reason: await failureReason(error),
    refused: !outcomeUnknown && !connectionLost,
  };
  // The server's own answer is final for this try, even when it cannot say whether the message
  // was saved. Only a try that got no answer repeats by itself.
  const answered = isDispatchError(error);
  return (outcomeUnknown || connectionLost) && !answered
    ? { status: "retry", failure }
    : { status: "failed", failure, cause: result };
}

async function uploadAttachments(entry: OutboxEntry & { readonly send: OutboxSend }) {
  const { environmentId } = entry;
  const { attachments, draft } = entry.send;
  const usesAttachmentUploads =
    appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId) !== undefined;
  if (usesAttachmentUploads) {
    for (const image of attachments) {
      const upload =
        readAttachmentUpload(image.id)?.status === "failed"
          ? retryAttachmentUpload
          : startAttachmentUpload;
      upload({ environmentId, image, draftTarget: draft.target });
    }
  }
  return prepareTurnAttachments({
    environmentId,
    attachments,
    usesAttachmentUploads,
    draftTarget: draft.target,
  });
}

async function applySettings(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  createdAt: string,
  { branch, runtimeMode, interactionMode }: OutboxSend["settings"],
): Promise<AtomCommandResult<unknown, unknown>> {
  let result: AtomCommandResult<unknown, unknown> = AsyncResult.success(undefined);
  if (branch !== undefined) {
    result = await run(threadEnvironment.updateMetadata, {
      environmentId,
      input: { threadId, branch, worktreePath: null },
    });
  }
  if (result._tag === "Success" && runtimeMode !== undefined) {
    result = await run(threadEnvironment.setRuntimeMode, {
      environmentId,
      input: { threadId, runtimeMode, createdAt },
    });
  }
  if (result._tag === "Success" && interactionMode !== undefined) {
    result = await run(threadEnvironment.setInteractionMode, {
      environmentId,
      input: { threadId, interactionMode, createdAt },
    });
  }
  return result;
}

async function deliver(
  entry: OutboxEntry & { readonly send: OutboxSend },
  claim: () => Promise<boolean>,
): Promise<OutboxAttempt> {
  const { environmentId, threadId, createdAt } = entry;
  const { commandId, input, compact, settings } = entry.send;
  // An earlier try may have reached the server, whatever stops this one before it leaves.
  const beforeSending = (attempt: OutboxAttempt): OutboxAttempt =>
    entry.attempted && "failure" in attempt
      ? { ...attempt, failure: { ...attempt.failure, refused: false } }
      : attempt;
  if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) {
    const m = await getMessages();
    const failure = { reason: m(msg("This connection cannot change threads.")), refused: true };
    return beforeSending(
      readEnvironmentScopeDenied(environmentId, AuthOrchestrationOperateScope)
        ? { status: "failed", failure, cause: undefined }
        : { status: "retry", failure },
    );
  }
  const applied = await applySettings(environmentId, threadId, createdAt, settings);
  if (applied._tag === "Failure") return beforeSending(await failedAttempt(applied));
  let attachments: Awaited<ReturnType<typeof uploadAttachments>>;
  try {
    attachments = await uploadAttachments(entry);
  } catch (error) {
    // An upload does not tell a lost connection from a refusal, so it is tried a few times.
    return beforeSending({
      status: "retry",
      failure: { reason: await failureReason(error), refused: true },
    });
  }
  const context = remapComposerContextAttachments(
    input.message.context,
    entry.send.attachments,
    attachments,
  );
  if (!(await claim())) return { status: "gone" };
  if (compact !== null) {
    const compacted = await run(threadEnvironment.startTurn, {
      environmentId,
      input: {
        threadId,
        commandId: compact.commandId,
        message: {
          messageId: compact.messageId,
          role: "user",
          text: "/compact",
          attachments: [],
          idleCompaction: "onReturn",
        },
        ...(input.modelSelection ? { modelSelection: input.modelSelection } : {}),
        runtimeMode: input.runtimeMode,
        interactionMode: input.interactionMode,
        resendAfterSocketLoss: false,
      },
    });
    if (compacted._tag === "Failure") return beforeSending(await failedAttempt(compacted));
  }
  const started = await run(startComposerTurn, {
    environmentId,
    input: {
      ...input,
      commandId,
      message: { ...input.message, attachments, ...(context ? { context } : {}) },
      // The outbox sends again itself, and shows the message as waiting meanwhile.
      resendAfterSocketLoss: false,
    },
  });
  return started._tag === "Failure" ? failedAttempt(started) : { status: "delivered" };
}

async function withdraw(entry: OutboxEntry) {
  const result = await run(threadEnvironment.withdrawMessage, {
    environmentId: entry.environmentId,
    input: {
      threadId: entry.threadId,
      messageId: entry.id,
      startsThread: entry.send?.input.bootstrap?.createThread !== undefined,
    },
  });
  if (result._tag === "Success") return result.value;
  const attempt = await failedAttempt(result);
  return {
    retry: attempt.status === "retry",
    reason: "failure" in attempt ? attempt.failure.reason : "",
  };
}

async function exclusively<A>(threadKey: string, work: () => Promise<A>): Promise<A> {
  // Pages over plain HTTP have no locks.
  if (!navigator.locks) return work();
  let started = false;
  try {
    return await navigator.locks.request(
      `${NAME}:${threadKey}`,
      { signal: AbortSignal.timeout(LOCK_WAIT_MS) },
      () => {
        started = true;
        return work();
      },
    );
  } catch (error) {
    if (started) throw error;
    return work();
  }
}

const withPreviews = (entry: OutboxEntry): OutboxEntry =>
  entry.send === null
    ? entry
    : {
        ...entry,
        send: {
          ...entry.send,
          attachments: entry.send.attachments.map((attachment) =>
            attachment.type === "image"
              ? { ...attachment, previewUrl: URL.createObjectURL(attachment.file) }
              : attachment,
          ),
        },
      };

function isOnScreen(entry: OutboxEntry) {
  const params: { readonly threadId?: string; readonly draftId?: string } =
    router?.state.matches.at(-1)?.params ?? {};
  return (
    params.threadId === entry.threadId ||
    (params.draftId !== undefined && params.draftId === entry.send?.draft.draftId)
  );
}

/** Shows the failure where the user is, when they are not looking at the thread. */
export async function reportFailure(entry: OutboxEntry, reason: string) {
  if (isOnScreen(entry)) return;
  const m = await getMessages();
  toastManager.add({
    id: `send-outbox-failed:${entry.id}`,
    ...stackedThreadToast({
      type: "error",
      title: m(msg("Message not sent")),
      description: reason,
      timeout: 0,
      actionProps: {
        children: m(msg("Open thread")),
        onClick: () => {
          const draftId = entry.send?.draft.draftId;
          void (draftId
            ? router?.navigate({ to: "/draft/$draftId", params: { draftId } })
            : router?.navigate({
                to: "/$environmentId/$threadId",
                params: buildThreadRouteParams(scopeThreadRef(entry.environmentId, entry.threadId)),
              }));
        },
      },
    }),
  });
}

const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(NAME);

export const sendOutbox = createSendOutbox({
  storage: createBrowserSendOutboxStorage(),
  newCommandId,
  isConnected,
  watchConnection,
  deliver,
  withdraw,
  exclusively,
  withPreviews,
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a channel has no target
  announce: (event) => channel?.postMessage(event),
  released: (entry, outcome, attended) => {
    toastManager.close(`send-outbox-failed:${entry.id}`);
    if (entry.send === null) return;
    for (const attachment of entry.send.attachments) {
      if (attachment.type === "image") URL.revokeObjectURL(attachment.previewUrl);
    }
    const { draftId, text } = entry.send.draft;
    // The sender puts a removed first message back into its composer, files included.
    if (outcome === "removed" && draftId !== null && attended) return;
    releaseDraftAttachments(entry.send.attachments);
    if (outcome !== "removed" || draftId === null) return;
    // Its thread never started, so the draft opens for editing again, with its text.
    useComposerDraftStore.setState((state) => {
      const session = state.draftThreadsByThreadKey[draftId];
      return session?.promotedTo
        ? {
            draftThreadsByThreadKey: {
              ...state.draftThreadsByThreadKey,
              [draftId]: { ...session, promotedTo: null },
            },
          }
        : state;
    });
    const store = useComposerDraftStore.getState();
    if (store.getDraftSession(draftId) && !store.getComposerDraft(draftId)?.prompt) {
      store.setPrompt(draftId, text);
    }
  },
  removedTooLate: () => {
    void getMessages().then((m) =>
      toastManager.add({
        type: "info",
        title: m(msg("The message was already sent")),
        description: m(msg("The agent had it before it could be removed.")),
      }),
    );
  },
  failedUnattended: (entry, failure) => void reportFailure(entry, failure.reason),
});

/** The attachments a saved message keeps: their bytes, and previews of its own. */
export function outboxAttachments(
  attachments: ReadonlyArray<ComposerImageAttachment | ComposerFileAttachment>,
) {
  return Promise.all(
    attachments.map(async (attachment) =>
      attachment.type === "image"
        ? { ...attachment, previewUrl: URL.createObjectURL(attachment.file) }
        : { ...attachment, file: attachment.file ?? (await readVoiceRecording(attachment)) },
    ),
  );
}

/** Sends what the last page left behind, and follows the other tabs. */
export function startSendOutbox(appRouter: AppRouter) {
  router = appRouter;
  if (channel) {
    channel.onmessage = (event: MessageEvent<OutboxEvent>) => sendOutbox.received(event.data);
  }
  sendOutbox.start().then(
    (entries) => {
      for (const { send, environmentId, threadId } of entries) {
        if (send === null) continue;
        // The reload came between saving the message and saving the emptied composer.
        const store = useComposerDraftStore.getState();
        if (store.getComposerDraft(send.draft.target)?.prompt === send.draft.text) {
          store.clearComposerContent(send.draft.target);
        }
        if (send.draft.draftId !== null) {
          markPromotedDraftThreadByRef(scopeThreadRef(environmentId, threadId));
        }
      }
    },
    (error: unknown) => console.warn("[send-outbox] could not read waiting messages", error),
  );
}

/** What the user answers with the messages that wait here. */
export const useAnswersOnTheWay = () =>
  answersOnTheWay(sendOutbox.useStore((state) => state.entries));

/** Waiting, failed and half-removed messages of a thread, oldest first. */
export function useWaitingMessages(environmentId: EnvironmentId, threadId: ThreadId) {
  const entries = sendOutbox.useStore((state) => state.entries);
  const waitingIds = sendOutbox.useStore((state) => state.waitingIds);
  return entries.filter(
    (entry) =>
      entry.environmentId === environmentId &&
      entry.threadId === threadId &&
      (waitingIds.has(entry.id) || entry.removing),
  );
}
