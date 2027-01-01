import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { createAssistantTextSelector } from "@t3tools/shared/assistantCitations";

import { scopedThreadKey } from "../environment/scoped.ts";
import { requestThreadMessageJump } from "../threadMessageJump.ts";

// An alert here is a request as `expo-notifications` hands it over, which holds what iOS does.

/** The button of an alert that takes text. */
export const PUSH_REPLY_ACTION = "reply";

function dataFromNotificationResponse(response: unknown): Record<string, unknown> | null {
  if (typeof response !== "object" || response === null) {
    return null;
  }
  const notification = (response as { readonly notification?: unknown }).notification;
  if (typeof notification !== "object" || notification === null) {
    return null;
  }
  const request = (notification as { readonly request?: unknown }).request;
  if (typeof request !== "object" || request === null) {
    return null;
  }
  const content = (request as { readonly content?: unknown }).content;
  if (typeof content !== "object" || content === null) {
    return null;
  }
  const data = (content as { readonly data?: unknown }).data;
  return typeof data === "object" && data !== null ? (data as Record<string, unknown>) : null;
}

function identifierFromNotificationResponse(response: unknown): string | null {
  if (typeof response !== "object" || response === null) {
    return null;
  }
  const notification = (response as { readonly notification?: unknown }).notification;
  if (typeof notification !== "object" || notification === null) {
    return null;
  }
  const request = (notification as { readonly request?: unknown }).request;
  if (typeof request !== "object" || request === null) {
    return null;
  }
  const identifier = (request as { readonly identifier?: unknown }).identifier;
  return typeof identifier === "string" ? identifier : null;
}

function titleOfNotificationResponse(response: unknown): string | null {
  const { notification } = response as {
    readonly notification?: { readonly request?: { readonly content?: { title?: unknown } } };
  };
  const title = notification?.request?.content?.title;
  return typeof title === "string" && title.trim() !== "" ? title : null;
}

export function encodeThreadDeepLink(input: {
  readonly environmentId: string;
  readonly threadId: string;
}): string | null {
  if (input.environmentId.length === 0 || input.threadId.length === 0) {
    return null;
  }
  try {
    return `/threads/${encodeURIComponent(input.environmentId)}/${encodeURIComponent(input.threadId)}`;
  } catch {
    return null;
  }
}

function normalizeThreadDeepLink(value: string): string | null {
  if (
    value.trim() !== value ||
    value.startsWith("//") ||
    value.includes("?") ||
    value.includes("#")
  ) {
    return null;
  }

  const parts = value.split("/");
  if (parts.length !== 4 || parts[0] !== "" || parts[1] !== "threads") {
    return null;
  }

  try {
    return encodeThreadDeepLink({
      environmentId: decodeURIComponent(parts[2] ?? ""),
      threadId: decodeURIComponent(parts[3] ?? ""),
    });
  } catch {
    return null;
  }
}

export function extractAgentNotificationDeepLink(response: unknown): string | null {
  const data = dataFromNotificationResponse(response);
  // Several things at once. The list of them is on the first screen.
  if (data?.opens === "notifications") return "/";
  const deepLink = data?.deepLink;
  if (typeof deepLink === "string") {
    const normalizedDeepLink = normalizeThreadDeepLink(deepLink);
    if (normalizedDeepLink) {
      return normalizedDeepLink;
    }
  }

  const environmentId = data?.environmentId;
  const threadId = data?.threadId;
  if (typeof environmentId === "string" && typeof threadId === "string") {
    return encodeThreadDeepLink({ environmentId, threadId });
  }
  return null;
}

/** Shows the draft for the answer to an alert, or without a quote the chat's own. */
export type AnswerAlert = (
  threadKey: string,
  quote: AssistantCitation | null,
  options: { readonly alert: { readonly messageId: MessageId; readonly title: string } | null },
) => void;

