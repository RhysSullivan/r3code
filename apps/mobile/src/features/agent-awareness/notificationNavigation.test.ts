import { answerInMessage } from "@t3tools/client-runtime/state/thread-answers";
import { pendingThreadMessageJump } from "@t3tools/client-runtime/thread-message-jump";
import type { NotificationResponse } from "expo-notifications";
import * as Notifications from "expo-notifications";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { consumeAndroidLaunchIntent } from "../../native/androidLaunchIntent";
import { draftKeyOfQueuedMessage, type QueuedThreadMessage } from "../../state/thread-outbox-model";
import { setAndroidThreadOnScreen } from "./androidNotifications";
import {
  installAgentNotificationNavigation,
  setAgentNotificationPathname,
} from "./notificationNavigation";
import { consumeLastAgentNotificationResponse } from "./notificationResponseConsumer";

import {
  extractAgentNotificationDeepLink,
  routeAgentNotificationResponseOnce,
} from "./notificationPayload";
import { pendingThreadAnswer } from "../threads/threadAnswer";

const readyQueue = vi.hoisted(() => [] as Array<() => void>);

vi.mock("expo-notifications", () => ({
  setNotificationHandler: vi.fn(),
  setNotificationCategoryAsync: vi.fn(async () => {}),
  addNotificationResponseReceivedListener: vi.fn(() => ({ remove: vi.fn() })),
  getLastNotificationResponseAsync: vi.fn(),
  clearLastNotificationResponseAsync: vi.fn(),
}));
const enqueue = vi.hoisted(() => vi.fn(async (_message: QueuedThreadMessage) => {}));
vi.mock("../../state/thread-outbox", () => ({ enqueueThreadOutboxMessage: enqueue }));
const restore = vi.hoisted(() =>
  vi.fn(async (_draftKey: string, _content: { text: string }) => {}),
);
vi.mock("../../state/use-composer-drafts", () => ({ mergeComposerDraftContent: restore }));
vi.mock("../../state/open-reply", () => ({
  closeReply: vi.fn(),
  openReply: vi.fn(),
  showUnsentReply: vi.fn(),
}));
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("gt-react-native", () => ({
  getMessages: async () => String,
  msg: () => String,
}));
vi.mock("../../lib/rootNavigation", () => ({
  whenRootNavigationReady: (callback: () => void) => {
    readyQueue.push(callback);
  },
}));
vi.mock("../../native/androidLaunchIntent", () => ({
  consumeAndroidLaunchIntent: vi.fn(),
}));
vi.mock("./androidNotifications", () => ({ setAndroidThreadOnScreen: vi.fn() }));

function responseWithData(data: Record<string, unknown>, identifier = "notification-1") {
  return {
    notification: {
      request: {
        identifier,
        content: {
          data,
        },
      },
    },
  };
}

afterEach(() => {
  readyQueue.length = 0;
  vi.restoreAllMocks();
});

describe("extractAgentNotificationDeepLink", () => {
  it("uses explicit deep links from APNs payload data", () => {
    expect(
      extractAgentNotificationDeepLink(
        responseWithData({
          deepLink: "/threads/env/thread",
          environmentId: "ignored",
          threadId: "ignored",
        }),
      ),
    ).toBe("/threads/env/thread");
  });

  it("falls back to the thread route from environment and thread ids", () => {
    expect(
      extractAgentNotificationDeepLink(
        responseWithData({
          environmentId: "env 1",
          threadId: "thread/2",
        }),
      ),
    ).toBe("/threads/env%201/thread%2F2");
  });

  it("ignores malformed or external links", () => {
    expect(
      extractAgentNotificationDeepLink(responseWithData({ deepLink: "https://example.com" })),
    ).toBeNull();
    expect(
      extractAgentNotificationDeepLink(responseWithData({ deepLink: "/settings" })),
    ).toBeNull();
    expect(
      extractAgentNotificationDeepLink(responseWithData({ deepLink: "//example.com" })),
    ).toBeNull();
    expect(
      extractAgentNotificationDeepLink(responseWithData({ deepLink: "/threads/env/thread?x=1" })),
    ).toBeNull();
    expect(extractAgentNotificationDeepLink({})).toBeNull();
  });
});

