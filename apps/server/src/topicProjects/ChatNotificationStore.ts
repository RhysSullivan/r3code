import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import { CardStates, type CardState } from "./chatNotifications.ts";
import { NO_WORK_DONE, WorkDoneState } from "./workDone.ts";

const State = Schema.Struct({
  /** What agents of ordinary chats sent the user, kept like what a project's captain does. */
  sent: WorkDoneState,
  /** What the user did with the rows of T3 Code's own cards, which are read from their chats. */
  cards: CardStates,
});
type State = typeof State.Type;
const StateJson = Schema.fromJsonString(State);
const decodeState = Schema.decodeUnknownEffect(StateJson);
const encodeState = Schema.encodeEffect(StateJson);
const NOTHING: State = { sent: NO_WORK_DONE, cards: [] };

/** The user's notifications from chats that are no project's main chat. */
export class ChatNotificationStore extends Context.Service<
  ChatNotificationStore,
  {
    readonly sent: Effect.Effect<WorkDoneState>;
    readonly changeSent: <A>(
      change: (state: WorkDoneState) => readonly [WorkDoneState, A],
    ) => Effect.Effect<A>;
    readonly cards: Effect.Effect<ReadonlyArray<CardState>>;
    readonly changeCards: (
      change: (cards: ReadonlyArray<CardState>) => ReadonlyArray<CardState>,
    ) => Effect.Effect<void>;
    /** One value after each change, from now on. */
    readonly changes: Stream.Stream<void>;
  }
>()("t3/topicProjects/ChatNotificationStore") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const filePath = path.join(stateDir, "chat-notifications.json");
  const loaded = yield* Effect.result(
    Effect.gen(function* () {
      if (!(yield* fs.exists(filePath))) return NOTHING;
      return yield* fs.readFileString(filePath).pipe(Effect.flatMap(decodeState));
    }),
  );
  if (Result.isFailure(loaded)) {
    // The messages themselves are in their chats. What is lost is only that they are listed.
    yield* Effect.logError("The notifications of chats could not be read and start over", {
      cause: loaded.failure,
      filePath,
    });
    yield* fs.rename(filePath, `${filePath}.unreadable`).pipe(Effect.ignore);
  }
  const state = yield* Ref.make(Result.isSuccess(loaded) ? loaded.success : NOTHING);
  const writes = yield* Semaphore.make(1);
  const events = yield* PubSub.sliding<void>(1);
  const change = <A>(edit: (current: State) => readonly [State, A]) =>
    writes.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* Ref.get(state);
        const [next, result] = edit(current);
        if (next !== current) {
          const contents = yield* encodeState(next);
          yield* writeFileStringAtomically({ filePath, contents }).pipe(
            Effect.provideService(FileSystem.FileSystem, fs),
            Effect.provideService(Path.Path, path),
          );
          yield* Ref.set(state, next);
          yield* PubSub.publish(events, undefined);
        }
        return result;
      }).pipe(Effect.orDie),
    );
  return ChatNotificationStore.of({
    sent: Effect.map(Ref.get(state), ({ sent }) => sent),
    changeSent: Effect.fn("ChatNotificationStore.changeSent")((edit) =>
      change((current) => {
        const [sent, result] = edit(current.sent);
        return [sent === current.sent ? current : { ...current, sent }, result];
      }),
    ),
    cards: Effect.map(Ref.get(state), ({ cards }) => cards),
    changeCards: Effect.fn("ChatNotificationStore.changeCards")((edit) =>
      change((current) => {
        const cards = edit(current.cards);
        return [cards === current.cards ? current : { ...current, cards }, undefined];
      }),
    ),
    changes: Stream.fromPubSub(events),
  });
});

export const layer = Layer.effect(ChatNotificationStore, make);
