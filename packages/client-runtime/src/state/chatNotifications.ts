import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type ChatNotificationChange,
  ChatNotificationPage,
  type ChatNotificationQuery,
} from "@t3tools/contracts/chatNotification";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as HttpClient from "effect/http/HttpClient";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { activityFollowedAtom } from "../activityChanges.ts";
import { chatNotificationsRevision, createChatNotificationPages } from "../chatNotifications.ts";
import type { EnvironmentServerConfig } from "../connection/presentation.ts";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import { executeConnectedEnvironmentHttpRequest } from "./environmentHttpAuth.ts";
import type { EnvironmentShellState } from "./environmentShells.ts";
import { persistQuery } from "./queryPersistence.ts";
import { createEnvironmentCommand, createEnvironmentQueryAtomFamily } from "./runtime.ts";

const REQUEST_TIMEOUT_MS = 15_000;
const REFRESH_MS = 60_000;

/** What the ordinary chats of every machine have for the user, and changing it. */
export function createChatNotificationAtoms<R, E>(input: {
  readonly runtime: Atom.AtomRuntime<EnvironmentRegistry | HttpClient.HttpClient | R, E>;
  readonly serverConfigsAtom: Atom.Atom<ReadonlyMap<EnvironmentId, EnvironmentServerConfig>>;
  readonly shellStateAtom: (environmentId: EnvironmentId) => Atom.Atom<EnvironmentShellState>;
  readonly workflowCountsAtom: (target: {
    readonly environmentId: EnvironmentId;
    readonly input: Record<string, never>;
  }) => Atom.Atom<AsyncResult.AsyncResult<{ readonly needsYou: number }, unknown>>;
}) {
  const { runtime } = input;

  /** The machines that list what their ordinary chats have for the user, those that are away too. */
  const chatNotificationEnvironmentIdsAtom = Atom.make((get) =>
    [...get(input.serverConfigsAtom)].flatMap(([id, config]) =>
      config.environment.capabilities.chatNotifications === true ? [id] : [],
    ),
  ).pipe(Atom.withLabel("chat-notification-environments"));

  /** Counts what the user did here, which their machine tells nobody. */
  const changesAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(0).pipe(Atom.keepAlive, Atom.withLabel(`chat-notification-changes:${environmentId}`)),
  );

  /** How many workflows wait for the user, which the chats do not say. */
  const waitingWorkflowsAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const config = get(input.serverConfigsAtom).get(environmentId);
      if (config?.settings.workflowsEnabled !== true) return 0;
      const counts = get(input.workflowCountsAtom({ environmentId, input: {} }));
      return Option.getOrUndefined(AsyncResult.value(counts))?.needsYou ?? 0;
    }),
  );

  const revisionAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const { snapshot } = get(input.shellStateAtom(environmentId));
      const revision = Option.isSome(snapshot)
        ? chatNotificationsRevision(snapshot.value.threads)
        : "";
      return [
        get(changesAtom(environmentId)),
        get(activityFollowedAtom),
        get(waitingWorkflowsAtom(environmentId)),
        revision,
      ].join(":");
    }).pipe(Atom.withLabel(`chat-notifications-revision:${environmentId}`)),
  );

  const pageAtom = createEnvironmentQueryAtomFamily(runtime, {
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

  const chatNotificationPageAtom = createChatNotificationPages(({ environmentId, list, before }) =>
    pageAtom({ environmentId, input: { list, ...(before === undefined ? {} : { before }) } }),
  );

  /** Snoozes, settles or brings back rows of ordinary chats. No card is answered by it. */
  const changeChatNotification = createEnvironmentCommand(runtime, {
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

  return { chatNotificationEnvironmentIdsAtom, chatNotificationPageAtom, changeChatNotification };
}
