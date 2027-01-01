import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ChatNotificationPage } from "@t3tools/contracts/chatNotification";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { workDoneListedAt } from "@t3tools/contracts/workDoneEntry";
import type * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as Atom from "effect/reactivity/Atom";

import { perRow } from "./state/perRow.ts";
import { createMachinePages, type MachinePageTarget } from "./workDone.ts";

type NotifyingThread = Pick<
  OrchestrationV2ThreadShell,
  | "id"
  | "userNotification"
  | "pendingRuntimeRequest"
  | "pendingBackgroundTasks"
  | "latestRunPermissionDenied"
  | "latestRunId"
>;

const threadNotificationRevision = perRow((thread: NotifyingThread): string | null => {
  const { id, userNotification, pendingRuntimeRequest: card } = thread;
  const actions = (thread.pendingBackgroundTasks ?? []).flatMap(
    ({ needsUserAction, needsUserActionAt }) =>
      needsUserAction === true ? [needsUserActionAt ?? ""] : [],
  );
  const blocked = thread.latestRunPermissionDenied === true ? thread.latestRunId : undefined;
  return userNotification === undefined &&
    card === null &&
    actions.length === 0 &&
    blocked === undefined
    ? null
    : [
        id,
        userNotification?.id,
        userNotification?.at,
        userNotification?.waits,
        userNotification?.settled,
        userNotification?.open,
        ...(userNotification?.needs ?? []).map(({ messageId, kind }) => `${messageId}=${kind}`),
        userNotification?.title,
        userNotification?.news?.at,
        card?.id,
        ...actions,
        blocked,
      ].join(":");
});

/** Changes when a chat has something else for the user, or anything else waits for them in it. */
export const chatNotificationsRevision = (threads: ReadonlyArray<NotifyingThread>): string =>
  threads
    .map(threadNotificationRevision)
    .filter((revision) => revision !== null)
    .sort()
    .join();

/** What agents of a machine's ordinary chats sent the user, and what waits for them in any chat. */
export const createChatNotificationPages = (
  queryAtom: (
    target: MachinePageTarget,
  ) => Atom.Atom<AsyncResult.AsyncResult<ChatNotificationPage, unknown>>,
) =>
  createMachinePages(
    queryAtom,
    ({ entries, cards, waits = [], chats, next, settledCount }, { environmentId, list }) => {
      const titles = new Map(chats.map(({ threadId, title }) => [threadId, title]));
      const placed = <Entry extends { readonly threadId: ThreadId }>(entry: Entry) => ({
        ...entry,
        environmentId,
        name: titles.get(entry.threadId) ?? "",
      });
      return {
        next,
        settledCount,
        entries: [
          ...entries.map(placed),
          ...[...cards, ...waits].map((card) => ({ ...placed(card), id: card.requestId })),
        ].sort((left, right) =>
          workDoneListedAt(right, list).localeCompare(workDoneListedAt(left, list)),
        ),
      };
    },
  );
