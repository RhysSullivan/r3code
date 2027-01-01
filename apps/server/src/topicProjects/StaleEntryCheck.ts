import * as NodeOS from "node:os";
import { CommandId, MessageId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { Responsibility, ResponsibilityHandler } from "@t3tools/contracts/responsibility";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";

import packageJson from "../../package.json" with { type: "json" };
import { quietCaptainMessage } from "../orchestration-v2/captain.ts";
import { askCaptainModel } from "../orchestration-v2/captainReminderCheck.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import { forkParked } from "../serverActivation.ts";
import {
  evidenceOf,
  findStale,
  type HandlerFacts,
  staleCheckPrompt,
  type StaleEntry,
  staleText,
  unheardReport,
  StaleVerdicts,
} from "./staleEntries.ts";
import * as TopicProjectStore from "./TopicProjectStore.ts";
import { askedAbout, toldAbout, waitingIn } from "./workDone.ts";

const EVERY = "10 minutes";
/** What one look asks the model about. The rest waits for the next one. */
const ITEMS = 12;
/** A wait that was fine can be over by now, such as one for tonight's release. */
const ASK_AGAIN_MS = 4 * 60 * 60_000;
/** How far back a worker's own message to its captain is looked for. */
const RECENT_MESSAGES = 200;

const RESTING: ReadonlySet<string> = new Set([
  "idle",
  "completed",
  "failed",
  "interrupted",
  "cancelled",
  "rolled_back",
]);

/** How many reports in a row the model reads of a thread the captain did not hear from. */
const REPORTS = 3;
/** How many of the latest notifications about an entry tell what the user knows. */
const TOLD = 5;

const hasReport = ({ result }: { readonly result: string | null }) => (result ?? "").trim() !== "";

/** The captain or the user, which have no thread of their own to look at. */
const OF_NO_THREAD: HandlerFacts = {
  id: null,
  title: "",
  isLive: false,
  endedAt: null,
  report: "",
  isUnheard: false,
};

/** Whether something moves this thread on by itself, or the user already sees that it waits for them. */
const isAtWork = (shell: OrchestrationV2ThreadShell, now: DateTime.Utc): boolean =>
  !RESTING.has(shell.status) ||
  shell.pendingRuntimeRequest !== null ||
  shell.userNotification?.waits === true ||
  (shell.runningSubagentCount ?? 0) > 0 ||
  backgroundWorkHoldsCompletion(shell.pendingBackgroundTasks ?? []) ||
  shell.limitRecovery != null ||
  (shell.snoozedUntil != null && DateTime.isGreaterThan(shell.snoozedUntil, now));

/**
 * Finds work of a project's list that was left lying, and tells its main chat once. T3 only looks at
 * what it has itself, every few minutes, so no agent wakes up for it. A small model reads what looks
 * left lying first, because most of it waits for a release, a date or somebody.
 */
export class StaleEntryCheck extends Context.Service<
  StaleEntryCheck,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly check: () => Effect.Effect<void>;
  }
