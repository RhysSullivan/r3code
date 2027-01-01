import { CommandId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadUserNotification } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import {
  type AgentGroup,
  latestAnswer,
  mentionsDoneAt,
  settledGroupWaits,
  withWoken,
} from "../agentGroups/agentGroups.ts";
import * as AgentGroupStore from "../agentGroups/AgentGroupStore.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ServerSettings from "../serverSettings.ts";
import { forkParked } from "../serverActivation.ts";
import * as ChatNotificationStore from "./ChatNotificationStore.ts";
import * as TopicProjectStore from "./TopicProjectStore.ts";
import { wakeSettled } from "./wakeSettled.ts";
import {
  markWoken,
  NO_WORK_DONE,
  latestNotifications,
  type SettledWait,
  settledWaits,
  type WorkDoneState,
} from "./workDone.ts";

/** By value, so that a chat hears of a change only once. */
const wordOf = (notification: ThreadUserNotification | undefined) =>
  notification === undefined
    ? "none"
    : [
        notification.id,
        notification.at,
        notification.waits === true,
        notification.settled === true,
        notification.open,
        notification.runId,
        ...(notification.needs ?? []).map(({ messageId, kind }) => `${messageId}=${kind}`),
        notification.title,
        notification.news?.at,
        notification.news?.title,
      ].join(":");

/**
 * Keeps in each chat what it last sent to the user's Notifications. The lists, the alerts on the
 * phone and the desktop, and what settles old chats on its own all read it from there.
 */
export const syncChats = Effect.fn("NotificationReactor.syncChats")(function* (
  engine: Pick<Orchestrator.OrchestratorV2["Service"], "dispatch" | "getThreadShell">,
  source: {
    readonly states: Effect.Effect<ReadonlyArray<WorkDoneState>>;
    /** One value whenever any of them can have changed. */
    readonly changes: Stream.Stream<unknown>;
  },
) {
  /** What the chats say already, as far as they were looked at since the start. */
  const synced = new Map<ThreadId, string>();
  const syncChat = Effect.fnUntraced(
    function* (threadId: ThreadId, latest: ThreadUserNotification) {
      const shell = yield* engine.getThreadShell(threadId);
      const known = shell?.userNotification;
      // Without the count, it is as good until something else changes. A chat must not come up for that.
      const isOld = known !== undefined && known.open === undefined;
      const word = wordOf(isOld ? { ...latest, open: undefined } : latest);
      if (shell !== null && shell.deletedAt === null && wordOf(shell.userNotification) !== word) {
        yield* engine.dispatch({
          type: "thread.user-notification.sync",
          commandId: CommandId.make(
            `server:user-notification:${threadId}:${DateTime.toEpochMillis(shell.updatedAt)}:${word}`,
          ),
          threadId,
          userNotification: latest,
        });
      }
      synced.set(threadId, wordOf(latest));
    },
    (effect, threadId) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not say in a chat what it has in Notifications", {
            cause,
            threadId,
          }),
        ),
      ),
  );
  /** A state is a new object only once it changed. */
  const known = new WeakSet<WorkDoneState>();
  const sync = Effect.gen(function* () {
    for (const state of yield* source.states) {
      if (known.has(state)) continue;
      known.add(state);
      const now = DateTime.formatIso(yield* DateTime.now);
      for (const [threadId, latest] of latestNotifications(state, now)) {
        if (synced.get(threadId) !== wordOf(latest)) yield* syncChat(threadId, latest);
      }
    }
  });
  yield* Stream.runForEach(Stream.merge(Stream.succeed(undefined), source.changes), () => sync);
});

/**
 * Ends a group chat's alert once the user settled every mention of them, without opening it, and
 * starts one when a post turns out to answer them. Open lists are read again whenever the chat changes.
 */