describe("routeAgentNotificationResponseOnce", () => {
  it("retries a failed initial response and deduplicates it after navigation succeeds", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const response = responseWithData({ deepLink: "/threads/env/thread" }) as NotificationResponse;
    const handledResponses = new Map();
    const navigate = vi.fn().mockImplementationOnce(() => {
      throw new Error("navigation not ready");
    });
    const clearLastResponse = vi.fn(() => Promise.resolve());
    const consume = () =>
      consumeLastAgentNotificationResponse({
        getLastResponse: () => Promise.resolve(response),
        clearLastResponse,
        handleResponse: (response) =>
          routeAgentNotificationResponseOnce({
            handledResponses,
            response,
            navigate,
            sendReply: vi.fn(),
          }),
      });

    await consume();
    expect(handledResponses.size).toBe(0);
    expect(clearLastResponse).not.toHaveBeenCalled();

    await consume();
    expect(navigate).toHaveBeenCalledTimes(2);
    expect(navigate).toHaveBeenLastCalledWith("/threads/env/thread");
    expect(clearLastResponse).toHaveBeenCalledOnce();

    routeAgentNotificationResponseOnce({
      handledResponses,
      response,
      navigate,
      sendReply: vi.fn(),
    });
    expect(navigate).toHaveBeenCalledTimes(2);
  });
});

describe("an alert whose place newer word on the same thing took", () => {
  const alertOf = (date: number, messageId: string, answer: Record<string, unknown> = {}) => {
    const { notification } = responseWithData(
      { environmentId: "env", threadId: "chat", messageId },
      "alert-1",
    );
    const { request } = notification;
    return {
      ...answer,
      notification: {
        date,
        request: { ...request, content: { ...request.content, title: "Send the invoice?" } },
      },
    } as unknown as NotificationResponse;
  };
  const respond = () => {
    vi.mocked(Notifications.getLastNotificationResponseAsync).mockReset().mockResolvedValue(null);
    const navigate = vi.fn();
    installAgentNotificationNavigation(navigate);
    const handle = vi
      .mocked(Notifications.addNotificationResponseReceivedListener)
      .mock.calls.at(-1)![0];
    return { navigate, handle };
  };

  it("opens its chat each time, once per tap", () => {
    const { navigate, handle } = respond();
    handle(alertOf(1, "first"));
    handle(alertOf(1, "first"));
    expect(navigate).toHaveBeenCalledTimes(1);
    handle(alertOf(2, "second"));
    expect(navigate).toHaveBeenCalledTimes(2);
    expect(pendingThreadMessageJump("env:chat")).toBe("second");
  });

  it("sends each reply written in it, tied to the message it was about", () => {
    enqueue.mockClear();
    const { navigate, handle } = respond();
    const reply = { actionIdentifier: "reply", userText: " Yes, send it " };
    handle(alertOf(1, "first", reply));
    handle(alertOf(1, "first", reply));
    handle(alertOf(2, "second", { ...reply, userText: "No" }));
    const sent = enqueue.mock.calls.map(([message]) => message);
    expect(sent.map((message) => [...answerInMessage(message)!.to])).toEqual([
      ["first"],
      ["second"],
    ]);
    expect(sent[0]!.text).toMatch(/\) Yes, send it$/u);
    expect(new Set(sent.map(({ commandId }) => commandId)).size).toBe(2);
    expect(navigate).toHaveBeenCalledTimes(2);
    // One that cannot be sent goes back to where that message is answered.
    expect(sent.map(draftKeyOfQueuedMessage)).toEqual([
      "env:chat~reply~first",
      "env:chat~reply~second",
    ]);
  });

  it("keeps a reply it could not save in the draft of what it answers", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    enqueue.mockClear().mockRejectedValueOnce(new Error("disk full"));
    restore.mockClear();
    const { handle } = respond();
    handle(alertOf(1, "first", { actionIdentifier: "reply", userText: "Yes" }));
    await vi.waitFor(() => expect(restore).toHaveBeenCalledOnce());
    const [draftKey, content] = restore.mock.calls[0]!;
    expect(draftKey).toBe("env:chat~reply~first");
    expect(content.text).toMatch(/\) Yes$/u);
  });
});

