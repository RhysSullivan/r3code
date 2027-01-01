import * as NodeOS from "node:os";
import type { EnvironmentId, ScheduledTaskId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  OrchestratorMcpFailure,
  OrchestratorMcpListScheduledTasksInput,
  OrchestratorMcpListScheduledTasksResult,
} from "@t3tools/contracts/orchestratorMcp";
import {
  isClosedResponsibility,
  type Responsibility,
  type ResponsibilityHandler,
} from "@t3tools/contracts/responsibility";
import { isIsoWithOffset } from "@t3tools/contracts/scheduledTask";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Tool from "effect/ai/Tool";

import { askCaptainModel } from "../../../orchestration-v2/captainReminderCheck.ts";
import { ClosingVerdicts, closingCheckPrompt } from "../../../topicProjects/closingCheck.ts";
import {
  applyCaptainChange,
  type CaptainChange,
  closingNote,
  excerpt,
  messageRef,
  toSource,
  holdClosing,
  wordsFrom,
} from "../../../topicProjects/responsibilities.ts";
import { unbackedPromise } from "../../../topicProjects/followThrough.ts";
import * as ScheduledTaskService from "../../../scheduledTasks/ScheduledTaskService.ts";
import * as TopicProjectResponsibilities from "../../../topicProjects/TopicProjectResponsibilities.ts";
import * as TopicProjectStore from "../../../topicProjects/TopicProjectStore.ts";
import { askedAbout, workDoneGap } from "../../../topicProjects/workDone.ts";
import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { readCaller, unavailable } from "../../threadAccess.ts";
import { unreadFromUser } from "../message/handlers.ts";
import { requireLinkable } from "./linkable.ts";
import { ResponsibilityToolkit } from "./tools.ts";

/** The captain waits for it in the middle of its turn. */
const CLOSING_CHECK_TIMEOUT = "30 seconds";
const HISTORY_PAGE = 40;
const HISTORY_TEXT = 1_500;

const ENDED_THREAD_STATUSES: ReadonlySet<string> = new Set([
  "idle",
  "completed",
  "failed",
  "interrupted",
  "cancelled",
]);

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const storageFailure = (error: { readonly message: string }) =>
  new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message });

/** The project this captain is the main chat of. No other thread keeps a list. */
const ownProject = Effect.fn("ResponsibilityToolkit.ownProject")(function* () {
  const { scope, threads } = yield* readCaller();
  const { thread } = yield* McpInvocationContext.requireThreadScope(scope, "This tool");
  const store = yield* TopicProjectStore.TopicProjectStore;
  const project = yield* TopicProjectResponsibilities.findCoordinatedProject(
    store,
    thread.threadId,
  ).pipe(Effect.mapError(storageFailure));
  if (Option.isNone(project)) {
    return yield* invalid(
      "This chat is not a project's main chat, so it has no list. Carry on without one.",
    );
  }
  return { store, threads, threadId: thread.threadId, slug: project.value.slug };
});

type OwnProject = Effect.Success<ReturnType<typeof ownProject>>;

const describeOpen = (
  { store, threads, slug }: Pick<OwnProject, "store" | "threads" | "slug">,
  closed: boolean,
) =>
  store.responsibilities(slug).pipe(
    Effect.mapError(storageFailure),
    Effect.flatMap(({ entries }) =>
      Effect.forEach(
        entries.filter((entry) => closed || !isClosedResponsibility(entry)),
        (entry) => TopicProjectResponsibilities.describeResponsibility(threads, entry),
      ),
    ),
  );

/** Filling the list from older chat names messages from long ago. */
const readWholeChat = ({ threads, threadId }: OwnProject) =>
  TopicProjectResponsibilities.readChat(threads, threadId).pipe(
    Effect.mapError(unavailable),
    Effect.map(({ messages }) => messages),
  );

interface HandlerInput {
  readonly threads?: ReadonlyArray<ThreadId>;
  readonly schedules?: ReadonlyArray<ScheduledTaskId>;
  readonly handledBy?: "captain" | "user";
}

