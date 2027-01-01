import { useAtomValue } from "@effect/atom-react";
import type { PendingUserInputDraftAnswer } from "@t3tools/client-runtime/state/pending-user-input";
import {
  questionAttachmentDraftKey,
  questionAttachmentDraftPrefix,
} from "@t3tools/client-runtime/state/question-attachment-draft-key";
import {
  onThreadRequestsResolved,
  resolvedQuestionDraftKeys,
  type ThreadPendingUserInput,
  type ThreadUserInputQuestion,
} from "@t3tools/client-runtime/state/thread-requests";
import { PROVIDER_SEND_TURN_MAX_ATTACHMENTS } from "@t3tools/contracts/chatAttachment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { UserInputAttachments } from "@t3tools/contracts/providerPolicy";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { useMemo } from "react";

import { m as mNow } from "../i18n/messages.ts";
import { alert } from "../ui/uikit.ts";
import {
  attachmentImportKeysAtom,
  attachmentsUploadedAtom,
  clearDraftAttachments,
  draftAttachmentKeysAtom,
  draftAttachmentsAtom,
  draftImportsPending,
  draftImportsPendingAtom,
  moveDraftAttachments,
  readDraftAttachments,
  uploadAttachmentsForSend,
} from "./composerAttachments.ts";
import { waitForComposerDraftsLoaded } from "./composerDrafts.ts";
import { appAtomRegistry } from "./registry.ts";

type AnswerDrafts = Record<string, PendingUserInputDraftAnswer>;
type Request = Pick<ThreadPendingUserInput, "requestId"> & {
  readonly questions: ReadonlyArray<Pick<ThreadUserInputQuestion, "id">>;
};

export function questionDraftKey(ref: ScopedThreadRef, request: Request, questionId: string) {
  return questionAttachmentDraftKey(ref.environmentId, ref.threadId, request.requestId, questionId);
}

const threadDraftKey = ({ environmentId, threadId }: ScopedThreadRef) =>
  `${environmentId}:${threadId}`;

/** How many files each answer has, and whether one of them still holds the answer back. */
function attachmentStates(
  get: <A>(atom: Atom.Atom<A>) => A,
  ref: ScopedThreadRef,
  request: Request,
): AnswerDrafts {
  return Object.fromEntries(
    request.questions.map(({ id }) => {
      const key = questionDraftKey(ref, request, id);
      const attachmentCount = get(draftAttachmentsAtom(key)).length;
      const attachmentsBlocked =
        get(draftImportsPendingAtom(key)) || !get(attachmentsUploadedAtom(key));
      return [id, { attachmentCount, attachmentsBlocked }];
    }),
  );
}

const withAttachments = (drafts: AnswerDrafts, states: AnswerDrafts): AnswerDrafts =>
  Object.fromEntries(
    Object.entries(states).map(([id, state]) => [id, { ...drafts[id], ...state }]),
  );

/** `drafts` with what is attached to each answer, which waits until its files are uploaded. */
export function readAnswerDrafts(ref: ScopedThreadRef, request: Request, drafts: AnswerDrafts) {
  const states = attachmentStates((atom) => appAtomRegistry.get(atom), ref, request);
  return withAttachments(drafts, states);
}

/** `readAnswerDrafts` for a card on screen. */
export function useAnswerDrafts(ref: ScopedThreadRef, request: Request, drafts: AnswerDrafts) {
  const { environmentId, threadId } = ref;
  const states = useMemo(
    () => Atom.make((get) => attachmentStates(get, { environmentId, threadId }, request)),
    [environmentId, threadId, request],
  );
  return withAttachments(drafts, useAtomValue(states));
}

/** The files of the request's other answers, which share the message's limit. */
export function otherAnswersAttachmentCount(
  ref: ScopedThreadRef,
  request: Request,
  questionId: string,
): number {
  return request.questions.reduce(
    (count, { id }) =>
      id === questionId
        ? count
        : count + readDraftAttachments(questionDraftKey(ref, request, id)).length,
    0,
  );
}

/**
 * An option replaces the custom answer, which can be files alone. Left on the question they would
 * be sent with the option, so they move to the thread's composer. False while they cannot: still
 * being prepared, or no room there.
 */
export function setQuestionAttachmentsAside(
  ref: ScopedThreadRef,
  request: Request,
  questionId: string,
): boolean {
  const key = questionDraftKey(ref, request, questionId);
  if (draftImportsPending(key)) {
    alert(mNow(msg("Attachments are not ready")), "");
    return false;
  }
  const threadKey = threadDraftKey(ref);
  const attachments = readDraftAttachments(key);
  if (attachments.length === 0) return true;
  if (
    attachments.length + readDraftAttachments(threadKey).length >
    PROVIDER_SEND_TURN_MAX_ATTACHMENTS
  ) {
    alert(mNow(msg("Too many attachments")), "");
    return false;
  }
  moveDraftAttachments(key, threadKey, ref.environmentId);
  return true;
}

/** The request's files as its answer names them; null, once the user was told, when they are not. */
export async function uploadedQuestionAttachments(
  ref: ScopedThreadRef,
  request: Request,
): Promise<UserInputAttachments | null> {
  const uploads = await Promise.all(
    request.questions.map(async ({ id }) => {
      const attachments = readDraftAttachments(questionDraftKey(ref, request, id));
      return { id, result: await uploadAttachmentsForSend(ref.environmentId, attachments) };
    }),
  );
  const byQuestion: Record<string, UserInputAttachments[string]> = {};
  for (const { id, result } of uploads) {
    if (result._tag === "Failed") {
      alert(mNow(msg("Attachments are not ready")), result.message);
      return null;
    }
    if (result.references.length > 0) byQuestion[id] = result.references;
  }
  return byQuestion;
}

/** Drops the files of an accepted answer before the push that resolves its request lands. */
export function clearQuestionAttachments(ref: ScopedThreadRef, request: Request): void {
  for (const { id } of request.questions) {
    clearDraftAttachments(questionDraftKey(ref, request, id), ref.environmentId);
  }
}

// Files of a question that closed without an answer were never sent, so they move to the composer.
onThreadRequestsResolved(({ environmentId, threadId, pendingRequestIds, unansweredRequestIds }) => {
  void waitForComposerDraftsLoaded().then(() => {
    const prefix = questionAttachmentDraftPrefix(environmentId, threadId);
    const resolved = resolvedQuestionDraftKeys(
      new Set([
        ...appAtomRegistry.get(draftAttachmentKeysAtom),
        ...appAtomRegistry.get(attachmentImportKeysAtom),
      ]),
      prefix,
      pendingRequestIds,
    );
    const answered = new Set(resolvedQuestionDraftKeys(resolved, prefix, unansweredRequestIds));
    for (const key of resolved) {
      if (answered.has(key)) clearDraftAttachments(key, environmentId);
      else moveDraftAttachments(key, threadDraftKey({ environmentId, threadId }), environmentId);
    }
  });
});
