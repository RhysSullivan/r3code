import { activityFollowedAtom } from "@t3tools/client-runtime/activity-changes";
import {
  chatNotificationsRevision,
  createChatNotificationPages,
} from "@t3tools/client-runtime/chat-notifications";
import { executeConnectedEnvironmentHttpRequest } from "@t3tools/client-runtime/state/environmentHttpAuth";
import { persistQuery } from "@t3tools/client-runtime/state/query-persistence";
import {
  createEnvironmentCommand,
  createEnvironmentQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type ChatNotificationChange,
  ChatNotificationPage,
  type ChatNotificationQuery,
} from "@t3tools/contracts/chatNotification";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../connection/runtime";
import { environmentPresentations } from "../state/presentation";
import { serverEnvironment } from "../state/server";
import { environmentShell } from "../state/shell";

const REQUEST_TIMEOUT_MS = 15_000;
const REFRESH_MS = 60_000;

/** The machines that list what their ordinary chats have for the user, those that are away too. */
export const chatNotificationEnvironmentIdsAtom = Atom.make((get) =>
  [...get(environmentPresentations.serverConfigsAtom)].flatMap(([id, config]) =>
    config.environment.capabilities.chatNotifications === true ? [id] : [],
  ),
).pipe(Atom.withLabel("web:chat-notification-environments"));

/** Counts what the user did here, which their machine tells nobody. */
const changesAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(0).pipe(
    Atom.keepAlive,
    Atom.withLabel(`web:chat-notification-changes:${environmentId}`),
  ),
);

/** How many workflows wait for the user, which the chats do not say. */
const waitingWorkflowsAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const config = get(environmentPresentations.serverConfigsAtom).get(environmentId);
    if (config?.settings.workflowsEnabled !== true) return 0;
    const counts = get(serverEnvironment.workflowCounts({ environmentId, input: {} }));
    return Option.getOrUndefined(AsyncResult.value(counts))?.needsYou ?? 0;
  }),
);

const revisionAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const { snapshot } = get(environmentShell.stateValueAtom(environmentId));
    const revision = Option.isSome(snapshot)
      ? chatNotificationsRevision(snapshot.value.threads)
      : "";
    return [
      get(changesAtom(environmentId)),
      get(activityFollowedAtom),
      get(waitingWorkflowsAtom(environmentId)),
      revision,
    ].join(":");
  }).pipe(Atom.withLabel(`web:chat-notifications-revision:${environmentId}`)),
);

const pageAtom = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:server:chat-notifications",
  execute: (query: ChatNotificationQuery) =>
    executeConnectedEnvironmentHttpRequest({
      group: "notifications",
      method: "GET",
      url: (urls) => urls.list({ query }),
      timeoutMs: REQUEST_TIMEOUT_MS,
      request: ({ client, headers }) => client.list({ headers, query }),
    }),
  persistence: persistQuery(ChatNotificationPage, { isForAway: true }),
  refreshIntervalMs: REFRESH_MS,
  refreshTrigger: ({ environmentId }) => revisionAtom(environmentId),
});

export const chatNotificationPageAtom = createChatNotificationPages(
  ({ environmentId, list, before }) =>
    pageAtom({ environmentId, input: { list, ...(before === undefined ? {} : { before }) } }),
);

/** Snoozes, settles or brings back rows of ordinary chats. No card is answered by it. */
export const changeChatNotification = createEnvironmentCommand(connectionAtomRuntime, {
  label: "environment-data:server:change-chat-notification",
  execute: (payload: ChatNotificationChange, registry, environmentId) =>
    executeConnectedEnvironmentHttpRequest({
      group: "notifications",
      method: "POST",
      url: (urls) => urls.change(),
      timeoutMs: REQUEST_TIMEOUT_MS,
      request: ({ client, headers }) => client.change({ headers, payload }),
    }).pipe(
      Effect.tap(() =>
        Effect.sync(() => registry.update(changesAtom(environmentId), (count) => count + 1)),
      ),
    ),
});