/** `list_scheduled_tasks` there. Its toolkit pulls in every other one, so it is described here. */
const RemoteSchedulesTool = Tool.make("list_scheduled_tasks", {
  parameters: OrchestratorMcpListScheduledTasksInput,
  success: OrchestratorMcpListScheduledTasksResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
});

/** What `find` finds in the linked environments, asked in turn. Says which ones it could not ask. */
const findThere = Effect.fn("ResponsibilityToolkit.findThere")(function* <A>(
  what: string,
  find: (
    forwarding: PeerForwarding.PeerForwarding["Service"],
    scope: McpInvocationContext.McpInvocationScope,
    environmentId: EnvironmentId,
  ) => Effect.Effect<A | undefined, OrchestratorMcpFailure>,
) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const forwarding = yield* Effect.serviceOption(PeerForwarding.PeerForwarding);
  const links = Option.isNone(forwarding)
    ? []
    : yield* forwarding.value.links(scope).pipe(
        Effect.map(({ links }) => links),
        Effect.orElseSucceed(() => []),
      );
  const unasked: string[] = [];
  for (const { environmentId, label } of links) {
    if (Option.isNone(forwarding)) break;
    const found = yield* find(forwarding.value, scope, environmentId).pipe(
      Effect.catch((error) => {
        if (error.code !== "thread_not_found") unasked.push(`${label} (${error.message})`);
        return Effect.undefined;
      }),
    );
    if (found !== undefined) return { environmentId, found };
  }
  return yield* invalid(
    `Nothing was changed: there is no ${what} on this machine${links.length === 0 ? "" : ` or on ${links.map(({ label }) => label).join(", ")}`}.${unasked.length === 0 ? "" : ` These did not say: ${unasked.join("; ")}`}`,
  );
});

const toHandlers = Effect.fn("ResponsibilityToolkit.toHandlers")(function* (
  { threads, store, slug, threadId: captainId }: OwnProject,
  { threads: threadIds = [], schedules = [], handledBy }: HandlerInput,
) {
  const { entries } = yield* store.responsibilities(slug).pipe(Effect.mapError(storageFailure));
  // A machine that is away is not asked again for what the list already has.
  const known = entries.flatMap((entry) => entry.handlers);
  const linked = yield* Effect.forEach(threadIds, (threadId) =>
    Effect.gen(function* () {
      const shell = yield* threads.getThreadShell(threadId).pipe(Effect.mapError(unavailable));
      if (shell !== null) return { type: "thread" as const, threadId, title: shell.title };
      const listed = known.find(
        (handler) =>
          handler.type === "thread" &&
          handler.threadId === threadId &&
          handler.environmentId !== undefined,
      );
      if (listed?.type === "thread") return listed;
      const { subagents } = yield* threads
        .getThreadRecords(captainId, ["subagents"])
        .pipe(Effect.mapError(unavailable));
      const task = subagents.findLast(({ remoteChild }) => remoteChild?.threadId === threadId);
      if (task?.remoteChild !== undefined) {
        const { environmentId, title } = task.remoteChild;
        return {
          type: "thread" as const,
          threadId,
          environmentId,
          title: title ?? task.title ?? "Thread",
        };
      }
      const there = yield* findThere(`thread ${threadId}`, (forwarding, scope, environmentId) =>
        forwarding
          .readThread(scope, environmentId, { threadId, limit: 1 })
          .pipe(Effect.map(({ thread }) => thread.title)),
      );
      return {
        type: "thread" as const,
        threadId,
        environmentId: there.environmentId,
        title: there.found,
      };
    }),
  );
  const scheduler = yield* ScheduledTaskService.ScheduledTaskService;
  const scheduled = yield* Effect.forEach(schedules, (scheduledTaskId) =>
    Effect.gen(function* () {
      const task = yield* scheduler.find(scheduledTaskId).pipe(Effect.orElseSucceed(() => null));
      const title = "Scheduled task";
      if (task !== null) return { type: "schedule" as const, scheduledTaskId, title };
      const listed = known.find(
        (handler) =>
          handler.type === "schedule" &&
          handler.scheduledTaskId === scheduledTaskId &&
          handler.environmentId !== undefined,
      );
      if (listed?.type === "schedule") return listed;
      const there = yield* findThere(
        `schedule ${scheduledTaskId}`,
        (forwarding, scope, environmentId) =>
          forwarding
            .call(scope, RemoteSchedulesTool, environmentId, { scheduledTaskId })
            .pipe(Effect.map(({ tasks }) => tasks[0]?.title)),
      );
      return {
        type: "schedule" as const,
        scheduledTaskId,
        environmentId: there.environmentId,
        title: there.found,
      };
    }),
  );
  return [
    ...linked,
    ...scheduled,
    ...(handledBy === undefined ? [] : [{ type: handledBy }]),
  ] satisfies ReadonlyArray<ResponsibilityHandler>;
});

