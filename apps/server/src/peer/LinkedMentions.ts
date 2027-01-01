import { CommandId, type EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { WorkDoneId } from "@t3tools/contracts/workDone";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ServerConfig from "../config.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { LINKED_MENTION_WAIT, LinkedMention, type LinkedMentionOutcome } from "./linkedMention.ts";

/** One that nobody collected for this long has an agent that must go on without knowing. */
export const LinkedMentionAnswerWait = Context.Reference<Duration.Input>(
  "t3/peer/LinkedMentions/AnswerWait",
  { defaultValue: () => "30 seconds" },
);
/** A machine that never collects must not fill the disk of this one. */
const MAX_WAITING = 200;
const ENTRIES_KEPT = 1_000;

const Waiting = Schema.Struct({
  ...LinkedMention.fields,
  /** The link that started the task, which alone may collect it unless a link has full access. */
  linkSession: Schema.optionalKey(Schema.String),
  /** What its agent calls it. */
  entry: WorkDoneId,
  /** It was handed out, so it may have arrived. */
  isTaken: Schema.optionalKey(Schema.Literal(true)),
});
type Waiting = typeof Waiting.Type;
/** What an agent calls one of its notifications, like `w1`, and the mentions that make it up. */
const Entry = Schema.Struct({
  threadId: ThreadId,
  id: WorkDoneId,
  mentions: Schema.Array(Schema.String),
  waits: Schema.optionalKey(Schema.Literal(true)),
  /** Some of it was handed out, so it may be in the user's Notifications already. */
  isTaken: Schema.optionalKey(Schema.Literal(true)),
});
const State = Schema.Struct({
  waiting: Schema.Array(Waiting),
  entries: Schema.Array(Entry),
});
type State = typeof State.Type;
const StateJson = Schema.fromJsonString(State);
const decodeState = Schema.decodeUnknownEffect(StateJson);
const encodeState = Schema.encodeEffect(StateJson);
const NOTHING: State = { waiting: [], entries: [] };

export type NewLinkedMention = Omit<Waiting, "id" | "earlier" | "entry" | "isTaken"> & {
  /** The one this is the newer word on, as its agent calls it. */
  readonly entry?: WorkDoneId | undefined;
  /** Sent under this once, whoever sends it again. */
  readonly key?: string;
};

export type LinkedMentionSent =
  /** With `isTaken` it may have arrived, and only the answer is missing. */
  | { readonly type: "waiting"; readonly entry: WorkDoneId; readonly isTaken?: true }
  | {
      readonly type: "settled";
      readonly entry: WorkDoneId;
      readonly outcome: LinkedMentionOutcome;
    }
  /** Taken back before anyone collected it. */
  | { readonly type: "never-sent" }
  /** The thread has none of that id, or none that waits for the user. */
  | { readonly type: "unknown" }
  | { readonly type: "full" };

/**
 * What threads here have for the user's Notifications in the linked environment they work for.
 * Kept until that environment says what became of it, so neither a restart nor a lost connection
 * loses one.
 */
export class LinkedMentions extends Context.Service<
  LinkedMentions,
  {
    /** Hands one over, and waits a moment for what becomes of it. */
    readonly send: (mention: NewLinkedMention) => Effect.Effect<LinkedMentionSent>;
    /** The keys of what a thread sent, in order, also from before a restart. */
    readonly sentBy: (threadId: ThreadId) => Effect.Effect<ReadonlyArray<string>>;
    /**
     * The oldest one for that environment, once there is one. It is handed out until `settle` says
     * what became of it. `session` limits it to work that link started.
     */
    readonly next: (
      home: EnvironmentId,
      session: string | undefined,
    ) => Effect.Effect<LinkedMention | undefined>;
    /** Tells its agent what became of one, also if that one no longer waits to hear it. */
    readonly settle: (
      id: string,
      outcome: LinkedMentionOutcome,
      session: string | undefined,
    ) => Effect.Effect<void>;
  }
>()("t3/peer/LinkedMentions") {}

const mayCollect = ({ linkSession }: Waiting, session: string | undefined) =>
  session === undefined || linkSession === session;

const isPartOf = (
  { sender, entry }: Pick<Waiting, "sender" | "entry">,
  { threadId, id }: typeof Entry.Type,
) => threadId === sender.threadId && id === entry;

const nextEntryId = (own: ReadonlyArray<typeof Entry.Type>) =>
  WorkDoneId.make(`w${own.reduce((last, { id }) => Math.max(last, Number(id.slice(1))), 0) + 1}`);

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const answerWait = yield* LinkedMentionAnswerWait;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const filePath = path.join(stateDir, "linked-mentions.json");
  const read = Effect.gen(function* () {
    if (!(yield* fs.exists(filePath))) return NOTHING;
    const contents = yield* fs.readFileString(filePath);
    return yield* decodeState(contents).pipe(
      Effect.catch((cause) =>
        Effect.logError("Notifications for a linked environment could not be understood", {
          cause,
          filePath,
        }).pipe(Effect.andThen(fs.rename(filePath, `${filePath}.unreadable`)), Effect.as(NOTHING)),
      ),
    );
  });
  /** Undefined until it was read. A disk that fails must not look like an empty file. */
  const state = yield* SubscriptionRef.make<State | undefined>(undefined);
  const writes = yield* Semaphore.make(1);
  /** Takes effect once it is on disk. */
  const change = <A>(edit: (current: State) => readonly [State, A]) =>
    writes.withPermits(1)(
      Effect.gen(function* () {
        const known = yield* SubscriptionRef.get(state);
        const current = known ?? (yield* read);
        if (known === undefined) yield* SubscriptionRef.set(state, current);
        const [next, result] = edit(current);
        if (next !== current) {
          const contents = yield* encodeState(next);
          yield* writeFileStringAtomically({ filePath, contents }).pipe(
            Effect.provideService(FileSystem.FileSystem, fs),
            Effect.provideService(Path.Path, path),
          );
          yield* SubscriptionRef.set(state, next);
        }
        return result;
      }).pipe(Effect.orDie),
    );

  /** Agents that still wait to hear what became of theirs. */
  const waiters = new Map<string, Deferred.Deferred<LinkedMentionOutcome>>();

  const add = (id: string, { entry: named, key: _, ...mention }: NewLinkedMention) =>
    change<LinkedMentionSent>((current) => {
      const { threadId } = mention.sender;
      if (current.entries.some(({ mentions }) => mentions.includes(id))) {
        return [current, { type: "unknown" }];
      }
      const own = current.entries.filter((entry) => entry.threadId === threadId);
      const { waits, withdraws } = mention;
      const known =
        named !== undefined
          ? own.find((entry) => entry.id === named)
          : waits === true || withdraws === true
            ? // A thread waits for one thing at a time.
              own.findLast((entry) => entry.waits === true)
            : undefined;
      if (known === undefined && (named !== undefined || withdraws === true)) {
        return [current, { type: "unknown" }];
      }
      const others = current.entries.filter((entry) => entry !== known);
      if (withdraws === true && known !== undefined && known.isTaken !== true) {
        const waiting = current.waiting.filter((candidate) => !isPartOf(candidate, known));
        return [{ waiting, entries: others }, { type: "never-sent" }];
      }
      if (current.waiting.filter(({ home }) => home === mention.home).length >= MAX_WAITING) {
        return [current, { type: "full" }];
      }
      const earlier = known?.mentions ?? [];
      const entry = {
        threadId,
        id: known?.id ?? nextEntryId(own),
        mentions: [...earlier, id].slice(-20),
        ...(waits === true ? { waits } : {}),
        ...(known?.isTaken === true ? { isTaken: true as const } : {}),
      };
      const waiting = [...current.waiting, { ...mention, id, earlier, entry: entry.id }];
      // One that still waits keeps its name, or a new one would get the same.
      const entries = [...others, entry].filter(
        (candidate, index, all) =>
          index >= all.length - ENTRIES_KEPT ||
          waiting.some((pending) => isPartOf(pending, candidate)),
      );
      return [
        { waiting, entries },
        { type: "waiting", entry: entry.id },
      ];
    });

  const send: LinkedMentions["Service"]["send"] = Effect.fn("LinkedMentions.send")(
    function* (mention) {
      const id = mention.key ?? (yield* random.uuidV4());
      const settled = yield* Deferred.make<LinkedMentionOutcome>();
      if (!waiters.has(id)) waiters.set(id, settled);
      return yield* Effect.gen(function* () {
        const added = yield* add(id, mention);
        if (added.type !== "waiting") return added;
        const answered = yield* Deferred.await(settled).pipe(Effect.timeoutOption(answerWait));
        // From here on `settle` finds nobody waiting, unless it was just faster.
        const isMissed = waiters.delete(id);
        const outcome = Option.isSome(answered)
          ? answered.value
          : isMissed
            ? undefined
            : yield* Deferred.await(settled);
        if (outcome !== undefined) {
          return { type: "settled", entry: added.entry, outcome } as const;
        }
        const isTaken = yield* change((current) => [
          current,
          current.waiting.some((candidate) => candidate.id === id && candidate.isTaken === true),
        ]);
        return isTaken ? { ...added, isTaken } : added;
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => (waiters.get(id) === settled ? waiters.delete(id) : false)),
        ),
      );
    },
  );

  const sentBy: LinkedMentions["Service"]["sentBy"] = (threadId) =>
    change((current) => [
      current,
      current.entries.flatMap((entry) => (entry.threadId === threadId ? entry.mentions : [])),
    ]);

  const next: LinkedMentions["Service"]["next"] = Effect.fn("LinkedMentions.next")(
    function* (home, session) {
      const isFor = (candidate: Waiting) =>
        candidate.home === home && mayCollect(candidate, session);
      yield* change((current) => [current, undefined]);
      while (true) {
        const found = yield* SubscriptionRef.changes(state).pipe(
          Stream.filter((current) => current?.waiting.some(isFor) === true),
          Stream.runHead,
          Effect.timeoutOption(LINKED_MENTION_WAIT),
        );
        if (Option.isNone(found)) return undefined;
        const taken = yield* change((current) => {
          const first = current.waiting.find(isFor);
          if (first === undefined || first.isTaken === true) return [current, first];
          const isTaken = true as const;
          return [
            {
              waiting: current.waiting.map((candidate) =>
                candidate === first ? { ...first, isTaken } : candidate,
              ),
              entries: current.entries.map((entry) =>
                isPartOf(first, entry) ? { ...entry, isTaken } : entry,
              ),
            },
            first,
          ];
        });
        // Taken back in between.
        if (taken === undefined) continue;
        const { linkSession: _, entry: __, isTaken: ___, ...mention } = taken;
        return mention;
      }
    },
  );

  /** Its agent was told that it is on its way, so it has to hear that it is not. */
  const tellRefused = (threadId: ThreadId, { id, title }: Waiting, reason: string) =>
    threads
      .dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`server:linked-mention-refused:${id}`),
        messageId: MessageId.make(`message:linked-mention-refused:${id}`),
        threadId,
        text: `[T3 Code: your notification${title === undefined ? "" : ` ${JSON.stringify(title)}`} did not reach the user, and will not: ${reason} Put what they must know at the top of your report instead.]`,
        notification: {
          source: { kind: "system" },
          outcome: "updated",
          summary: "A notification did not reach the user",
        },
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "server",
      })
      .pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Could not tell an agent that its notification was refused", {
            cause,
            threadId,
          }),
        ),
      );

  const settle: LinkedMentions["Service"]["settle"] = Effect.fn("LinkedMentions.settle")(
    function* (id, outcome, session) {
      const settled = yield* change((current) => [
        current,
        current.waiting.find((candidate) => candidate.id === id && mayCollect(candidate, session)),
      ]);
      if (settled === undefined) return;
      const waiter = waiters.get(id);
      waiters.delete(id);
      if (waiter === undefined && outcome.type === "refused") {
        yield* tellRefused(settled.sender.threadId, settled, outcome.reason);
      }
      yield* change((current) => [
        { ...current, waiting: current.waiting.filter((candidate) => candidate.id !== id) },
        undefined,
      ]).pipe(
        Effect.ensuring(waiter === undefined ? Effect.void : Deferred.succeed(waiter, outcome)),
      );
    },
  );

  return LinkedMentions.of({ send, sentBy, next, settle });
});

export const layer = Layer.effect(LinkedMentions, make);
