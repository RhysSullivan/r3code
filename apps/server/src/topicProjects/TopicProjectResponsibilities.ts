import {
  CommandId,
  MessageId,
  type RunId,
  type ThreadId,
  type TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import {
  awaitsCaptainReply,
  isUserAuthoredMessage,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import {
  isClosedResponsibility,
  isSnoozedResponsibility,
  type Responsibility,
  type ResponsibilityHandler,
  type ResponsibilityUserChange,
} from "@t3tools/contracts/responsibility";
import {
  OrchestratorMcpFailure,
  type OrchestratorMcpDelegateTaskResult,
} from "@t3tools/contracts/orchestratorMcp";
import { TopicProjectResponsibilityNotFoundError } from "@t3tools/contracts/topicProject";
import { sentMessageFromToolItem } from "@t3tools/shared/toolOutput";
import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import {
  quietCaptainMessage,
  quoteMessages,
  RESPONSIBILITIES_LIST_TOOL,
} from "../orchestration-v2/captain.ts";
import type {
  ProjectionRecordField,
  ProjectionRecordFilter,
  ProjectionRecords,
} from "../orchestration-v2/ProjectionStore.ts";
import type { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import {
  applyCaptainChange,
  applyUserChange,
  type CaptainMessage,
  type ChatMessage,
  fillMessages,
  linkMessages,
  type ResponsibilityState,
  settleChat,
  trackChat,
  unaccountedMessages,
} from "./responsibilities.ts";
import * as TopicProjectStore from "./TopicProjectStore.ts";

/** Enough for almost every turn. Wakes count as user messages here too. */
const RECENT_MESSAGES = 200;

/** Threads as the projection store reads them, or as the services on top of it do. */
export interface ThreadReads<E> {
  readonly getThreadRecords: <K extends ProjectionRecordField>(
    threadId: ThreadId,
    fields: ReadonlyArray<K>,
    filter?: ProjectionRecordFilter,
  ) => Effect.Effect<ProjectionRecords<K>, E>;
  readonly getThreadShell: (
    threadId: ThreadId,
  ) => Effect.Effect<OrchestrationV2ThreadShell | null, E>;
}

const quote = (text: string) => JSON.stringify(text);
const timestamp = Effect.map(DateTime.now, DateTime.formatIso);

/** The user's own words: no scheduled prompt, and nothing a guest wrote. */
const isFromUser = (message: OrchestrationV2ConversationMessage) =>
  awaitsCaptainReply(message) && isUserAuthoredMessage(message);

const isUnderWay = (run: Pick<OrchestrationV2Run, "status"> | undefined) =>
  run === undefined ||
  run.status === "preparing" ||
  run.status === "queued" ||
  run.status === "starting" ||
  run.status === "running" ||
  run.status === "waiting";

/**
 * What the user wrote in a project's main chat, oldest first, and whether a turn is about to start
 * or under way, whoever asked for it.
 */
export const readChat = Effect.fn("TopicProjectResponsibilities.readChat")(function* <E>(
  threads: Pick<ThreadReads<E>, "getThreadRecords">,
  threadId: ThreadId,
  /** Reads at least from here on, or everything without it. */
  since?: string,
) {
  const read = (limit?: number) =>
    Effect.map(
      threads.getThreadRecords(threadId, ["messages"], {
        messageRoles: ["user"],
        ...(limit === undefined ? {} : { recentMessageLimit: limit }),
      }),
      (records) => records.messages,
    );
  const recent = since === undefined ? undefined : yield* read(RECENT_MESSAGES);
  const oldest = recent?.[0];
  // What is left out here would count as dealt with.
  const messages =
    recent !== undefined &&
    since !== undefined &&
    (recent.length < RECENT_MESSAGES ||
      (oldest !== undefined && DateTime.formatIso(oldest.createdAt) < since))
      ? recent
      : yield* read();
  const runIds = [...new Set(messages.flatMap(({ runId }) => (runId === null ? [] : [runId])))];
  const { runs } =
    runIds.length === 0
      ? { runs: [] }
      : yield* threads.getThreadRecords(threadId, ["runs"], { runIds });
  const runsById = new Map(runs.map((run) => [run.id, run]));
  return {
    // A turn the user holds back in the queue may be far off.
    continues: runs.some((run) => isUnderWay(run) && run.queueHeld !== true),
    messages: messages.filter(isFromUser).flatMap((message): ChatMessage[] => {
      const run = message.runId === null ? undefined : runsById.get(message.runId);
      // The user took it back: rewound the chat, or removed it from the queue.
      if (
        run?.status === "rolled_back" ||
        (run?.status === "cancelled" && run.startedAt === null)
      ) {
        return [];
      }
      return [
        {
          messageId: message.id,
          text: message.text,
          sentAt: DateTime.formatIso(message.createdAt),
          pending: isUnderWay(run),
        },
      ];
    }),
  };
});

/** The project whose main chat this is. */
export const findCoordinatedProject = (
  store: Pick<TopicProjectStore.TopicProjectStore["Service"], "findProjectForThread">,
  threadId: ThreadId,
) =>
  Effect.map(
    store.findProjectForThread(threadId),
    Option.filter((project) => project.coordinatorThreadId === threadId),
  );

/**
 * Starts tracking with the message that began this turn, or an earlier one that still waits, if the
 * chat is not tracked yet.
 */
const tracked = (
  state: ResponsibilityState,
  threadId: ThreadId,
  messages: ReadonlyArray<ChatMessage>,
  startedAt: string,
) => {
  const began = messages.findLast(({ sentAt, pending }) => !pending && sentAt <= startedAt);
  const waiting = messages.find(({ pending }) => pending);
  const [since = startedAt] = [began?.sentAt ?? startedAt, waiting?.sentAt ?? startedAt].sort();
  return trackChat(state, threadId, since);
};

const Ids = Schema.Array(Schema.String);
const Named = Schema.optionalKey(Schema.Struct({ responsibilities: Schema.optionalKey(Ids) }));
/** Where a message says what it is about. Older ones have `mention` as `workDone`. */
const NamingInput = Schema.Struct({
  about: Schema.optionalKey(Ids),
  mention: Named,
  workDone: Named,
});
const readNaming = Schema.decodeUnknownOption(
  Schema.Union([NamingInput, Schema.fromJsonString(NamingInput)]),
);
const namedBy = (input: unknown): ReadonlyArray<string> =>
  Option.match(readNaming(input), {
    onNone: () => [],
    onSome: ({ about = [], mention, workDone }) => [
      ...about,
      ...((mention ?? workDone)?.responsibilities ?? []),
    ],
  });

/** What the captain told the user in these turns, by turn and oldest first. */
const readSaid = Effect.fn("TopicProjectResponsibilities.readSaid")(function* <E>(
  threads: Pick<ThreadReads<E>, "getThreadRecords">,
  threadId: ThreadId,
  runIds: ReadonlyArray<RunId>,
) {
  const { turnItems } = yield* threads.getThreadRecords(threadId, ["turnItems"], {
    turnItemRunIds: runIds,
    turnItemTypes: ["dynamic_tool"],
  });
  const said = new Map<RunId, CaptainMessage[]>();
  for (const item of turnItems.toSorted((left, right) => left.ordinal - right.ordinal)) {
    if (item.type !== "dynamic_tool" || item.status !== "completed" || item.runId === null)
      continue;
    const text = sentMessageFromToolItem(item);
    if (text === undefined || text.trim() === "") continue;
    const messages = said.get(item.runId) ?? [];
    messages.push({
      messageId: MessageId.make(item.id),
      threadId,
      text,
      names: namedBy(item.input),
      sentAt: DateTime.formatIso(item.completedAt ?? item.updatedAt),
    });
    said.set(item.runId, messages);
  }
  return said;
});

/** How far back the last messages to the user are looked for, and how many of them count. */
const TOLD_TURNS = 40;
const TOLD_LATELY = 12;

/** What the user was told: the last messages about anything, and older ones by item, oldest first. */
export const readTold = Effect.fn("TopicProjectResponsibilities.readTold")(function* <E>(
  threads: Pick<ThreadReads<E>, "getThreadRecords">,
  threadId: ThreadId,
  itemIds: ReadonlyArray<TurnItemId>,
) {
  const { runs } = yield* threads.getThreadRecords(threadId, ["runs"]);
  const said = yield* readSaid(
    threads,
    threadId,
    runs
      .toSorted((left, right) => left.ordinal - right.ordinal)
      .slice(-TOLD_TURNS)
      .map(({ id }) => id),
  );
  const { turnItems } = yield* threads.getThreadRecords(threadId, ["turnItems"], {
    turnItemIds: itemIds,
  });
  const byItem = new Map<string, string>();
  for (const item of turnItems) {
    const text = item.type === "dynamic_tool" ? sentMessageFromToolItem(item) : undefined;
    if (text !== undefined) byItem.set(item.id, text);
  }
  return { byItem, lately: [...said.values()].flat().slice(-TOLD_LATELY) };
});

const SCHEDULED_MESSAGE = /^scheduled-task-message:(.+):\d+:(?:scheduled|manual)$/u;
const SCHEDULED_WEBHOOK_MESSAGE = /^scheduled-task-message:(.+):webhook:/u;

/** The scheduled task that started a turn. Its message id begins with it. */
const scheduledTaskOf = ({ userMessageId }: Pick<OrchestrationV2Run, "userMessageId">) =>
  (SCHEDULED_MESSAGE.exec(userMessageId) ?? SCHEDULED_WEBHOOK_MESSAGE.exec(userMessageId))?.[1];

/** Links the entries the running turn just changed to what it told the user so far. */
export const linkRunningTurn = Effect.fn("TopicProjectResponsibilities.linkRunningTurn")(function* <
  E,
>(threads: Pick<ThreadReads<E>, "getThreadRecords">, slug: string, threadId: ThreadId) {
  const store = yield* TopicProjectStore.TopicProjectStore;
  const { runs } = yield* threads.getThreadRecords(threadId, ["runs"], {
    runStatuses: ["running", "waiting"],
  });
  const run = runs.at(-1);
  if (run === undefined) return;
  const said = (yield* readSaid(threads, threadId, [run.id])).get(run.id) ?? [];
  if (said.length === 0) return;
  yield* store.changeResponsibilities(slug, (state) =>
    Effect.succeed([
      linkMessages(state, {
        said,
        startedAt: DateTime.formatIso(run.startedAt ?? run.requestedAt),
        scheduledTaskId: scheduledTaskOf(run),
        ended: false,
      }),
      undefined,
    ] as const),
  );
});

/** Turns read at a time while entries get messages from earlier ones. */
const FILL_TURNS = 25;
/**
 * Gives the entries of every project from before `message` existed the message they lead to, and
 * puts right those that lead to one about something else. Runs once per project, after an update.
 */
export const fillOldEntries = Effect.fn("TopicProjectResponsibilities.fillOldEntries")(function* <
  E,
>(threads: Pick<ThreadReads<E>, "getThreadRecords">) {
  const store = yield* TopicProjectStore.TopicProjectStore;
  for (const { record } of yield* store.list) {
    const { slug, coordinatorThreadId: threadId } = record;
    if (threadId === null) continue;
    yield* Effect.gen(function* () {
      const { entries, messagesFilled, messagesChecked } = yield* store.responsibilities(slug);
      if ((messagesFilled === true && messagesChecked === true) || entries.length === 0) return;
      const { runs } = yield* threads.getThreadRecords(threadId, ["runs"]);
      const started = runs.filter(({ startedAt }) => startedAt !== null);
      const said = new Map<RunId, ReadonlyArray<CaptainMessage>>();
      // A captain's chat can hold thousands of tool calls.
      for (const page of Array.chunksOf(started, FILL_TURNS)) {
        const messages = yield* readSaid(
          threads,
          threadId,
          page.map(({ id }) => id),
        );
        for (const [runId, texts] of messages) said.set(runId, texts);
      }
      const turns = started.map((run) => ({
        startedAt: DateTime.formatIso(run.startedAt ?? run.requestedAt),
        endedAt: run.completedAt === null ? null : DateTime.formatIso(run.completedAt),
        scheduledTaskId: scheduledTaskOf(run),
        said: said.get(run.id) ?? [],
      }));
      yield* store.changeResponsibilities(slug, (state) =>
        Effect.succeed([fillMessages(state, turns), undefined] as const),
      );
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not link a project's list to its chat", { slug, cause }),
      ),
    );
  }
});

/**
 * Checks a project's main chat after a turn. Returns what to remind the captain of, if anything;
 * what it was reminded of before is in the list by then.
 */
export const settleTurn = Effect.fn("TopicProjectResponsibilities.settleTurn")(function* <E>(
  threads: Pick<ThreadReads<E>, "getThreadRecords">,
  input: {
    readonly threadId: ThreadId;
    readonly runId: RunId;
    readonly startedAt: DateTime.Utc;
    readonly userMessageId: MessageId;
    /** The user stopped the turn. */
    readonly stopped: boolean;
  },
) {
  const store = yield* TopicProjectStore.TopicProjectStore;
  const project = yield* findCoordinatedProject(store, input.threadId);
  if (Option.isNone(project)) return [];
  const startedAt = DateTime.formatIso(input.startedAt);
  const { chat, entries } = yield* store.responsibilities(project.value.slug);
  const scheduledTaskId = scheduledTaskOf(input);
  const said =
    entries.length === 0
      ? []
      : ((yield* readSaid(threads, input.threadId, [input.runId])).get(input.runId) ?? []);
  const { messages, continues } = yield* readChat(
    threads,
    input.threadId,
    chat?.threadId === input.threadId ? chat.since : startedAt,
  );
  const now = yield* timestamp;
  return yield* store.changeResponsibilities(project.value.slug, (state) =>
    Effect.sync(() => {
      const settled = settleChat(tracked(state, input.threadId, messages, startedAt), {
        threadId: input.threadId,
        runId: input.runId,
        messages,
        continues,
        canNudge: !input.stopped,
        now,
      });
      const linked = linkMessages(settled.state, { said, startedAt, scheduledTaskId, ended: true });
      return [linked, settled.nudge] as const;
    }),
  );
});

/** Applies what the user did in the list, and wakes the captain when it has something to do. */
export const changeByUser = Effect.fn("TopicProjectResponsibilities.changeByUser")(function* (
  threads: Pick<ThreadManagementService["Service"], "dispatch" | "getThreadShell">,
  slug: string,
  change: ResponsibilityUserChange,
) {
  const store = yield* TopicProjectStore.TopicProjectStore;
  const now = yield* timestamp;
  const outcome = yield* store.changeResponsibilities(slug, (state) =>
    Effect.gen(function* () {
      const result = applyUserChange(state, change, now);
      if (result === undefined) {
        return yield* new TopicProjectResponsibilityNotFoundError({
          slug,
          id: change.type === "add" ? "" : change.id,
        });
      }
      return [result.state, result] as const;
    }),
  );
  const { coordinatorThreadId: threadId } = yield* store.get(slug);
  if (outcome.wakes && threadId !== null) {
    yield* Effect.gen(function* () {
      const chat = yield* threads.getThreadShell(threadId);
      if (chat === null || chat.deletedAt !== null || chat.archivedAt !== null) return;
      if (chat.captain == null) return;
      yield* threads.dispatch(
        quietCaptainMessage(
          {
            commandId: CommandId.make(`server:responsibility-changed:${slug}:${now}`),
            threadId,
            messageId: MessageId.make(`message:responsibility-changed:${slug}:${now}`),
          },
          {
            summary: "The user changed the project's list",
            text: "The user changed this project's list of responsibilities by hand. What they changed is under `project_responsibilities`. Act on it. Message them only if they need an answer.",
          },
        ),
      );
    }).pipe(
      // The change is saved, and the captain hears of it with its next message.
      Effect.catch((cause) =>
        Effect.logWarning("Could not wake a captain after the user changed its list", {
          threadId,
          cause,
        }),
      ),
    );
  }
  return outcome.state;
});

export const STATUS_WORDS = {
  not_picked_up: "not picked up yet",
  not_started: "not started",
  in_progress: "in progress",
  built: "built, not live",
  done: "done",
  dropped: "dropped",
} as const;

const describeHandler = Effect.fn("TopicProjectResponsibilities.describeHandler")(function* <E>(
  threads: Pick<ThreadReads<E>, "getThreadShell">,
  handler: ResponsibilityHandler,
) {
  if (handler.type === "captain") return "you";
  if (handler.type === "user") return "the user";
  if (handler.type === "schedule") return `schedule ${quote(handler.title)}`;
  const shell = yield* threads
    .getThreadShell(handler.threadId)
    .pipe(Effect.orElseSucceed(() => null));
  const name = `thread ${quote(shell?.title ?? handler.title)} (\`${handler.threadId}\`)`;
  if (shell === null) return name;
  const { status } = shell;
  return `${name} ${
    status === "waiting"
      ? "is waiting"
      : status === "completed" || status === "idle"
        ? "has finished its turn"
        : status === "failed" || status === "interrupted" || status === "cancelled"
          ? "stopped"
          : "is working"
  }`;
});

export const describeResponsibility = Effect.fn("TopicProjectResponsibilities.describe")(function* <
  E,
>(threads: Pick<ThreadReads<E>, "getThreadShell">, entry: Responsibility) {
  const handlers = yield* Effect.forEach(entry.handlers, (handler) =>
    describeHandler(threads, handler),
  );
  const now = DateTime.formatIso(yield* DateTime.now);
  return [
    `- ${entry.id} [${entry.kind === "task" ? "" : `${entry.kind}, `}${STATUS_WORDS[entry.status]}] ${quote(entry.title)}`,
    ...(handlers.length === 0 ? [] : [`handled by ${handlers.join(", ")}`]),
    ...(entry.note === undefined ? [] : [quote(entry.note)]),
    ...(isSnoozedResponsibility(entry, now)
      ? [`the user put it off until ${entry.snoozed?.until}, do not bring it up before`]
      : []),
    ...(entry.alsoIn === undefined ? [] : [`also shows in ${entry.alsoIn.join(", ")}`]),
  ].join("; ");
});

/**
 * The list as the captain gets it with a message: open entries by id, and as notes the messages it
 * still owes an answer to the list, and what the user changed by hand since it last heard.
 */
export const describeForCaptain = Effect.fn("TopicProjectResponsibilities.describeForCaptain")(
  function* <E>(threads: ThreadReads<E>, threadId: ThreadId, state: ResponsibilityState) {
    const open = state.entries.filter((entry) => !isClosedResponsibility(entry));
    const entries = yield* Effect.forEach(open, (entry) =>
      Effect.map(describeResponsibility(threads, entry), (text) => ({ id: entry.id, text })),
    );
    const missed = unaccountedMessages(
      state,
      threadId,
      state.chat === undefined
        ? []
        : (yield* readChat(threads, threadId, state.chat.since)).messages,
    ).filter(({ pending }) => !pending);
    return {
      entries,
      notes: [
        ...(missed.length === 0
          ? []
          : [`Earlier messages not accounted for yet:\n${quoteMessages(missed)}`]),
        ...(state.untold.length === 0
          ? []
          : [
              `The user changed the list by hand since you last heard. Respect it and do not undo it:\n${state.untold
                .map(({ text }) => `- They ${text}.`)
                .join("\n")}`,
            ]),
      ],
    };
  },
);

/** The open entries as a captain reads them, or only what changed since it last heard. */
export function describeOpenEntries(
  entries: ReadonlyArray<{ readonly id: string; readonly text: string }>,
  versionOf: (text: string) => string,
  held?: ReadonlyArray<{ readonly id: string; readonly version: string }>,
): string {
  const ids = new Set(entries.map(({ id }) => id));
  const heldVersions = new Map(held?.map(({ id, version }) => [id, version]));
  const heldOrder = held?.filter(({ id }) => ids.has(id)).map(({ id }) => id);
  const keptOrder = entries.filter(({ id }) => heldVersions.has(id)).map(({ id }) => id);
  // The order is the user's too, and only the whole list shows it.
  if (held === undefined || heldOrder?.join("\n") !== keptOrder.join("\n")) {
    return entries.length === 0
      ? "Nothing open."
      : `Open, in the user's order. \`${RESPONSIBILITIES_LIST_TOOL}\` has their words, history and closed entries.\n${entries.map(({ text }) => text).join("\n")}`;
  }
  const changed = entries.filter(({ id, text }) => heldVersions.get(id) !== versionOf(text));
  const closed = held.filter(({ id }) => !ids.has(id)).map(({ id }) => id);
  return [
    `${changed.length === 0 ? "No open entry is new or different" : "New or different"} since you last heard. Every other entry is still open as you have it. \`${RESPONSIBILITIES_LIST_TOOL}\` has the whole list.`,
    ...changed.map(({ text }) => text),
    ...(closed.length === 0 ? [] : [`No longer open: ${closed.join(", ")}`]),
  ].join("\n");
}

/** Links the thread a captain is about to start to one entry of its project's list. */
export const threadLinker = Effect.fn("TopicProjectResponsibilities.threadLinker")(function* (
  captainThreadId: ThreadId,
  id: string,
) {
  const store = yield* TopicProjectStore.TopicProjectStore;
  const slug = yield* findCoordinatedProject(store, captainThreadId).pipe(
    Effect.flatMap((project) =>
      Option.isNone(project)
        ? Effect.undefined
        : Effect.map(store.responsibilities(project.value.slug), ({ entries }) =>
            entries.some((entry) => entry.id === id) ? project.value.slug : undefined,
          ),
    ),
    Effect.mapError(
      (error) =>
        new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message }),
    ),
  );
  if (slug === undefined) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: `Nothing was started: this chat's project has no responsibility ${id}. \`${RESPONSIBILITIES_LIST_TOOL}\` has every id.`,
    });
  }
  return Effect.fn("TopicProjectResponsibilities.linkThread")(
    function* (
      child: Pick<OrchestratorMcpDelegateTaskResult, "childThreadId" | "remoteChild">,
      title: string | undefined,
    ) {
      const started =
        child.remoteChild === undefined
          ? child.childThreadId === null
            ? undefined
            : { threadId: child.childThreadId }
          : {
              threadId: child.remoteChild.threadId,
              environmentId: child.remoteChild.environmentId,
            };
      if (started === undefined) return;
      const at = yield* timestamp;
      yield* store.changeResponsibilities(slug, (state) => {
        const linked = applyCaptainChange(
          state,
          {
            update: [
              {
                id,
                sources: [],
                handlers: [{ type: "thread", ...started, title: title ?? "Thread" }],
              },
            ],
          },
          at,
        );
        return Effect.succeed([
          Result.isSuccess(linked) ? linked.success.state : state,
          undefined,
        ] as const);
      });
    },
    // The work is running, and failing here would have the captain start it twice.
    Effect.catch((cause) =>
      Effect.logWarning("Could not link a delegated task to its responsibility", { id, cause }),
    ),
  );
});