interface SnoozeInput {
  readonly snoozeUntil?: string | null;
}

const toSnooze = Effect.fn("ResponsibilityToolkit.toSnooze")(function* ({
  snoozeUntil,
}: SnoozeInput) {
  if (snoozeUntil === undefined || snoozeUntil === null) return { snoozeUntil };
  const now = yield* DateTime.now;
  const until = DateTime.make(snoozeUntil);
  if (
    !isIsoWithOffset(snoozeUntil) ||
    Option.isNone(until) ||
    !DateTime.isGreaterThan(until.value, now)
  ) {
    return yield* invalid(
      `Nothing was changed: \`snoozeUntil\` must be a time ahead with its offset, like \`2026-12-29T11:30:00-08:00\`. It is ${DateTime.formatIso(now)} now.`,
    );
  }
  return { snoozeUntil: DateTime.formatIso(until.value) };
});

/** Asks for a schedule where a note just promised something for later and nothing would act on it. */
const promiseGap = Effect.fn("ResponsibilityToolkit.promiseGap")(function* (
  { threads }: Pick<OwnProject, "threads">,
  entry: Responsibility,
  previousNote: string | undefined,
) {
  const scheduler = yield* ScheduledTaskService.ScheduledTaskService;
  const covers = yield* Effect.forEach(entry.handlers, (handler) =>
    handler.type === "schedule"
      ? // One in a linked environment is not known here.
        scheduler.find(handler.scheduledTaskId).pipe(
          Effect.orElseSucceed(() => null),
          Effect.map((task) =>
            task === null ||
            // A one-off that ran stays enabled with no next run.
            (task.enabled && (task.schedule.type !== "once" || task.nextRunAt !== null))
              ? "schedule"
              : null,
          ),
        )
      : handler.type === "thread"
        ? threads.getThreadShell(handler.threadId).pipe(
            Effect.orElseSucceed(() => null),
            Effect.map((shell) =>
              shell === null || !ENDED_THREAD_STATUSES.has(shell.status) ? "thread" : null,
            ),
          )
        : Effect.succeed(null),
  );
  const now = yield* DateTime.now;
  const promise = unbackedPromise(entry, previousNote, {
    today: DateTime.toParts(DateTime.setZone(now, DateTime.zoneMakeLocal())),
    now: DateTime.formatIso(now),
    isScheduled: covers.includes("schedule"),
    isWorkedOn: covers.includes("thread"),
  });
  return promise === undefined
    ? undefined
    : `Nothing is set to act on "${promise}" in ${entry.id}. If the work can start now, start it and correct the note. If you promised something for then, or it is a deadline, schedule it now with \`schedule_task\` and link that in \`schedules\`; a thread's own watch does not survive a restart. If it is only a fact, leave it.`;
});

/**
 * Which of the entries a change closes already have what the user asked for. The captain's own model
 * compares them, apart from its chat, so that it only looks a second time where something is open.
 */
