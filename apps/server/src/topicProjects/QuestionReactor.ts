import type { ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import { sentMessageFromToolItem } from "@t3tools/shared/toolOutput";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import * as AgentGroupStore from "../agentGroups/AgentGroupStore.ts";
import {
  askedAgainAmong,
  neededFromUser,
  type OpenQuestion,
} from "../orchestration-v2/answerCheck.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { forkParked } from "../serverActivation.ts";
import * as ChatNotificationStore from "./ChatNotificationStore.ts";
import {
  askedAgain,
  type Asked,
  asOf,
  collectAsked,
  echoes,
  echoGroup,
  echoWork,
  maybeSame,
  pairOf,
  type StandingQuestion,
  standingQuestions,
} from "./questions.ts";
import {
  mapEntries,
  freshToWeigh,
  type StoredWorkDone,
  weighed,
  type WorkDoneState,
} from "./workDone.ts";
import * as TopicProjectStore from "./TopicProjectStore.ts";

/** A model that cannot say is asked again after a while, but not forever. */
const TRIES = 3;
const TRY_AGAIN = "1 minute";
/** How many messages are read at once, so that one more does not wait for the ones before it. */
const AT_ONCE = 4;
/** What the user did this long before the server started may not have reached the other places. */
const CATCH_UP = { minutes: 10 };

/** Keeps one question one notification, and tells what needs the user from what is only news. */
export const makeQuestionKeeper = Effect.gen(function* () {
  const projects = yield* TopicProjectStore.TopicProjectStore;
  const chats = yield* ChatNotificationStore.ChatNotificationStore;
  const groups = yield* AgentGroupStore.AgentGroupStore;
  const threads = yield* ProjectionStore.ProjectionStoreV2;
  /** Every question as `keep` left it, to see what the user does next. */
  let before: ReadonlyMap<string, Asked> | undefined;
  /** Pairs of questions in different places that are the same one. */
  const alike = new Set<string>();
  /** What the model said of a pair, or how often it could not say. */
  const verdicts = new Map<string, boolean | number>();
  /** How often no model could say whether news needs the user, by its message. */
  const failed = new Map<TurnItemId, number>();
  /** Something could not be told in the last run, and is still worth another try. */
  let isUnsure = false;

  const read = Effect.gen(function* () {
    const found = yield* Effect.forEach(yield* projects.records, ({ slug, coordinatorThreadId }) =>
      projects.workDone(slug).pipe(
        Effect.map((work) => [{ slug, threadId: coordinatorThreadId, work }]),
        // One that cannot be read must not hold up the others.
        Effect.orElseSucceed(() => []),
      ),
    );
    return { projects: found.flat(), chats: yield* chats.sent, groups: yield* groups.groups };
  });

  /** Lets what the user does with a question reach every other place that asks it. */
  const keep = Effect.gen(function* () {
    const now = yield* DateTime.now;
    const found = yield* read;
    const asked = collectAsked(found);
    const known =
      before ?? asOf(asked, DateTime.formatIso(DateTime.subtractDuration(now, CATCH_UP)));
    const heard = echoes(known, asked, alike);
    // What they are once all of it is done, so that whatever the user does meanwhile stands out.
    const kept = {
      projects: found.projects.map(({ slug, work }) => ({
        slug,
        work: echoWork(work, `project:${slug}`, heard),
      })),
      chats: echoWork(found.chats, "chat", heard),
      groups: found.groups.map((group) => echoGroup(group, heard)),
    };
    if (heard.size > 0) {
      for (const { slug, work } of found.projects) {
        const place = `project:${slug}`;
        if (echoWork(work, place, heard) !== work) {
          yield* projects.changeWorkDone(slug, (state) =>
            Effect.succeed([echoWork(state, place, heard), undefined] as const),
          );
        }
      }
      yield* chats.changeSent((state) => [echoWork(state, "chat", heard), undefined]);
      for (const group of found.groups) {
        if (echoGroup(group, heard) !== group) {
          yield* groups.change(group.id, (current) => echoGroup(current, heard));
        }
      }
    }
    before = new Map(collectAsked(kept).map((one) => [one.key, one]));
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not keep the questions in Notifications together", { cause }),
    ),
  );

  /** Which of the older questions the newest asks again. A small model looks at each pair once. */
  const sameAs = Effect.fnUntraced(function* <Question extends OpenQuestion>(
    threadId: ThreadId,
    newest: OpenQuestion,
    older: ReadonlyArray<Question>,
    pairWith: (question: Question) => string,
  ) {
    const failures = (question: Question) => {
      const verdict = verdicts.get(pairWith(question)) ?? 0;
      return typeof verdict === "number" ? verdict : TRIES;
    };
    const unknown = older.filter((question) => failures(question) < TRIES);
    if (unknown.length > 0) {
      yield* threads.getThread(threadId).pipe(
        Effect.flatMap(({ modelSelection }) => askedAgainAmong(newest, unknown, modelSelection)),
        Effect.map((same) => {
          for (const question of unknown) {
            verdicts.set(pairWith(question), same.includes(question));
          }
        }),
        // Rather twice than one that the user never sees.
        Effect.catchCause((cause) => {
          for (const question of unknown) {
            verdicts.set(pairWith(question), failures(question) + 1);
            if (failures(question) < TRIES) isUnsure = true;
          }
          return Effect.logInfo("Could not check whether a question was asked before", {
            threadId,
            cause,
          });
        }),
      );
    }
    return older.filter((question) => verdicts.get(pairWith(question)) === true);
  });

  /** For each repeated question: the messages that asked it before its newest one. */
  const repeatsIn = Effect.fnUntraced(function* (
    threadId: ThreadId,
    standing: ReadonlyArray<StandingQuestion>,
  ) {
    const gone = new Set<string>();
    const repeats: Array<ReadonlySet<string>> = [];
    for (const [index, newest] of [...standing.entries()].toReversed()) {
      if (gone.has(newest.messageId)) continue;
      const older = standing.slice(0, index).filter(({ messageId }) => !gone.has(messageId));
      const same = yield* sameAs(
        threadId,
        newest,
        older,
        ({ messageId }) => `${newest.messageId}|${messageId}`,
      );
      const messages = new Set(same.map(({ messageId }) => messageId));
      for (const messageId of messages) gone.add(messageId);
      if (messages.size > 0) repeats.push(messages);
    }
    return repeats;
  });

  /** All of a message, because what the user has to do can stand at its end. */
  const textOf = (entry: StoredWorkDone, itemId: TurnItemId) =>
    threads.getThreadRecords(entry.threadId, ["turnItems"], { turnItemId: itemId }).pipe(
      Effect.map(({ turnItems: [item] }) =>
        item?.type === "dynamic_tool"
          ? sentMessageFromToolItem(item)
          : item?.type === "assistant_message"
            ? item.text
            : undefined,
      ),
      // How it begins is not enough to say that nothing is left to do.
      Effect.filterOrFail((text) => text !== undefined),
      Effect.map((text) => [entry.title, text].filter(Boolean).join("\n\n")),
    );

  /**
   * Finds what new messages need from the user. One that no model can weigh stays as it is: what they
   * were done with is in its chat, and its agent was told that they do not see it here.
   * Returns whether it is worth another try.
   */
  const weigh = Effect.gen(function* () {
    const now = DateTime.formatIso(yield* DateTime.now);
    const { projects: found, chats: sent } = yield* read;
    const newIn = <E>(
      { entries }: WorkDoneState,
      change: (edit: (state: WorkDoneState) => WorkDoneState) => Effect.Effect<unknown, E>,
    ) =>
      entries.flatMap((entry) => {
        const news = freshToWeigh(entry, now);
        return news === undefined || (failed.get(news.itemId) ?? 0) >= TRIES
          ? []
          : [{ entry, itemId: news.itemId, at: news.at, change }];
      });
    const fresh = [
      ...found.flatMap(({ slug, work }) =>
        newIn(work, (edit) =>
          projects.changeWorkDone(slug, (state) =>
            Effect.succeed([edit(state), undefined] as const),
          ),
        ),
      ),
      ...newIn(sent, (edit) => chats.changeSent((state) => [edit(state), undefined])),
    ].toSorted((left, right) => right.at.localeCompare(left.at));
    const unfinished = yield* Effect.forEach(
      fresh,
      Effect.fnUntraced(
        function* ({ entry, itemId, change }) {
          const text = yield* textOf(entry, itemId);
          const { modelSelection } = yield* threads.getThread(entry.threadId);
          const kind = yield* neededFromUser(text, modelSelection);
          yield* change((state) =>
            mapEntries(state, (one) => (one.id === entry.id ? weighed(one, itemId, kind) : one)),
          );
          return false;
        },
        (effect, { entry: { threadId }, itemId }) =>
          effect.pipe(
            Effect.catchCause((cause) =>
              Effect.gen(function* () {
                const failures = (failed.get(itemId) ?? 0) + 1;
                failed.set(itemId, failures);
                yield* Effect.logInfo("Could not check what news needs from the user", {
                  threadId,
                  cause,
                });
                return failures < TRIES;
              }),
            ),
          ),
      ),
      { concurrency: AT_ONCE },
    );
    return unfinished.includes(true);
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not look for what needs the user", { cause }).pipe(Effect.as(false)),
    ),
  );

  /**
   * Finds which questions of a chat are the same, of which the newest is left, and which of
   * different places.
   * Returns whether it is worth another try, because no model could say.
   */
  const compare = Effect.gen(function* () {
    isUnsure = false;
    const now = DateTime.formatIso(yield* DateTime.now);
    const { projects: found, chats: sent } = yield* read;
    for (const { slug, threadId, work } of found) {
      if (threadId === null) continue;
      for (const older of yield* repeatsIn(threadId, standingQuestions(work, threadId, now))) {
        const at = DateTime.formatIso(yield* DateTime.now);
        yield* projects.changeWorkDone(slug, (state) =>
          Effect.succeed([askedAgain(state, older, at), undefined] as const),
        );
      }
    }
    for (const threadId of new Set(sent.entries.map((entry) => entry.threadId))) {
      for (const older of yield* repeatsIn(threadId, standingQuestions(sent, threadId, now))) {
        const at = DateTime.formatIso(yield* DateTime.now);
        yield* chats.changeSent((state) => [askedAgain(state, older, at), undefined]);
      }
    }
    // One the user settled a moment ago counts too: it can be the same as one that stands open.
    const since = DateTime.formatIso(DateTime.subtractDuration(yield* DateTime.now, CATCH_UP));
    const asked = asOf(collectAsked(yield* read), since);
    const late = new Map<string, Asked>();
    for (const { newer, older } of maybeSame([...asked.values()])) {
      const pair = pairOf(newer, older);
      if (alike.has(pair)) continue;
      const same = yield* sameAs(newer.threadId, askedIn(newer), [askedIn(older)], () => pair);
      if (same.length === 0) continue;
      alike.add(pair);
      for (const one of [newer, older]) late.set(one.key, one);
    }
    if (late.size > 0) {
      before = new Map([...(before ?? []), ...late]);
      yield* keep;
    }
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not look for questions that were asked twice", { cause }),
    ),
    Effect.map(() => isUnsure),
  );
  return { keep, weigh, compare };
});

const askedIn = ({ text, updatedAt: at }: Asked): OpenQuestion => ({ text, at });

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const projects = yield* TopicProjectStore.TopicProjectStore;
    const chats = yield* ChatNotificationStore.ChatNotificationStore;
    const groups = yield* AgentGroupStore.AgentGroupStore;
    /** Runs with every change, and again after a while when it says that it has to. */
    const onChange = (work: Effect.Effect<boolean>) =>
      forkParked(
        Effect.gen(function* () {
          // What changes while it runs is one more run, however much it is.
          const changed = yield* Queue.sliding<void>(1);
          yield* Stream.merge(
            Stream.map(projects.changes, () => undefined),
            Stream.merge(chats.changes, groups.changes),
          ).pipe(
            Stream.runForEach(() => Queue.offer(changed, undefined)),
            Effect.forkScoped,
          );
          for (;;) {
            const isUnfinished = yield* work;
            yield* isUnfinished
              ? Effect.timeoutOption(Queue.take(changed), TRY_AGAIN)
              : Queue.take(changed);
          }
        }),
      );
    const { keep, weigh, compare } = yield* makeQuestionKeeper;
    yield* onChange(Effect.as(keep, false));
    // Apart from it, because a model can take a while. An alert on the phone waits a few seconds
    // for what it finds first.
    yield* onChange(weigh);
    yield* onChange(compare);
  }),
);