>()("t3/topicProjects/StaleEntryCheck") {}

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const store = yield* TopicProjectStore.TopicProjectStore;
  const scheduler = yield* ScheduledTaskService.ScheduledTaskService;
  // The check needs a model, which only the running server has.
  const services = yield* Effect.context<never>();
  const startedAt = yield* DateTime.now;
  // What was judged to be fine, until something about it changes. Asking again after a restart is cheap.
  const fine = new Map<string, { readonly evidence: string; readonly at: number }>();

  const threadFacts = Effect.fnUntraced(function* (
    chatId: ThreadId,
    handler: Extract<ResponsibilityHandler, { readonly type: "thread" }>,
    now: DateTime.Utc,
  ) {
    const { threadId: id, title } = handler;
    const unknown = { id, title, endedAt: null, report: "", isUnheard: false };
    const shell = yield* projections.getThreadShell(id);
    if (shell === null || shell.deletedAt != null) {
      // One on another machine is not known here, so nothing says that it rests.
      return { ...unknown, isLive: handler.environmentId !== undefined };
    }
    const endedAt = shell.latestRunCompletedAt ?? null;
    if (isAtWork(shell, now) || endedAt === null) {
      return { ...unknown, title: shell.title, isLive: isAtWork(shell, now) };
    }
    const { subagents } = yield* projections.getThreadRecords(chatId, ["subagents"], {
      subagentChildThreadIds: [id],
    });
    const done = subagents
      .filter(({ completedAt }) => completedAt !== null)
      .toSorted(
        (left, right) =>
          DateTime.toEpochMillis(left.completedAt!) - DateTime.toEpochMillis(right.completedAt!),
      );
    const isHeard = ({ completionDelivery }: (typeof done)[number]) =>
      completionDelivery?.state !== "disposed";
    let unheard = done.slice(done.findLastIndex(isHeard) + 1).filter(hasReport);
    if (unheard.length > 0) {
      const { messages } = yield* projections.getThreadRecords(chatId, ["messages"], {
        messageRoles: ["user"],
        recentMessageLimit: RECENT_MESSAGES,
      });
      const said = messages.filter(({ senderThreadId }) => senderThreadId === id);
      unheard = unheard.filter(
        ({ startedAt: since }) =>
          !said.some(
            ({ createdAt }) => since === null || DateTime.isGreaterThanOrEqualTo(createdAt, since),
          ),
      );
    }
    return {
      id,
      title: shell.title,
      isLive: false,
      endedAt: DateTime.formatIso(endedAt),
      report:
        unheard.length === 0
          ? (done.at(-1)?.result ?? "")
          : unheardReport(
              unheard
                .slice(-REPORTS)
                .map(({ prompt, result }) => ({ prompt, result: result ?? "" })),
            ),
      isUnheard: unheard.length > 0,
    };
  });

  /** Whether the captain opened the thread after what it did not hear, which no turn of its own says. */
  const hasRead = Effect.fnUntraced(function* (chatId: ThreadId, { unheard }: StaleEntry) {
    if (unheard === undefined || unheard.endedAt === null || unheard.id === null) return false;
    const { id } = unheard;
    const endedAt = DateTime.makeUnsafe(unheard.endedAt);
    const { runs } = yield* projections.getThreadRecords(chatId, ["runs"]);
    const { turnItems } = yield* projections.getThreadRecords(chatId, ["turnItems"], {
      turnItemRunIds: runs
        .filter(
          ({ completedAt }) => completedAt === null || DateTime.isGreaterThan(completedAt, endedAt),
        )
        .map((run) => run.id),
      turnItemTypes: ["dynamic_tool"],
    });
    return turnItems.some(
      (item) =>
        item.type === "dynamic_tool" &&
        item.status === "completed" &&
        item.toolName?.endsWith("t3_thread_read") === true &&
        JSON.stringify(item.input ?? "").includes(id) &&
        DateTime.isGreaterThan(item.startedAt ?? item.updatedAt, endedAt),
    );
  });

  const factsOf = Effect.fnUntraced(function* (
    chat: OrchestrationV2ThreadShell,
    handler: ResponsibilityHandler,
    now: DateTime.Utc,
  ) {
    if (handler.type === "thread") return yield* threadFacts(chat.id, handler, now);
    const rest = { endedAt: null, report: "", isUnheard: false };
    if (handler.type !== "schedule") {
      // Its threads are linked by themselves, so only its own turn counts.
      return { ...OF_NO_THREAD, isLive: handler.type === "captain" && !RESTING.has(chat.status) };
    }
    const task = yield* scheduler.find(handler.scheduledTaskId);
    return {
      ...rest,
      id: handler.scheduledTaskId,
      title: task?.title ?? handler.title,
      isLive:
        task === null
          ? handler.environmentId !== undefined
          : // A one-off that ran stays enabled with no next run.
            task.enabled && (task.schedule.type !== "once" || task.nextRunAt !== null),
    };
  });

  const checkProject = Effect.fn("StaleEntryCheck.checkProject")(function* (
    { slug, name }: TopicProjectStore.TopicProjectRecord,
    chatId: ThreadId,
  ) {
    const { entries, staleTold = [] } = yield* store.responsibilities(slug);
    const open = entries.filter(({ status }) => status === "in_progress" || status === "built");
    if (open.length === 0 && staleTold.length === 0) return;
    const chat = yield* projections.getThreadShell(chatId);
    if (chat?.captain == null || chat.archivedAt !== null || chat.deletedAt != null) return;
    const now = yield* DateTime.now;
    // The captain itself stopped there until the user replies.
    const news = yield* store.workDone(slug);
    const waiting = waitingIn(news, chatId);
    const asked = askedAbout(news, chatId, DateTime.formatIso(now));
    const { due, stalled } = findStale(
      yield* Effect.forEach(
        open.filter(({ id }) => !asked.has(id)),
        (entry: Responsibility) =>
          Effect.map(
            Effect.forEach(entry.handlers, (handler) =>
              handler.type === "captain" && waiting.length > 0
                ? Effect.succeed({ ...OF_NO_THREAD, isLive: true })
                : factsOf(chat, handler, now),
            ),
            (handlers) => ({ entry, handlers, told: toldAbout(news, entry.id).slice(-TOLD) }),
          ),
      ),
      now,
    );
    const told = new Set(staleTold);
    const nowMs = DateTime.toEpochMillis(now);
    const isFine = (item: StaleEntry) => {
      const known = fine.get(`${slug}/${item.key}`);
      return known?.evidence === evidenceOf(item) && nowMs - known.at < ASK_AGAIN_MS;
    };
    const items: StaleEntry[] = [];
    for (const item of due.filter(({ key }) => !told.has(key))) {
      if (items.length === ITEMS) break;
      if (isFine(item)) continue;
      if (yield* hasRead(chatId, item)) {
        fine.set(`${slug}/${item.key}`, { evidence: evidenceOf(item), at: nowMs });
      } else items.push(item);
    }
    const judged =
      items.length === 0 ? [] : yield* judge(items, name, chatId, chat.modelSelection, now);
    for (const { stale, verdict } of judged) {
      if (verdict === "left") continue;
      fine.set(`${slug}/${stale.key}`, { evidence: evidenceOf(stale), at: nowMs });
    }
    const left = judged.filter(({ verdict }) => verdict === "left");
    if (left.length === 0 && staleTold.every((key) => stalled.has(key))) return;
    // Noted before it is sent, so a write that fails can never tell the captain twice.
    const claimed = yield* store.changeResponsibilities(slug, (state) => {
      const { staleTold: known = [], ...rest } = state;
      // The captain or the user may have dealt with one while the model read it.
      const current = left.filter(
        ({ stale }) =>
          !known.includes(stale.key) &&
          state.entries.some(
            ({ id, updatedAt }) => id === stale.entry.id && updatedAt === stale.entry.updatedAt,
          ),
      );
      const next = [
        ...known.filter((key) => stalled.has(key)),
        ...current.map(({ stale }) => stale.key),
      ];
      return Effect.succeed([
        next.length === 0 ? rest : { ...rest, staleTold: next },
        current,
      ] as const);
    });
    if (claimed.length === 0) return;
    const at = DateTime.formatIso(now);
    yield* engine
      .dispatch(
        quietCaptainMessage(
          {
            commandId: CommandId.make(`server:stale-entries:${slug}:${at}`),
            threadId: chatId,
            messageId: MessageId.make(`message:stale-entries:${slug}:${at}`),
          },
          { summary: "T3 found work that seems left lying", text: staleText(claimed) },
        ),
      )
      .pipe(
        // Nothing was sent, so the next look may try again.
        Effect.tapCause(() =>
          store.changeResponsibilities(slug, ({ staleTold: known = [], ...rest }) => {
            const next = known.filter((key) => !claimed.some(({ stale }) => stale.key === key));
            return Effect.succeed([
              next.length === 0 ? rest : { ...rest, staleTold: next },
              undefined,
            ] as const);
          }),
        ),
      );
  });

  const judge = Effect.fnUntraced(function* (
    items: ReadonlyArray<StaleEntry>,
    project: string,
    chatId: ThreadId,
    modelSelection: OrchestrationV2ThreadShell["modelSelection"],
    now: DateTime.Utc,
  ) {
    const { subagents } = yield* projections.getThreadRecords(chatId, ["subagents"], {
      subagentStatuses: ["pending", "running"],
    });
    const { tasks } = yield* scheduler.list();
    const linked = new Map(
      items.flatMap(({ handlers }) => handlers.map(({ id, title }) => [id, title] as const)),
    );
    const { items: verdicts } = yield* askCaptainModel({
      cwd: NodeOS.tmpdir(),
      modelSelection,
      outputSchema: StaleVerdicts,
      prompt: staleCheckPrompt({
        items,
        project,
        running: [...new Set(subagents.flatMap(({ title }) => (title ? [title] : [])))],
        // A worker often checks on its work by itself, with a schedule that the list says nothing of.
        schedules: tasks.flatMap(({ title, nextRunAt, enabled, threadId }) => {
          const isOwn = threadId === chatId;
          const worker = isOwn ? undefined : linked.get(threadId ?? "");
          return enabled && (isOwn || (worker !== undefined && nextRunAt !== null))
            ? [{ title, nextRunAt, worker }]
            : [];
        }),
        now,
        server: { version: packageJson.version, startedAt },
      }),
    }).pipe(Effect.provideContext(services));
    yield* Effect.logInfo("checked for work left lying in a project's list", {
      threadId: chatId,
      verdicts: verdicts.map(({ item, verdict }) => `${items[item - 1]?.key}: ${verdict}`),
    });
    // One without a verdict is asked about again with the next look.
    return verdicts.flatMap(({ item, verdict, why }) => {
      const stale = items[item - 1];
      return stale === undefined ? [] : [{ stale, verdict, why }];
    });
  });

  const check: StaleEntryCheck["Service"]["check"] = Effect.fn("StaleEntryCheck.check")(
    function* () {
      for (const record of yield* store.records) {
        if (record.coordinatorThreadId === null) continue;
        yield* checkProject(record, record.coordinatorThreadId).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Could not check a project's list for work left lying", {
              slug: record.slug,
              cause,
            }),
          ),
        );
      }
    },
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not check the projects' lists for work left lying", { cause }),
    ),
  );

  return {
    check,
    // Not right away: threads a restart cut off are still being resumed then.
    start: () =>
      forkParked(
        check().pipe(Effect.repeat(Schedule.spaced(EVERY)), Effect.delay(EVERY), Effect.asVoid),
      ),
  } satisfies StaleEntryCheck["Service"];
});

export const layer = Layer.effect(StaleEntryCheck, make);
