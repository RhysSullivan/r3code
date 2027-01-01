import { EnvironmentId, RunId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ChatNotificationPage } from "@t3tools/contracts/chatNotification";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it } from "vite-plus/test";

import { chatNotificationsRevision, createChatNotificationPages } from "./chatNotifications.ts";
import { createWorkDoneFeedAtoms } from "./workDone.ts";

const time = (minute: number) => `2026-12-28T20:${minute}:00.000Z`;

it("lists messages, cards and what else waits by time, under the name of their chat", () => {
  const page: ChatNotificationPage = {
    entries: [30, 10].map((minute) => ({
      id: `w${minute}`,
      threadId: ThreadId.make("tax"),
      items: [],
      createdAt: time(minute),
      updatedAt: time(minute),
    })),
    cards: [
      {
        requestId: RuntimeRequestId.make("deploy-card"),
        threadId: ThreadId.make("deploy"),
        itemId: null,
        kind: "approval",
        text: "Deploy?",
        updatedAt: time(20),
      },
    ],
    waits: [
      {
        requestId: RuntimeRequestId.make("workflow:run-1:approve"),
        threadId: ThreadId.make("workflow:run-1"),
        itemId: null,
        kind: "workflow",
        text: "Publish it today?",
        run: { id: "run-1", title: "Publish the video" },
        updatedAt: time(15),
      },
    ],
    chats: [
      { threadId: ThreadId.make("workflow:run-1"), title: "Publish the video" },
      { threadId: ThreadId.make("tax"), title: "Tax return" },
      { threadId: ThreadId.make("deploy"), title: "Deploy the site" },
    ],
    settledCount: 4,
  };
  const answers: Record<string, AsyncResult.AsyncResult<ChatNotificationPage, unknown>> = {
    here: AsyncResult.success(page),
    old: AsyncResult.failure(Cause.fail("404")),
  };
  const pageOf = createChatNotificationPages(({ environmentId }) =>
    Atom.make(answers[environmentId]!),
  );
  const feedAtoms = createWorkDoneFeedAtoms(({ environmentId, list = "active", before }) =>
    pageOf({ environmentId, list, before }),
  );
  using registry = Object.assign(AtomRegistry.make(), {
    [Symbol.dispose](this: AtomRegistry.AtomRegistry) {
      this.dispose();
    },
  });
  const feed = registry.get(
    feedAtoms(
      ["here", "old"].map((name) => ({
        key: `chats:${name}`,
        environmentId: EnvironmentId.make(name),
        chats: true,
        list: "active",
      })),
    ).feedAtom,
  );
  expect(feed.items.map(({ entry }) => [entry.id, "name" in entry && entry.name])).toEqual([
    ["w30", "Tax return"],
    ["deploy-card", "Deploy the site"],
    ["workflow:run-1:approve", "Publish the video"],
    ["w10", "Tax return"],
  ]);
  expect(feed).toMatchObject({ isLoading: false, hasMore: false, settledCount: 4 });
});

it("reads again once a chat has something else for the user, and not for its work", () => {
  type Shell = Parameters<typeof chatNotificationsRevision>[0][number];
  const shell = (fields: Partial<OrchestrationV2ThreadShell>) =>
    ({ id: ThreadId.make("tax"), pendingRuntimeRequest: null, ...fields }) as Shell;
  const waiting = { id: "w1", at: time(10), waits: true } as const;
  const revisions = [
    shell({}),
    shell({ status: "running" }),
    shell({ userNotification: waiting }),
    shell({ userNotification: { ...waiting, at: time(11) } }),
    shell({
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("card"),
      } as OrchestrationV2ThreadShell["pendingRuntimeRequest"],
    }),
    // Something to do outside of T3 Code, and a turn that was not allowed to go on.
    shell({
      pendingBackgroundTasks: [
        { kind: "command", taskId: "t1", needsUserAction: true, needsUserActionAt: time(10) },
      ],
    }),
    shell({ latestRunPermissionDenied: true, latestRunId: RunId.make("run") }),
  ].map((thread) => chatNotificationsRevision([thread]));
  expect(revisions[0]).toBe(revisions[1]);
  expect(new Set(revisions).size).toBe(6);
});