export const syncGroups = Effect.fn("NotificationReactor.syncGroups")(function* (
  engine: Pick<Orchestrator.OrchestratorV2["Service"], "dispatch" | "getThreadShell">,
  store: Pick<AgentGroupStore.AgentGroupStore["Service"], "groups" | "changes">,
) {
  /** By group: up to when its chat was looked at. */
  const synced = new Map<string, string>();
  const answered = new Map<string, string>();
  const syncAnswer = Effect.fnUntraced(function* (group: AgentGroup) {
    const answer = latestAnswer(group);
    if (answer === undefined || answered.get(group.id) === answer.id) return;
    const { threadId } = group;
    const known = (yield* engine.getThreadShell(threadId))?.userNotification;
    // A post that mentions them says so itself, and an older one must not alert again.
    if (known?.id !== answer.id && Date.parse(known?.at ?? "1970") < Date.parse(answer.at)) {
      yield* engine.dispatch({
        type: "thread.user-notification.sync",
        commandId: CommandId.make(`server:group-answer:${threadId}:${answer.id}`),
        threadId,
        userNotification: answer,
        mentionedAt: answer.at,
      });
    }
    answered.set(group.id, answer.id);
  });
  const sync = Effect.gen(function* () {
    for (const group of yield* store.groups) {
      yield* syncAnswer(group);
      const doneAt = mentionsDoneAt(group);
      if (doneAt === undefined || synced.get(group.id) === doneAt) continue;
      const { threadId } = group;
      const shell = yield* engine.getThreadShell(threadId);
      const mentionedAt = shell?.userMentionedAt;
      if (mentionedAt !== undefined && Date.parse(mentionedAt) <= Date.parse(doneAt)) {
        yield* engine.dispatch({
          type: "thread.user-notification.sync",
          commandId: CommandId.make(`server:group-mentions-done:${threadId}:${doneAt}`),
          threadId,
          mentionsDoneAt: doneAt,
        });
      }
      synced.set(group.id, doneAt);
    }
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not end the alert of a group chat", { cause }),
    ),
  );
  yield* Stream.runForEach(Stream.merge(Stream.succeed(undefined), store.changes), () => sync);
});

/** Lets the agents go on whose notification the user settled, in chats, group chats and projects. */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const engine = yield* Orchestrator.OrchestratorV2;
    const chats = yield* ChatNotificationStore.ChatNotificationStore;
    const projects = yield* TopicProjectStore.TopicProjectStore;
    const groups = yield* AgentGroupStore.AgentGroupStore;
    const settings = yield* ServerSettings.ServerSettingsService;
    yield* forkParked(
      syncChats(engine, {
        states: Effect.map(chats.sent, (state) => [state]),
        changes: chats.changes,
      }),
    );
    yield* forkParked(
      syncChats(engine, {
        states: projects.records.pipe(
          Effect.flatMap((all) =>
            Effect.forEach(all, ({ slug }) =>
              projects.workDone(slug).pipe(Effect.orElseSucceed(() => NO_WORK_DONE)),
            ),
          ),
          Effect.orElseSucceed(() => []),
        ),
        changes: projects.changes,
      }),
    );
    yield* forkParked(syncGroups(engine, groups));
    yield* forkParked(
      wakeSettled(engine, {
        name: "chat",
        settled: Effect.map(chats.sent, settledWaits),
        woken: (wait) => chats.changeSent((state) => [markWoken(state, wait), undefined]),
        changes: chats.changes,
      }),
    );
    yield* forkParked(
      wakeSettled(engine, {
        name: "group",
        // Off in Labs, group chats send nothing. What was settled meanwhile goes out once they are on.
        settled: Effect.flatMap(groups.enabled, (isOn) =>
          isOn ? Effect.map(groups.groups, settledGroupWaits) : Effect.succeed([]),
        ),
        woken: (wait) =>
          groups.groups.pipe(
            Effect.map((all) =>
              all.find(({ mentions }) => mentions.some(({ postId }) => postId === wait.id)),
            ),
            Effect.flatMap((group) =>
              group === undefined
                ? Effect.void
                : groups.change(group.id, (current) => withWoken(current, wait)),
            ),
          ),
        changes: Stream.merge(
          groups.changes,
          Stream.map(settings.streamChanges, () => undefined),
        ),
      }),
    );
    /** Ids are a project's own. */
    const slugOf = new WeakMap<SettledWait, string>();
    yield* forkParked(
      wakeSettled(engine, {
        name: "project",
        settled: projects.records.pipe(
          Effect.flatMap((all) =>
            Effect.forEach(all, ({ slug }) =>
              projects.workDone(slug).pipe(
                Effect.map((state) =>
                  settledWaits(state).map((wait) => {
                    slugOf.set(wait, slug);
                    return wait;
                  }),
                ),
                // One that cannot be read must not hold up the others.
                Effect.orElseSucceed(() => []),
              ),
            ),
          ),
          Effect.map((waits) => waits.flat()),
          Effect.orElseSucceed(() => []),
        ),
        woken: (wait) => {
          const slug = slugOf.get(wait);
          return slug === undefined
            ? Effect.void
            : projects
                .changeWorkDone(slug, (state) =>
                  Effect.succeed([markWoken(state, wait), undefined] as const),
                )
                .pipe(Effect.orDie);
        },
        changes: projects.changes,
      }),
    );
  }),
);
