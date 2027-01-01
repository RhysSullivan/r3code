import * as NodeOS from "node:os";
import {
  CommandId,
  type MessageId,
  type RunId,
  type ThreadId,
  type TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import {
  isUserAuthoredMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { forkParked } from "../serverActivation.ts";
import {
  captainMovedMessage,
  captainReminderMessage,
  type CaptainReminderReason,
  finishedTasksOwed,
  hasUnansweredUserMessage,
  isAssignmentRun,
  isOpenCaptainTask,
  isSaid,
  mayHaveHeardOfTask,
  readUntoldMoves,
} from "./captain.ts";
import { sentMessageFromToolItem } from "@t3tools/shared/toolOutput";
import * as TopicProjectResponsibilities from "../topicProjects/TopicProjectResponsibilities.ts";
import { isWatched } from "../topicProjects/staleEntries.ts";
import { tellClearedWaits } from "../topicProjects/clearedWaits.ts";
import { fillEmptyLists } from "../topicProjects/topicProjectOverview.ts";
import * as ChatNotificationStore from "../topicProjects/ChatNotificationStore.ts";
import * as TopicProjectStore from "../topicProjects/TopicProjectStore.ts";
import * as TopicProjectWorkDone from "../topicProjects/TopicProjectWorkDone.ts";
import * as ReplyAnswers from "../topicProjects/ReplyAnswers.ts";
import * as SeenMessages from "../push/SeenMessages.ts";
import { type CaptainReminderCheck, MESSAGES_READ, stillOwed } from "./captainReminderCheck.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

/** How far back the check of a silent turn looks for what the user was told. */
const RUNS_READ = 40;

/** Threads moved together arrive as separate moves, and one wake covers them. */
const MOVE_SETTLE = "1 second";

/** By then the server has decided what goes on after a restart. */
const RECOVERED = "20 seconds";

/** How often it is looked for replies whose turn ended without an answer. */
const SWEEP_EVERY = "1 minute";

/** What only an agent does that has the message its turn began with. */
const DONE_BY_AGENT: ReadonlySet<string> = new Set([
  "assistant_message",
  "reasoning",
  "command_execution",
  "dynamic_tool",
  "file_change",
  "file_search",
  "web_search",
  "todo_list",
  "proposed_plan",
  "subagent",
  "approval_request",
  "user_input_request",
] satisfies ReadonlyArray<OrchestrationV2TurnItem["type"]>);

const OVER: ReadonlySet<string> = new Set(["completed", "cancelled", "failed", "interrupted"]);

/** Whether a turn is over that the user did not take out of the queue again. */
const isLostIn = ({ status, startedAt }: Pick<OrchestrationV2Run, "status" | "startedAt">) =>
  status !== "cancelled" || startedAt !== null;

const isUntoldMove = (
  event: OrchestrationV2DomainEvent,
): event is Extract<OrchestrationV2DomainEvent, { readonly type: "turn-item.updated" }> =>
  event.type === "turn-item.updated" &&
  event.payload.type === "system_notice" &&
  event.payload.status === "completed" &&
  event.payload.captainThread?.told === false &&
  event.payload.captainThread.said === undefined;

/**
 * A captain's text is hidden, so a turn that ends without `message_user` leaves the user with
 * silence, whether they just wrote or work they asked for just finished. This asks once for what is
 * missing. The reminder is neither a user message nor a result, so a captain that ignores it is not
 * asked again. Every reason to remind it belongs in that one message.
 */
export class CaptainReplyReactor extends Context.Service<
  CaptainReplyReactor,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly handle: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
    /** Wakes a captain that was given a thread, so the user hears what becomes of it. */
    readonly handleMove: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
    /** Keeps a project's finished work in step with what is said about it in its main chat. */
    readonly followWorkDone: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
    /** Settles a question in the user's Notifications that they just answered in its chat. */
    readonly checkAnswer: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
    /** Brings what an agent answers to a reply of the user back to their Notifications. */
    readonly followAnswer: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
    /** Finds the replies whose turn ended without one, also when no event tells of it. */
    readonly sweepAnswers: Effect.Effect<void>;
  }
>()("t3/orchestration-v2/CaptainReplyReactor") {}

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const projects = yield* TopicProjectStore.TopicProjectStore;
  const chats = yield* ChatNotificationStore.ChatNotificationStore;

  // The checks here need a model, which only the running server has.
  const services = yield* Effect.context<never>();
  const seen = yield* SeenMessages.SeenMessages;
  const answers = yield* ReplyAnswers.make(projections, engine.dispatch);
  const inStores = <A, E>(
    effect: Effect.Effect<
      A,
      E,
      TopicProjectStore.TopicProjectStore | ChatNotificationStore.ChatNotificationStore
    >,
  ) =>
    effect.pipe(
      Effect.provideService(TopicProjectStore.TopicProjectStore, projects),
      Effect.provideService(ChatNotificationStore.ChatNotificationStore, chats),
      Effect.provideContext(services),
    );
  const followAnswer = (event: OrchestrationV2DomainEvent) => inStores(answers.follow(event));
  const sweepAnswers = inStores(answers.sweep);
  // The end of a run is announced more than once, and one answer about it is enough.
  const checked = new Set<RunId>();
  // So is a message of the user, which needs to be weighed against an open question once.
  const weighed = new Map<TurnItemId, string>();
  // What each message says now, and where it is. Until its turn begins, the user can change it or
  // take it back, and it can move to another turn.
  const said = new Map<
    TurnItemId,
    { readonly digest: string; readonly place: ReturnType<typeof TopicProjectWorkDone.placeOf> }
  >();
  // Turns with a message of the user, until their agent shows that it has it.
  const unread = new Set<RunId>();

  /** Threads of open entries in a captain's list. T3 tells it when one of those is left lying. */
  const watchedThreads = Effect.fnUntraced(function* (captainId: ThreadId) {
    const project = yield* TopicProjectResponsibilities.findCoordinatedProject(projects, captainId);
    const { entries } = Option.isNone(project)
      ? { entries: [] }
      : yield* projects.responsibilities(project.value.slug);
    const now = DateTime.formatIso(yield* DateTime.now);
    return new Set<ThreadId | null>(
      entries
        .filter((entry) => isWatched(entry, now))
        .flatMap(({ handlers }) =>
          handlers.flatMap((handler) => (handler.type === "thread" ? [handler.threadId] : [])),
        ),
    );
  });

  /** Finished work the user waits for and this run said nothing about, with what tells if they know. */
  const finishedInSilence = Effect.fnUntraced(function* (
    threadId: ThreadId,
    runIds: ReadonlyArray<RunId>,
  ) {
    const thread = yield* projections.getThreadRecords(
      threadId,
      ["runs", "subagents", "turnItems"],
      { turnItemTypes: ["user_message", "notification"] },
    );
    // Tool calls are most of a long chat, so read only as far back as there is open work.
    const needed = new Set<RunId | null>([
      ...runIds,
      ...thread.subagents.filter(isOpenCaptainTask).map((task) => task.runId),
    ]);
    const since = Math.min(
      ...thread.runs.filter((run) => needed.has(run.id)).map((run) => run.ordinal),
    );
    const said = yield* projections.getThreadRecords(threadId, ["turnItems"], {
      turnItemRunIds: thread.runs.filter((run) => run.ordinal >= since).map((run) => run.id),
      turnItemTypes: ["dynamic_tool"],
    });
    const owed = finishedTasksOwed({
      runIds,
      runs: thread.runs,
      tasks: thread.subagents,
      items: [...thread.turnItems, ...said.turnItems],
    });
    const watched =
      owed.length === 0 ? new Set<ThreadId | null>() : yield* watchedThreads(threadId);
    const tasks: Array<{ readonly task: (typeof owed)[number]; readonly title: string }> = [];
    let goesOn = true;
    for (const task of owed) {
      // A thread that still asks the user something shows that in the chat itself.
      const child =
        task.childThreadId === null ? null : yield* projections.getThreadShell(task.childThreadId);
      if (child?.pendingRuntimeRequest != null) continue;
      tasks.push({ task, title: task.title?.trim() || child?.title || "a task" });
      goesOn &&=
        watched.has(task.childThreadId) ||
        // A command nobody waits for, such as a dev server, brings no further report.
        child?.pendingBackgroundTasks?.some(({ awaited }) => awaited === true) === true ||
        thread.subagents.some(
          (other) =>
            other.id !== task.id &&
            isOpenCaptainTask(other) &&
            (other.childThreadId === task.childThreadId ||
              (other.runId !== null && runIds.includes(other.runId))),
        );
    }
    return { tasks, goesOn, thread };
  });

  /** What a model reads to tell whether the user already knows. */
  const readForCheck = Effect.fnUntraced(function* (
    threadId: ThreadId,
    runIds: ReadonlyArray<RunId>,
    { tasks, goesOn, thread }: Effect.Success<ReturnType<typeof finishedInSilence>>,
  ) {
    const { turnItems } = yield* projections.getThreadRecords(threadId, ["turnItems"], {
      turnItemRunIds: thread.runs
        .toSorted((left, right) => left.ordinal - right.ordinal)
        .slice(-RUNS_READ)
        .map((run) => run.id),
      turnItemTypes: ["dynamic_tool", "assistant_message"],
    });
    const items = turnItems.toSorted((left, right) => left.ordinal - right.ordinal);
    // What the user already has from a thread itself: what it asked them, and its answers to them.
    const { entries } = yield* chats.sent;
    const toldByThreads = entries.flatMap(({ threadId: from, title, opening, updatedAt }) =>
      tasks.some(
        ({ task }) =>
          task.childThreadId === from &&
          task.startedAt !== null &&
          Date.parse(updatedAt) >= DateTime.toEpochMillis(task.startedAt),
      )
        ? [[title, opening].filter(Boolean).join(": ")]
        : [],
    );
    return {
      tasks: tasks.map(({ task, title }) => ({
        title,
        reports: [
          // It may have answered the captain before its task ended, and been passed on then.
          ...thread.turnItems.flatMap((item) =>
            item.type === "user_message" &&
            item.senderThreadId === task.childThreadId &&
            task.startedAt !== null &&
            DateTime.isGreaterThanOrEqualTo(item.startedAt ?? item.updatedAt, task.startedAt)
              ? [item.text]
              : [],
          ),
          thread.subagents.find(({ id }) => id === task.id)?.result ?? "",
        ].filter((text) => text.trim() !== ""),
      })),
      told: [
        ...items
          .flatMap((item) =>
            item.type === "dynamic_tool" ? (sentMessageFromToolItem(item) ?? []) : [],
          )
          .slice(-MESSAGES_READ),
        ...toldByThreads.slice(-MESSAGES_READ),
      ],
      closing:
        items
          .flatMap((item) =>
            item.type === "assistant_message" && item.runId !== null && runIds.includes(item.runId)
              ? [item.text]
              : [],
          )
          .at(-1) ?? "",
      goesOn,
    } satisfies CaptainReminderCheck;
  });

  // Runs for every lifecycle event; most return before any read.
  const react = Effect.fnUntraced(
    function* (
      event: OrchestrationV2DomainEvent,
      /** Runs what waits for a model, which must not hold up the events of other captains. */
      later: (followUp: Effect.Effect<void>) => Effect.Effect<void, never, Scope.Scope>,
    ) {
      if (event.type !== "run.updated") return;
      const { status } = event.payload;
      // A run a restart cancels goes on in the next one, and so does what it said.
      if (status !== "completed" && status !== "failed" && status !== "interrupted") return;
      const { threadId } = event;
      const runId = event.payload.id;
      const thread = yield* projections.getThread(threadId);
      if (thread.captain == null || thread.archivedAt !== null || thread.deletedAt !== null) return;
      const run = event.payload;
      const missed = yield* TopicProjectResponsibilities.settleTurn(projections, {
        threadId,
        runId,
        startedAt: run.startedAt ?? run.requestedAt,
        userMessageId: run.userMessageId,
        stopped: status === "interrupted",
      }).pipe(
        Effect.provideService(TopicProjectStore.TopicProjectStore, projects),
        // The next turn checks these messages again.
        Effect.catch((cause) =>
          Effect.logWarning("checking a project's list failed", { threadId, cause }).pipe(
            Effect.as([]),
          ),
        ),
      );
      const reasons: Array<CaptainReminderReason> =
        missed.length === 0 ? [] : [{ type: "unaccounted", messages: missed }];
      const remind = Effect.suspend(() =>
        reasons.length === 0
          ? Effect.void
          : engine.dispatch(
              captainReminderMessage(
                {
                  commandId: CommandId.make(`server:captain-unanswered:${runId}`),
                  threadId,
                  runId,
                },
                reasons,
              ),
            ),
      );
      if (status !== "completed") {
        yield* remind;
        if (thread.captain.status === undefined) return;
        yield* engine.dispatch({
          type: "captain_status.record",
          commandId: CommandId.make(`server:captain-status-ended:${runId}`),
          threadId,
          runId,
          status: null,
        });
        return;
      }
      // What a run cut short was asked is still to be answered in the one that goes on for it.
      const runIds = [runId];
      let assignment = isAssignmentRun(event.payload);
      let source = event.payload.restartContinuationOfRunId;
      while (source !== undefined && !runIds.includes(source)) {
        runIds.push(source);
        const { runs } = yield* projections.getThreadRecords(threadId, ["runs"], {
          runIds: [source],
        });
        assignment ||= runs.some(isAssignmentRun);
        source = runs[0]?.restartContinuationOfRunId;
      }
      const { turnItems } = yield* projections.getThreadRecords(threadId, ["turnItems"], {
        turnItemRunIds: runIds,
        turnItemTypes: ["user_message", "notification", "dynamic_tool"],
      });
      if (hasUnansweredUserMessage(turnItems, thread.captain)) reasons.push({ type: "unanswered" });
      if (assignment && !turnItems.some(isSaid)) reasons.push({ type: "assigned" });
      const finished = turnItems.some(mayHaveHeardOfTask)
        ? yield* finishedInSilence(threadId, runIds)
        : undefined;
      if (finished !== undefined && finished.tasks.length > 0) {
        const alone = reasons.length === 0;
        reasons.push({ type: "finished", titles: finished.tasks.map(({ title }) => title) });
        // A captain that is woken anyway judges this itself.
        if (alone) {
          if (checked.has(runId)) return;
          checked.add(runId);
          const check = readForCheck(threadId, runIds, finished).pipe(
            Effect.flatMap((read) =>
              stillOwed(read, { cwd: NodeOS.tmpdir(), modelSelection: thread.modelSelection }),
            ),
            Effect.provideContext(services),
            // Better a needless reminder than work the user never hears of.
            Effect.catchCause((cause) =>
              Effect.logInfo("could not check whether the user knows of finished work", {
                threadId,
                cause,
              }).pipe(Effect.as(true)),
            ),
          );
          return yield* later(
            check.pipe(
              Effect.flatMap((owed) => (owed ? remind : Effect.void)),
              Effect.catchCause((cause) =>
                Effect.logWarning("reminding a captain of finished work failed", {
                  threadId,
                  cause,
                }),
              ),
            ),
          );
        }
      }
      yield* remind;
    },
    (effect, event) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("following up on a captain's run failed", {
            threadId: event.threadId,
            cause,
          }),
        ),
      ),
  );

  const handle: CaptainReplyReactor["Service"]["handle"] = (event) =>
    Effect.scoped(react(event, (followUp) => followUp));

  // Also untraced: it mostly sleeps, and the message it sends has its own span.
  const handleMove: CaptainReplyReactor["Service"]["handleMove"] = Effect.fnUntraced(
    function* (event) {
      if (!isUntoldMove(event)) return;
      const { threadId } = event;
      yield* Effect.sleep(MOVE_SETTLE);
      const moves = (yield* readUntoldMoves(projections, threadId)).filter(
        ({ captainThread }) => captainThread.said === undefined,
      );
      // An undone or delivered move is gone from these, and the last of several speaks for them all.
      if (moves.at(-1)?.id !== event.payload.id) return;
      const captain = yield* projections.getThreadRecords(threadId, ["runs"], {
        runStatuses: ["preparing", "starting", "running", "waiting"],
        includeLatestExecutedRun: true,
      });
      if (captain.thread.captain == null || captain.thread.archivedAt !== null) return;
      if (captain.thread.deletedAt !== null) return;
      const active = captain.runs.some((run) => run.completedAt === null);
      // Stop pressed since the move holds; the captain's next message brings the news.
      const stopped = captain.runs.some(
        (run) =>
          run.status === "interrupted" &&
          run.completedAt !== null &&
          DateTime.isGreaterThanOrEqualTo(run.completedAt, event.occurredAt),
      );
      if (stopped && !active) return;
      // A thread that left matters now only to a captain that may be about to use it.
      const assigned = moves.some(({ captainThread }) => captainThread.taken);
      if (!active && !assigned) return;
      yield* engine.dispatch(captainMovedMessage({ threadId, moveId: event.payload.id, assigned }));
    },
    (effect, event) =>
      effect.pipe(
        // Its next message still brings the news.
        Effect.catchCause((cause) =>
          Effect.logWarning("waking a captain for a moved thread failed", {
            threadId: event.threadId,
            cause,
          }),
        ),
      ),
  );

  const messageOf = Effect.fnUntraced(function* (threadId: ThreadId, messageId: MessageId) {
    const { messages } = yield* projections.getThreadRecords(threadId, ["messages"], {
      messageIds: [messageId],
    });
    return messages.find(({ id }) => id === messageId);
  });

  /** The message of the user that an event is about, as far as it can answer something. */
  const readReply = Effect.fnUntraced(function* (event: OrchestrationV2DomainEvent) {
    if (event.type === "turn-item.updated") {
      const item = event.payload;
      return item.type === "user_message" && isUserAuthoredMessage(item) ? item : undefined;
    }
    if (event.type !== "run.created" && event.type !== "run.updated") return undefined;
    const { id: runId, threadId, status, userMessageId } = event.payload;
    if (status !== "queued") return undefined;
    const message = yield* messageOf(threadId, userMessageId);
    return message?.runId === runId ? TopicProjectWorkDone.queuedItem(message, runId) : undefined;
  });

  const takeBack = (threadId: ThreadId, itemId: TurnItemId, isLost = false) => {
    said.delete(itemId);
    return TopicProjectWorkDone.takeBack(threadId, itemId, isLost);
  };

  /** The turn is over, and nothing shows that its agent ever had what the user wrote in it. */
  const takeBackIn = Effect.fnUntraced(function* (
    threadId: ThreadId,
    runId: RunId,
    isLost: boolean,
  ) {
    for (const reply of yield* TopicProjectWorkDone.listUnread) {
      if (reply.threadId !== threadId || reply.runId !== runId) continue;
      const message = yield* messageOf(threadId, reply.messageId);
      // It can go on in another turn.
      if (message === undefined || message.runId === runId) {
        yield* takeBack(threadId, reply.itemId, isLost);
      }
    }
  });

  /** Whether the agent has what the user wrote, by what an event says of its turn. */
  const followTurn = Effect.fnUntraced(function* (event: OrchestrationV2DomainEvent) {
    const { threadId } = event;
    if (event.type === "turn-item.updated") {
      const { type, runId, providerTurnId } = event.payload;
      // An error or a notice says nothing of what the agent has.
      if (!DONE_BY_AGENT.has(type) || runId === null || providerTurnId === null) return;
      if (!unread.delete(runId)) return;
      return yield* TopicProjectWorkDone.markRead(threadId, runId);
    }
    if (event.type !== "run.updated") return;
    const { id: runId, status, userMessageId } = event.payload;
    if (!OVER.has(status) || !unread.delete(runId)) return;
    if (status === "completed") return yield* TopicProjectWorkDone.markRead(threadId, runId);
    if ((yield* messageOf(threadId, userMessageId))?.runId === runId) {
      // Also for the model that may be about to say what it answers.
      said.delete(IdAllocator.derive.userTurnItem({ messageId: userMessageId }));
    }
    yield* takeBackIn(threadId, runId, isLostIn(event.payload));
  });

  const followReply = Effect.fnUntraced(function* (event: OrchestrationV2DomainEvent) {
    const item = yield* readReply(event);
    if (item === undefined) return yield* followTurn(event);
    const { id, threadId, runId } = item;
    if (item.status === "cancelled" || item.status === "failed") {
      return yield* takeBack(threadId, id, item.status === "failed");
    }
    const digest = TopicProjectWorkDone.digestOf(item);
    const before = said.get(id)?.digest ?? (yield* TopicProjectWorkDone.digestKept(threadId, id));
    said.set(id, { digest, place: TopicProjectWorkDone.placeOf(item) });
    if (runId !== null) unread.add(runId);
    if (before !== undefined && before !== digest) {
      yield* TopicProjectWorkDone.takeBack(threadId, id);
    }
    yield* TopicProjectWorkDone.moveReply(item);
    yield* TopicProjectWorkDone.follow(projections, item);
  });

  const followWorkDone: CaptainReplyReactor["Service"]["followWorkDone"] = Effect.fnUntraced(
    function* (event) {
      const item = TopicProjectWorkDone.spokenItem(event);
      yield* (
        item?.type === "dynamic_tool"
          ? TopicProjectWorkDone.follow(projections, item)
          : followReply(event)
      ).pipe(
        Effect.provideService(TopicProjectStore.TopicProjectStore, projects),
        Effect.provideService(ChatNotificationStore.ChatNotificationStore, chats),
        Effect.catchCause((cause) =>
          Effect.logWarning("linking a message to a project's finished work failed", {
            threadId: event.threadId,
            cause,
          }),
        ),
      );
    },
  );

  const checkAnswer: CaptainReplyReactor["Service"]["checkAnswer"] = Effect.fnUntraced(
    function* (event) {
      const item = yield* readReply(event);
      if (item === undefined || item.status === "cancelled" || item.status === "failed") return;
      const { id, threadId } = item;
      const digest = TopicProjectWorkDone.digestOf(item);
      if (weighed.get(id) === digest) return;
      weighed.set(id, digest);
      const whereNow = () => {
        const now = said.get(id);
        return now?.digest === digest ? now.place : undefined;
      };
      yield* Effect.gen(function* () {
        yield* TopicProjectWorkDone.settleAnswered(projections, item, whereNow);
        // The agent can have gone on while the model was thinking.
        const runId = whereNow()?.runId;
        if (runId != null && !unread.has(runId)) {
          yield* TopicProjectWorkDone.markRead(threadId, runId);
        }
      }).pipe(
        Effect.provideService(TopicProjectStore.TopicProjectStore, projects),
        Effect.provideService(ChatNotificationStore.ChatNotificationStore, chats),
        Effect.provideContext(services),
      );
    },
    (effect, event) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("could not check whether the user answered a question", {
            threadId: event.threadId,
            cause,
          }),
        ),
      ),
  );

  /** What became of a reply while nobody listened, as a restart can call off a turn. */
  const lookAfter = Effect.fnUntraced(
    function* (reply: Effect.Success<typeof TopicProjectWorkDone.listUnread>[number]) {
      const { threadId, itemId, messageId } = reply;
      const runId = (yield* messageOf(threadId, messageId))?.runId;
      if (runId == null) return yield* takeBack(threadId, itemId);
      const { runs, turnItems } = yield* projections.getThreadRecords(
        threadId,
        ["runs", "turnItems"],
        { runIds: [runId], turnItemIds: [itemId] },
      );
      const run = runs.find(({ id }) => id === runId);
      const status = run?.status;
      if (status === undefined || OVER.has(status)) unread.delete(runId);
      const isCalledOff = turnItems.some((item) => item.status === "cancelled");
      if (status === "completed" && !isCalledOff) {
        return yield* TopicProjectWorkDone.markRead(threadId, runId);
      }
      if (isCalledOff || status === undefined || OVER.has(status)) {
        yield* takeBack(threadId, itemId, !isCalledOff && run !== undefined && isLostIn(run));
      }
    },
    (effect, { threadId }) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("could not tell whether an agent got a reply", { threadId, cause }),
        ),
      ),
  );

  const followUnread = Effect.gen(function* () {
    for (const { runId } of yield* TopicProjectWorkDone.listUnread) {
      if (runId !== null) unread.add(runId);
    }
    yield* Effect.sleep(RECOVERED);
    yield* Effect.forEach(yield* TopicProjectWorkDone.listUnread, lookAfter);
  }).pipe(
    Effect.provideService(TopicProjectStore.TopicProjectStore, projects),
    Effect.provideService(ChatNotificationStore.ChatNotificationStore, chats),
    Effect.catchCause((cause) =>
      Effect.logWarning("looking for replies that no agent got failed", { cause }),
    ),
  );

  const fillLists = fillEmptyLists({ ...projections, dispatch: engine.dispatch }).pipe(
    Effect.provideService(TopicProjectStore.TopicProjectStore, projects),
    Effect.catchCause((cause) =>
      Effect.logWarning("filling the projects' lists failed", { cause }),
    ),
  );

  const start: CaptainReplyReactor["Service"]["start"] = Effect.fn("CaptainReplyReactor.start")(
    function* () {
      yield* forkParked(
        Stream.runForEach(
          Stream.merge(Stream.succeed(undefined), projects.nestingChanges),
          () => fillLists,
        ),
      );
      yield* forkParked(
        tellClearedWaits({ dispatch: engine.dispatch }).pipe(
          Effect.provideService(TopicProjectStore.TopicProjectStore, projects),
          Effect.catchCause((cause) =>
            Effect.logWarning("telling captains what no longer waits for the user failed", {
              cause,
            }),
          ),
        ),
      );
      yield* forkParked(
        TopicProjectResponsibilities.fillOldEntries(projections).pipe(
          Effect.provideService(TopicProjectStore.TopicProjectStore, projects),
          Effect.catchCause((cause) =>
            Effect.logWarning("linking older entries to their messages failed", { cause }),
          ),
        ),
      );
      yield* forkParked(followUnread);
      yield* forkParked(
        Stream.runForEach(seen.changes, (one) => inStores(answers.followSeen(one))),
      );
      yield* forkParked(
        sweepAnswers.pipe(Effect.repeat(Schedule.spaced(SWEEP_EVERY)), Effect.delay(SWEEP_EVERY)),
      );
      yield* forkParked(
        Stream.runForEach(engine.streamReactorEvents("lifecycle"), (event) =>
          react(event, (followUp) => Effect.asVoid(Effect.forkScoped(followUp))),
        ).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("captain reply event stream failed", { cause }),
          ),
        ),
      );
      yield* forkParked(
        Stream.runForEach(engine.streamReactorEvents("withTurnItems"), (event) =>
          isUntoldMove(event)
            ? Effect.forkScoped(handleMove(event))
            : followWorkDone(event).pipe(
                // A model can take a while, which must not hold up what else is said.
                Effect.andThen(Effect.forkScoped(checkAnswer(event))),
                Effect.andThen(Effect.forkScoped(followAnswer(event))),
              ),
        ).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("captain move event stream failed", { cause }),
          ),
        ),
      );
    },
  );

  return {
    start,
    handle,
    handleMove,
    followWorkDone,
    checkAnswer,
    followAnswer,
    sweepAnswers,
  } satisfies CaptainReplyReactor["Service"];
});

export const layer = Layer.effect(CaptainReplyReactor, make).pipe(
  Layer.provide(SeenMessages.layer),
);