/** An alert from a machine itself names the message it is about. */
function openAtMessage(response: unknown, answer: AnswerAlert | undefined): void {
  const data = dataFromNotificationResponse(response);
  const { environmentId, threadId, messageId } = data ?? {};
  if (
    typeof environmentId === "string" &&
    typeof threadId === "string" &&
    typeof messageId === "string" &&
    messageId !== ""
  ) {
    const threadKey = scopedThreadKey({
      environmentId: EnvironmentId.make(environmentId),
      threadId: ThreadId.make(threadId),
    });
    const opened = MessageId.make(messageId);
    requestThreadMessageJump(threadKey, opened);
    // Quoted by its title for now, so that nothing the user writes or sends before the message has
    // loaded goes into the chat's own draft, or out without saying what it answers.
    const title = titleOfNotificationResponse(response);
    const quote = title === null ? null : createAssistantTextSelector(title, 0, title.length);
    answer?.(
      threadKey,
      quote && {
        version: 1,
        environmentId: EnvironmentId.make(environmentId),
        threadId: ThreadId.make(threadId),
        messageId: opened,
        ...quote,
      },
      { alert: title === null ? null : { messageId: opened, title } },
    );
  }
}

/** What the user wrote back in the alert itself, without opening it. */
export interface PushReply {
  readonly alert: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly messageId: MessageId;
  readonly title: string;
  readonly text: string;
}

function replyInResponse(response: unknown): PushReply | null {
  const { actionIdentifier, userText, notification } = response as {
    readonly actionIdentifier?: unknown;
    readonly userText?: unknown;
    readonly notification?: { readonly request?: { readonly content?: { title?: unknown } } };
  };
  if (actionIdentifier !== PUSH_REPLY_ACTION || typeof userText !== "string") return null;
  const text = userText.trim();
  const { environmentId, threadId, messageId } = dataFromNotificationResponse(response) ?? {};
  const title = notification?.request?.content?.title;
  return text !== "" &&
    typeof environmentId === "string" &&
    typeof threadId === "string" &&
    typeof messageId === "string"
    ? {
        alert: responseKey(response) ?? "",
        environmentId: EnvironmentId.make(environmentId),
        threadId: ThreadId.make(threadId),
        messageId: MessageId.make(messageId),
        title: typeof title === "string" ? title : "",
        text,
      }
    : null;
}

/** Newer word on a thing takes the place of its alert on the phone, with the same identifier. */
export function responseKey(response: unknown): string | null {
  const identifier = identifierFromNotificationResponse(response);
  if (identifier === null) return null;
  const { date } = (response as { readonly notification: { readonly date?: unknown } })
    .notification;
  return typeof date === "number" ? `${identifier}:${date}` : identifier;
}

/** The alerts on the phone that a machine sent by itself. */
export const directAlertsShown = (
  notifications: ReadonlyArray<unknown>,
): ReadonlyArray<{
  readonly identifier: string;
  readonly environmentId: string;
  readonly alertId: string;
}> =>
  notifications.flatMap((notification) => {
    const identifier = identifierFromNotificationResponse({ notification });
    const { environmentId, alertId } = dataFromNotificationResponse({ notification }) ?? {};
    return identifier !== null && typeof environmentId === "string" && typeof alertId === "string"
      ? [{ identifier, environmentId, alertId }]
      : [];
  });

/** Hands on each response once, and says when a reply in it is saved. */
export const createNotificationResponseRouter =
  (options: {
    /** For an app whose chats keep a draft for each answer. */
    readonly answer?: AnswerAlert;
  }) =>
  (input: {
    readonly handledResponses: Map<string, Promise<void> | undefined>;
    readonly response: unknown;
    readonly navigate: (deepLink: string) => void;
    readonly sendReply: (reply: PushReply) => Promise<void>;
  }): Promise<void> | undefined => {
    const { handledResponses, response } = input;
    const key = responseKey(response);
    if (key && handledResponses.has(key)) return handledResponses.get(key);
    const deepLink = extractAgentNotificationDeepLink(response);
    let saved: Promise<void> | undefined;
    if (deepLink) {
      const reply = replyInResponse(response);
      if (reply) saved = input.sendReply(reply);
      else openAtMessage(response, options.answer);
      input.navigate(deepLink);
    }
    if (key) handledResponses.set(key, saved);
    return saved;
  };
