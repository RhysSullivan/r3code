import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  responsibilityDraft,
  responsibilityHandlerName,
  type ResponsibilityPanelItem,
  type ResponsibilityPlace,
  responsibilityTarget,
} from "@t3tools/client-runtime/responsibilities";
import type { SideThreadOpenIntent } from "@t3tools/client-runtime/side-thread";
import type { TopicProject } from "@t3tools/client-runtime/topic-projects";
import { requestThreadMessageJump } from "@t3tools/client-runtime/thread-message-jump";
import { TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { MessageSubject } from "@t3tools/shared/messageSubject";
import { useNavigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { captureAssistantMessageOpening } from "../../lib/assistantTextSelection";
import { responseContextRecord } from "../../lib/composerContextRecords";
import { openLinkedThreadRead, openSideThread } from "../../lib/sideChatPane";
import { rememberCameFrom } from "../../lib/topicProjects";
import { closeReply, placeReply } from "../../lib/placeReply";
import { followProjectList } from "../../lib/projectList";
import { selectThreadPanelOpen, useRightPanelStore } from "../../rightPanelStore";
import { useConnectedEnvironmentIds } from "../../state/environments";
import { buildThreadRouteParams } from "../../threadRoutes";
import { focusOpenedPanelThread } from "../chat/ThreadSubagentsPanel";
import { toastManager } from "../ui/toast";
import type { LoadedResponsibilities } from "./ResponsibilitySources";

type EntryItem = Extract<ResponsibilityPanelItem, { readonly type: "entry" }>;

/** What ties an answer to the captain's message it answers, as the message's own reply button does. */
export function replyTo(
  place: Pick<
    Extract<ResponsibilityPlace, { type: "message" }>,
    "by" | "text" | "threadRef" | "messageId"
  >,
) {
  const opening = place.by === "captain" ? captureAssistantMessageOpening(null, place.text) : null;
  return opening === null
    ? null
    : responseContextRecord({
        citation: { version: 1, ...place.threadRef, messageId: place.messageId, ...opening },
        itemId: TurnItemId.make(place.messageId),
        subagents: [],
      });
}

/** Wide enough to see the chat move while the list lies over a part of it. */
const ROOM_FOR_LIST = "(min-width: 600px)";

/** Takes the user to where an entry can be acted on or looked at. */
export function useOpenResponsibility(input: {
  /** The chat whose panel this is. */
  readonly hostRef: ScopedThreadRef;
  /** The chat of the project whose list it is. */
  readonly listRef: ScopedThreadRef;
  readonly project: Pick<TopicProject, "slug">;
  readonly onAnswer: () => void;
  readonly onShowEnd: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const connected = useConnectedEnvironmentIds();
  const { hostRef, listRef, onAnswer, onShowEnd } = input;
  // Kept for the panel's rows, which then say where they lead instead.
  const [missing, setMissing] = useState<ReadonlySet<string>>(new Set());

  const showChat = (ref: ScopedThreadRef) =>
    void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });

  const openThread = (
    threadRef: ScopedThreadRef,
    title: string | null,
    source: LoadedResponsibilities,
    intent: SideThreadOpenIntent,
    answers = false,
  ) => {
    // A plain click keeps the chat on screen, as it does for the captain's other threads.
    const asked = intent === "primary" ? "panel" : intent === "alternate" ? "main" : intent;
    const { environmentId } = source.project.chatRef;
    if (threadRef.environmentId !== environmentId && !connected.includes(threadRef.environmentId)) {
      openLinkedThreadRead({
        panelRef: hostRef,
        target: {
          ...threadRef,
          viaEnvironmentId: environmentId,
          label: source.links.get(threadRef.environmentId) ?? "",
          title,
        },
        intent: asked,
        navigate,
      });
      return;
    }
    const place = openSideThread({
      threadRef,
      panelRef: hostRef,
      intent: asked,
      navigate: showChat,
    });
    if (answers && place === "panel") focusOpenedPanelThread(hostRef, threadRef.threadId);
  };

  const openPlace = (
    place: ResponsibilityPlace,
    source: LoadedResponsibilities,
    options: {
      readonly intent: SideThreadOpenIntent;
      readonly answers: boolean;
      readonly title: string;
      /** What to open the message at. */
      readonly about?: MessageSubject;
      readonly onMissing?: () => void;
    },
  ) => {
    // Whatever an earlier click tied to a draft is not what this one is about.
    closeReply();
    if (place.type === "thread") {
      const title = place.handler === null ? null : responsibilityHandlerName(place.handler, m);
      openThread(place.threadRef, title, source, options.intent, options.answers);
      return;
    }
    const threadRef = place.type === "chat" ? source.project.chatRef : place.threadRef;
    const isHere = scopedThreadKey(threadRef) === scopedThreadKey(hostRef);
    if (place.type === "message") {
      requestThreadMessageJump(scopedThreadKey(threadRef), place.messageId, {
        onMissing: options.onMissing,
        known: { messageId: place.messageId, text: place.text, at: place.sentAt, by: place.by },
        ...(place.by === "captain" && options.about !== undefined ? { about: options.about } : {}),
      });
    } else if (isHere) onShowEnd();
    const question = options.answers && place.type === "message" ? replyTo(place) : null;
    /** An answer or an entry's name left in the draft from an earlier click is about something else. */
    const startDraft = () => {
      const drafts = useComposerDraftStore.getState();
      const draft = drafts.getComposerDraft(threadRef)?.prompt ?? "";
      const next = responsibilityDraft(draft, place.type === "chat" ? options.title : null);
      if (next === draft) return;
      if (place.type === "chat") drafts.setReplyTo(threadRef, null);
      drafts.setPrompt(threadRef, next);
    };
    const writes = options.answers || place.type === "chat";
    const panels = useRightPanelStore.getState();
    const isOverChat = selectThreadPanelOpen(
      panels.threadPanelVisibilityByThreadKey,
      hostRef,
      "popover",
    );
    const staysOverChat = isOverChat && window.matchMedia(ROOM_FOR_LIST).matches;
    if (isHere) {
      if (staysOverChat) {
        // The next click may be on another line, so the focus stays here too.
        if (question !== null) placeReply(threadRef, question);
        if (writes) startDraft();
        return;
      }
      // On a phone the panel covers the chat.
      panels.setThreadPanelOpen(hostRef, "popover", false);
      if (question !== null) placeReply(threadRef, question);
      if (writes) {
        startDraft();
        onAnswer();
      }
      return;
    }
    if (question !== null) placeReply(threadRef, question);
    if (writes) startDraft();
    rememberCameFrom(source.project.slug, input.project.slug);
    if (scopedThreadKey(threadRef) !== scopedThreadKey(listRef)) {
      followProjectList(listRef, threadRef);
    }
    // Every chat remembers for itself whether its panel is open.
    if (staysOverChat) panels.setThreadPanelOpen(threadRef, "popover", true);
    showChat(threadRef);
  };

  const open = (
    { view }: Pick<EntryItem, "view">,
    source: LoadedResponsibilities,
    intent: SideThreadOpenIntent,
    gone: ReadonlySet<string> = missing,
  ) => {
    const { place, answers, isFallback } = responsibilityTarget(view, {
      ...source.reach,
      missing: gone,
    });
    if (isFallback) {
      toastManager.add({
        type: "info",
        title: gt`This is the next best place`,
        description: gt`The thread or message this led to is gone or out of reach.`,
      });
    }
    openPlace(place, source, {
      intent,
      answers,
      title: view.entry.title,
      about: {
        title: view.entry.title,
        ...("history" in view.entry ? { note: view.entry.note } : {}),
      },
      onMissing: () => {
        if (place.type !== "message") return;
        const now = new Set(gone).add(place.messageId);
        // The draft must not go on answering a message nobody can read.
        if (answers) closeReply();
        setMissing(now);
        open({ view }, source, intent, now);
      },
    });
  };

  return { missing, open, openPlace, openThread };
}