it("keeps a reply that started the app until it is saved", async () => {
  const response = {
    ...responseWithData({ environmentId: "env", threadId: "chat", messageId: "cold" }, "cold"),
    actionIdentifier: "reply",
    userText: "Yes",
  } as unknown as NotificationResponse;
  const steps: string[] = [];
  enqueue.mockClear().mockImplementationOnce(async () => {
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
    steps.push("saved");
  });
  vi.mocked(Notifications.getLastNotificationResponseAsync).mockReset().mockResolvedValue(response);
  const isCleared = new Promise<void>((resolve) => {
    vi.mocked(Notifications.clearLastNotificationResponseAsync)
      .mockReset()
      .mockImplementation(async () => {
        steps.push("cleared");
        resolve();
      });
  });
  installAgentNotificationNavigation(vi.fn());
  // The listener can get the same reply.
  vi.mocked(Notifications.addNotificationResponseReceivedListener).mock.calls.at(-1)![0](response);
  await isCleared;
  expect(steps).toEqual(["saved", "cleared"]);
  expect(enqueue).toHaveBeenCalledOnce();
});

it("leaves a reply alone that came in while an earlier one was saved", async () => {
  const [first, second] = ["first", "second"].map(
    (identifier) =>
      ({
        ...responseWithData({ environmentId: "env", threadId: "chat", messageId: "m" }, identifier),
        actionIdentifier: "reply",
        userText: "Yes",
      }) as unknown as NotificationResponse,
  );
  const clearLastResponse = vi.fn(async () => {});
  await consumeLastAgentNotificationResponse({
    getLastResponse: vi.fn().mockResolvedValueOnce(first).mockResolvedValue(second),
    clearLastResponse,
    handleResponse: async () => {},
  });
  expect(clearLastResponse).not.toHaveBeenCalled();
});