const findMet = Effect.fn("ResponsibilityToolkit.findMet")(function* (
  { store, threads, threadId, slug }: OwnProject,
  change: CaptainChange,
) {
  const state = yield* store.responsibilities(slug);
  const { held } = holdClosing(state, change);
  const shell = held.length === 0 ? null : yield* threads.getThreadShell(threadId);
  if (shell === null) return new Set<string>();
  const { entries: news } = yield* store.workDone(slug);
  const linked = new Map(
    held.map(({ id }) => [
      id,
      news
        .filter(({ responsibilities = [] }) => responsibilities.includes(id))
        .flatMap(({ messages }) =>
          messages.flatMap(({ type, itemId }) => (type === "news" ? [itemId] : [])),
        ),
    ]),
  );
  const told = yield* TopicProjectResponsibilities.readTold(
    threads,
    threadId,
    [...linked.values()].flat(),
  );
  const { items } = yield* askCaptainModel({
    cwd: NodeOS.tmpdir(),
    modelSelection: shell.modelSelection,
    outputSchema: ClosingVerdicts,
    prompt: closingCheckPrompt(
      held.map(({ id, sources }) => {
        const entry = state.entries.find((candidate) => candidate.id === id);
        const edit = change.update?.find((candidate) => candidate.id === id);
        return {
          title: edit?.title ?? entry?.title ?? "",
          note: edit?.note ?? entry?.note,
          words: sources.map(wordsFrom),
          told: (linked.get(id) ?? []).flatMap((itemId) => told.byItem.get(itemId) ?? []),
        };
      }),
      told.lately.flatMap(({ messageId, text }) => (told.byItem.has(messageId) ? [] : [text])),
    ),
  });
  yield* Effect.logInfo("compared what a captain closes with the user's words", {
    threadId,
    verdicts: items.map(({ item, verdict }) => `${held[item - 1]?.id}: ${verdict}`),
  });
  // What the user wrote meanwhile may ask for more, and neither the captain nor the model has seen it.
  if ((yield* unreadFromUser(threadId)).length > 0) return new Set<string>();
  return new Set(
    held.flatMap(({ key }, index) => {
      const verdicts = items.filter(({ item }) => item === index + 1);
      return verdicts.length > 0 && verdicts.every(({ verdict }) => verdict === "met") ? [key] : [];
    }),
  );
});

