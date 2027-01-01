import {
  PUSH_REPLY_ACTION,
  type PushReply,
} from "@t3tools/client-runtime/push/notification-payload";
import {
  finishThreadMessageJump,
  pendingThreadMessageJump,
} from "@t3tools/client-runtime/thread-message-jump";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";

import type { AppLink } from "../../navigation/appLinks.ts";
import { createNotificationResponseHandler } from "./notificationResponse.logic.ts";

const environmentId = EnvironmentId.make("env");
const response = (identifier: string, more: object = {}, data: object = {}) =>
  JSON.stringify({
    actionIdentifier: "com.apple.UNNotificationDefaultActionIdentifier",
    notification: {
      date: 1,
      request: {
        identifier,
        content: {
          title: "Ship it?",
          data: { environmentId, alertId: identifier, threadId: "chat", messageId: "m1", ...data },
        },
      },
    },
    ...more,
  });
const reply = (identifier: string) =>
  response(identifier, { actionIdentifier: PUSH_REPLY_ACTION, userText: " Yes, go " });
const chat: AppLink = { kind: "thread", environmentId, threadId: "chat" };

it("opens a tapped alert's chat at its message, once, and the list for several", () => {
  const opened: Array<AppLink> = [];
  const answered = vi.fn();
  const respond = createNotificationResponseHandler({
    open: (link) => opened.push(link),
    answer: answered,
    sendReply: async () => {},
  });
  respond(response("a"));
  respond(response("a"));
  expect(opened).toEqual([chat]);
  expect(pendingThreadMessageJump("env:chat")).toBe("m1");
  finishThreadMessageJump("env:chat");
  // What is written there next goes into the draft for this message.
  expect(answered.mock.calls).toEqual([
    [
      "env:chat",
      expect.objectContaining({ messageId: "m1", text: "Ship it?" }),
      { alert: { messageId: "m1", title: "Ship it?" } },
    ],
  ]);
  respond(response("b", {}, { opens: "notifications", threadId: undefined }));
  // As the relay's notifications come on Android.
  respond('{"environmentId":"env","threadId":"chat","deepLink":"/threads/env/chat"}');
  respond('{"deepLink":"/settings"}');
  respond('{"deepLink":"/settings","environmentId":"env","threadId":"chat"}');
  respond("not json");
  expect(opened).toEqual([chat, { kind: "chats" }, chat, chat]);
});

it("hands on a reply once, and does not open its draft", () => {
  const answered = vi.fn();
  const replies: Array<PushReply> = [];
  const respond = createNotificationResponseHandler({
    open: () => {},
    answer: answered,
    sendReply: async (sent) => void replies.push(sent),
  });
  respond(reply("a"));
  respond(reply("a"));
  expect(replies).toEqual([
    {
      alert: "a:1",
      environmentId,
      threadId: "chat",
      messageId: "m1",
      title: "Ship it?",
      text: "Yes, go",
    },
  ]);
  expect(answered).not.toHaveBeenCalled();
});