describe("installAgentNotificationNavigation", () => {
  const flushReady = () => {
    for (const callback of readyQueue.splice(0)) callback();
  };

  it.each([false, true])(
    "waits for root navigation readiness to consume the cold-start notification intent and keeps routing when cleanup rejects: %s",
    async (cleanupRejects) => {
      const response = responseWithData({ deepLink: "/threads/env/cold" }) as NotificationResponse;
      const getLastResponse = vi.mocked(Notifications.getLastNotificationResponseAsync);
      const clearLastResponse = vi.mocked(Notifications.clearLastNotificationResponseAsync);
      const consumeLaunchIntent = vi.mocked(consumeAndroidLaunchIntent);
      getLastResponse.mockReset().mockResolvedValue(response);
      clearLastResponse.mockReset().mockResolvedValue();
      consumeLaunchIntent.mockReset().mockImplementation(async () => {
        if (cleanupRejects) throw new Error("native bridge failed");
        return true;
      });
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const navigate = vi.fn();
      const dispose = installAgentNotificationNavigation(navigate);

      try {
        await getLastResponse.mock.results[0]!.value;
        expect(navigate).toHaveBeenCalledExactlyOnceWith("/threads/env/cold");
        expect(clearLastResponse).toHaveBeenCalledOnce();
        expect(consumeLaunchIntent).not.toHaveBeenCalled();

        await clearLastResponse.mock.results[0]!.value;
        await Promise.resolve();
        expect(consumeLaunchIntent).not.toHaveBeenCalled();

        flushReady();
        expect(consumeLaunchIntent).toHaveBeenCalledExactlyOnceWith("notification");
        await consumeLaunchIntent.mock.results[0]!.value.catch(() => {});
        expect(warn).toHaveBeenCalledTimes(cleanupRejects ? 1 : 0);

        const handleResponse = vi
          .mocked(Notifications.addNotificationResponseReceivedListener)
          .mock.calls.at(-1)![0];
        handleResponse(response);
        expect(navigate).toHaveBeenCalledTimes(1);
        handleResponse(
          responseWithData(
            { deepLink: "/threads/env/warm" },
            "notification-2",
          ) as NotificationResponse,
        );
        expect(navigate).toHaveBeenCalledTimes(2);
        expect(navigate).toHaveBeenLastCalledWith("/threads/env/warm");
      } finally {
        dispose();
      }
    },
  );

  it("keeps only the open thread's alerts quiet when its id has a colon", async () => {
    vi.mocked(Notifications.getLastNotificationResponseAsync).mockReset().mockResolvedValue(null);
    const dispose = installAgentNotificationNavigation(vi.fn());
    const { handleNotification } = vi
      .mocked(Notifications.setNotificationHandler)
      .mock.calls.at(-1)![0]!;
    const showsBanner = async (threadId: string) => {
      const deepLink = `/threads/env/${encodeURIComponent(threadId)}`;
      const { notification } = responseWithData({ deepLink }) as NotificationResponse;
      return (await handleNotification(notification)).shouldShowBanner;
    };

    try {
      setAgentNotificationPathname("/threads/env/mcp:launch:1/files");
      expect(setAndroidThreadOnScreen).toHaveBeenLastCalledWith("/threads/env/mcp%3Alaunch%3A1");
      expect(await showsBanner("mcp:launch:1")).toBe(false);
      expect(await showsBanner("mcp:launch:2")).toBe(true);

      // React Navigation's path while the side inspector is open on a wide layout.
      setAgentNotificationPathname("/threads/env/mcp:launch:1?inspector=%5Bobject%20Object%5D");
      expect(await showsBanner("mcp:launch:1")).toBe(false);
      expect(await showsBanner("mcp:launch:2")).toBe(true);

      setAgentNotificationPathname("/");
      expect(await showsBanner("mcp:launch:1")).toBe(true);
    } finally {
      setAgentNotificationPathname("/");
      dispose();
    }
  });

  it("skips consuming the cold-start notification intent if disposed before root navigation is ready", async () => {
    const response = responseWithData({
      deepLink: "/threads/env/disposed",
    }) as NotificationResponse;
    const getLastResponse = vi.mocked(Notifications.getLastNotificationResponseAsync);
    const clearLastResponse = vi.mocked(Notifications.clearLastNotificationResponseAsync);
    const consumeLaunchIntent = vi.mocked(consumeAndroidLaunchIntent);
    getLastResponse.mockReset().mockResolvedValue(response);
    clearLastResponse.mockReset().mockResolvedValue();
    consumeLaunchIntent.mockReset().mockResolvedValue(true);

    const navigate = vi.fn();
    const disposeAfterClear = installAgentNotificationNavigation(navigate);
    await getLastResponse.mock.results[0]!.value;
    await clearLastResponse.mock.results[0]!.value;
    await Promise.resolve();
    expect(consumeLaunchIntent).not.toHaveBeenCalled();

    disposeAfterClear();
    flushReady();
    expect(consumeLaunchIntent).not.toHaveBeenCalled();

    let resolveClear!: () => void;
    getLastResponse.mockReset().mockResolvedValue(response);
    clearLastResponse.mockReset().mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveClear = resolve;
        }),
    );
    consumeLaunchIntent.mockReset().mockResolvedValue(true);

    const disposeDuringClear = installAgentNotificationNavigation(navigate);
    await getLastResponse.mock.results[0]!.value;
    disposeDuringClear();
    resolveClear();
    await clearLastResponse.mock.results[0]!.value;
    await Promise.resolve();
    expect(readyQueue).toHaveLength(0);
    flushReady();
    expect(consumeLaunchIntent).not.toHaveBeenCalled();
  });
});

it("opens the message an alert of a machine itself is about", () => {
  const navigate = vi.fn();
  const data = { environmentId: "studio", threadId: "main", messageId: "item-1", alertId: "a" };
  routeAgentNotificationResponseOnce({
    handledResponses: new Map(),
    response: {
      notification: { request: { identifier: "a", content: { data, title: "Order the hoses?" } } },
    },
    navigate,
    sendReply: vi.fn(),
  });
  expect(navigate).toHaveBeenCalledWith("/threads/studio/main");
  expect(pendingThreadMessageJump("studio:main")).toBe("item-1");
  // The answer is tied to it at once, before the message itself has loaded.
  expect(pendingThreadAnswer("studio:main", undefined)).toMatchObject({
    alert: { messageId: "item-1", title: "Order the hoses?" },
    raisesKeyboard: false,
  });
  // Several at once have no chat of their own, so they open the list.
  routeAgentNotificationResponseOnce({
    handledResponses: new Map(),
    response: responseWithData({ environmentId: "studio", opens: "notifications", alertId: "b" }),
    navigate,
    sendReply: vi.fn(),
  });
  expect(navigate).toHaveBeenLastCalledWith("/");
});