export const layer = McpToolAccess.toLayer(ResponsibilityToolkit, {
  t3_responsibilities_update: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const own = yield* ownProject();
      const { add = [], update = [], noAction = [] } = input;
      const wanted = new Set(
        [...add, ...update].flatMap(({ messages = [] }) => messages).concat(noAction),
      );
      const messages = wanted.size === 0 ? [] : yield* readWholeChat(own);
      const byRef = new Map(
        messages.map((message) => [messageRef(message.messageId), message] as const),
      );
      const unknown = [...wanted].filter((ref) => !byRef.has(ref));
      if (unknown.length > 0) {
        return yield* invalid(
          `Nothing was changed: no message in this chat has the ref ${unknown.join(", ")}. Use the refs T3 Code gives with each message, or leave \`messages\` out.`,
        );
      }
      const sourcesOf = (refs: ReadonlyArray<string> = []) =>
        refs.flatMap((ref) => {
          const message = byRef.get(ref);
          return message === undefined ? [] : [toSource({ ...message, threadId: own.threadId })];
        });
      const change = {
        add: yield* Effect.forEach(add, (entry) =>
          Effect.gen(function* () {
            return {
              title: entry.title,
              kind: entry.kind,
              status: entry.status,
              note: entry.note,
              ...(yield* toSnooze(entry)),
              alsoIn: yield* requireLinkable(own.slug, entry.alsoIn),
              sources: sourcesOf(entry.messages),
              handlers: yield* toHandlers(own, entry),
            };
          }),
        ),
        update: yield* Effect.forEach(update, (entry) =>
          Effect.gen(function* () {
            return {
              id: entry.id,
              title: entry.title,
              kind: entry.kind,
              status: entry.status,
              note: entry.note,
              ...(yield* toSnooze(entry)),
              alsoIn: yield* requireLinkable(own.slug, entry.alsoIn),
              sources: sourcesOf(entry.messages),
              handlers: yield* toHandlers(own, entry),
              removeHandlers: entry.removeThreads?.map((threadId) => ({
                type: "thread" as const,
                threadId,
                title: "",
              })),
            };
          }),
        ),
        noAction: noAction.flatMap((ref) => byRef.get(ref)?.messageId ?? []),
      };
      const met = yield* findMet(own, change).pipe(
        Effect.timeout(CLOSING_CHECK_TIMEOUT),
        // Then the captain compares them itself.
        Effect.catchCause((cause) =>
          Effect.logInfo("could not compare what a captain closes with the user's words", {
            threadId: own.threadId,
            cause,
          }).pipe(Effect.as(new Set<string>())),
        ),
      );
      const now = DateTime.formatIso(yield* DateTime.now);
      const { touched, notesBefore, held } = yield* own.store
        .changeResponsibilities(own.slug, (before) => {
          const { state, held, ...rest } = holdClosing(before, change, met);
          const result = applyCaptainChange(state, rest.change, now);
          return Result.isFailure(result)
            ? Effect.fail(invalid(`Nothing was changed: ${result.failure}`))
            : Effect.succeed([
                result.success.state,
                {
                  touched: new Set(result.success.touched),
                  notesBefore: new Map(state.entries.map(({ id, note }) => [id, note] as const)),
                  held,
                },
              ] as const);
        })
        .pipe(
          Effect.mapError((error) =>
            error._tag === "OrchestratorMcpFailure" ? error : storageFailure(error),
          ),
        );
      yield* TopicProjectResponsibilities.linkRunningTurn(own.threads, own.slug, own.threadId).pipe(
        Effect.provideService(TopicProjectStore.TopicProjectStore, own.store),
        // The change is saved, and the end of the turn links it again.
        Effect.catch((cause) =>
          Effect.logWarning("Could not link a project's list to its chat", {
            slug: own.slug,
            cause,
          }),
        ),
      );
      const { entries } = yield* own.store
        .responsibilities(own.slug)
        .pipe(Effect.mapError(storageFailure));
      const finished = update.flatMap(({ id, status }) =>
        status === "done" && !held.some((entry) => entry.id === id) ? [id] : [],
      );
      const gaps =
        finished.length === 0
          ? []
          : yield* own.store.workDone(own.slug).pipe(
              Effect.map((state) => finished.flatMap((id) => workDoneGap(state, id, now) ?? [])),
              Effect.orElseSucceed(() => []),
            );
      const asked = yield* own.store.workDone(own.slug).pipe(
        Effect.map((state) => askedAbout(state, own.threadId, now)),
        Effect.orElseSucceed(() => new Set<string>()),
      );
      const promises = yield* Effect.forEach(
        // What waits for the user is theirs to move on.
        entries.filter(({ id }) => touched.has(id) && !asked.has(id)),
        (entry) => promiseGap(own, entry, notesBefore.get(entry.id)),
      );
      const notes = [
        ...held.map(closingNote),
        ...gaps,
        ...promises.flatMap((promise) => promise ?? []),
        ...(input.notice === undefined ? [] : [input.notice]),
      ];
      return {
        responsibilities: yield* Effect.forEach(
          entries.filter(({ id }) => touched.has(id)),
          (entry) => TopicProjectResponsibilities.describeResponsibility(own.threads, entry),
        ),
        ...(notes.length === 0 ? {} : { note: notes.join(" ") }),
      };
    }),
  ),
  t3_responsibilities_list: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      if (input.project !== undefined) {
        const { threads } = yield* readCaller();
        const store = yield* TopicProjectStore.TopicProjectStore;
        return {
          responsibilities: yield* describeOpen(
            { store, threads, slug: input.project },
            input.closed === true,
          ),
        };
      }
      const own = yield* ownProject();
      const responsibilities = yield* describeOpen(own, input.closed === true);
      if (input.messages !== true) return { responsibilities };
      const { entries } = yield* own.store
        .responsibilities(own.slug)
        .pipe(Effect.mapError(storageFailure));
      const written = yield* readWholeChat(own);
      const start =
        input.after === undefined
          ? 0
          : written.findIndex(({ messageId }) => messageRef(messageId) === input.after) + 1;
      if (input.after !== undefined && start === 0) {
        return yield* invalid(`No message in this chat has the ref ${input.after}.`);
      }
      const page = written.slice(start, start + HISTORY_PAGE);
      return {
        responsibilities,
        messages: page.map(({ messageId, sentAt, text }) => ({
          ref: messageRef(messageId),
          sentAt,
          text: excerpt(text, HISTORY_TEXT),
          linkedTo: entries
            .filter((entry) => entry.sources.some((source) => source.messageId === messageId))
            .map(({ id }) => id),
        })),
        more: start + page.length < written.length,
      };
    }),
  ),
});
