import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
} from "@t3tools/contracts/auth";
import { EnvironmentHttpApi } from "@t3tools/contracts/environmentHttp";
import { isDelegatedAppThread } from "@t3tools/contracts/orchestrationV2";
import { workDoneListedAt } from "@t3tools/contracts/workDoneEntry";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import { annotateEnvironmentRequest, requireEnvironmentScope } from "../auth/http.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as DirectPush from "../push/DirectPush.ts";
import * as Workflows from "../workflows/Workflows.ts";
import * as ChatNotificationStore from "./ChatNotificationStore.ts";
import { changeCards } from "./chatNotifications.ts";
import { readOpenCards } from "./openCards.ts";
import { projectNameOf } from "./projectNames.ts";
import { readEntries } from "./TopicProjectWorkDone.ts";
import * as TopicProjectStore from "./TopicProjectStore.ts";
import { changeActivity, NO_WORK_DONE, settledCountOf } from "./workDone.ts";

export const layer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "notifications",
  Effect.fnUntraced(function* (handlers) {
    const store = yield* ChatNotificationStore.ChatNotificationStore;
    const projects = yield* TopicProjectStore.TopicProjectStore;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const push = yield* DirectPush.DirectPush;
    const workflows = yield* Workflows.Workflows;
    /** What waits for the user in cards, and without one. */
    const openCards = Effect.fnUntraced(function* (withText: boolean) {
      const states = yield* store.cards;
      const records = yield* projects.records.pipe(Effect.orElseSucceed(() => []));
      const sent = yield* Effect.forEach(records, ({ slug }) =>
        projects.workDone(slug).pipe(Effect.orElseSucceed(() => NO_WORK_DONE)),
      );
      const open = yield* readOpenCards(threads, workflows, {
        states,
        sent: [yield* store.sent, ...sent],
        projects: records,
        now: DateTime.formatIso(yield* DateTime.now),
        withText,
      }).pipe(Effect.orDie);
      return { ...open, records };
    });
    return handlers
      .handle(
        "list",
        Effect.fn("environment.notifications.list")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          const { list, before } = args.query;
          const now = DateTime.formatIso(yield* DateTime.now);
          const sent = yield* store.sent;
          const { cards, waits, records } = yield* openCards(true);
          const page = yield* readEntries(threads, sent, { list, before });
          // Each page has the cards that belong between its entries.
          const oldest = page.next?.split(" ")[0] ?? "";
          const isHere = (card: (typeof cards)[number] | (typeof waits)[number]) => {
            const at = workDoneListedAt(card, list);
            return (
              (card.settledAt !== undefined) === (list === "settled") &&
              at > oldest &&
              (before === undefined || at <= (before.split(" ")[0] ?? ""))
            );
          };
          const shown = cards.filter(isHere);
          const shownWaits = waits.filter(isHere);
          const threadIds = [
            ...new Set(
              [...page.entries, ...shown, ...shownWaits.filter(({ run }) => run === undefined)].map(
                ({ threadId }) => threadId,
              ),
            ),
          ];
          const named =
            threadIds.length === 0
              ? []
              : yield* threads.getShellSnapshot({ threadIds }).pipe(
                  Effect.map((snapshot) => snapshot.threads),
                  Effect.orDie,
                );
          // A thread that works for a project's captain has a title the user never chose or saw.
          const chats = yield* Effect.forEach(named, (thread) =>
            Effect.map(
              isDelegatedAppThread(thread)
                ? projectNameOf(threads, records, thread)
                : Effect.undefined,
              (project) => ({ threadId: thread.id, title: project ?? thread.title }),
            ),
          );
          // The user is done with a chat they archived, and with what waits in one they settled.
          const isListed = ({ threadId, waits }: (typeof page.entries)[number]) =>
            named.some(
              ({ id, archivedAt, settledOverride }) =>
                id === threadId &&
                archivedAt === null &&
                !(list === "active" && waits === true && settledOverride === "settled"),
            );
          return {
            ...page,
            entries: page.entries.filter(isListed),
            cards: shown,
            waits: shownWaits,
            chats: [
              ...chats,
              ...shownWaits.flatMap(({ threadId, run }) =>
                run === undefined ? [] : [{ threadId, title: run.title }],
              ),
            ],
            settledCount:
              settledCountOf(sent, now) +
              [...cards, ...waits].filter(({ settledAt }) => settledAt !== undefined).length,
          };
        }),
      )
      .handle(
        "change",
        Effect.fn("environment.notifications.change")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          const at = DateTime.formatIso(yield* DateTime.now);
          const { payload } = args;
          if (payload.sent.length > 0) {
            yield* store.changeSent((state) => [
              changeActivity(
                state,
                { ...payload, workDone: payload.sent, responsibilities: [] },
                at,
              ),
              undefined,
            ]);
          }
          // Only what the user sees of a card changes here. Answering it is another request.
          if (payload.cards.length > 0) {
            const { pending } = yield* openCards(false);
            yield* store.changeCards((cards) => changeCards(cards, payload, pending, at));
          }
        }),
      )
      .handle(
        "reportPresence",
        Effect.fn("environment.notifications.reportPresence")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          // It keeps the owner's phone quiet, so a guest must not be able to.
          const { sessionId } = yield* requireEnvironmentScope(AuthSettingsWriteScope);
          yield* push.userIsThere(args.payload, sessionId);
        }),
      )
      .handle(
        "takeAlert",
        Effect.fn("environment.notifications.takeAlert")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          yield* requireEnvironmentScope(AuthSettingsWriteScope);
          return { isYours: yield* push.take(args.payload) };
        }),
      )
      .handle(
        "registerDevice",
        Effect.fn("environment.notifications.registerDevice")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          const { sessionId } = yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          return yield* push.register(sessionId, args.payload);
        }),
      )
      .handle(
        "forgetDevice",
        Effect.fn("environment.notifications.forgetDevice")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          const { sessionId } = yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          yield* push.forget(sessionId);
        }),
      );
  }),
);
