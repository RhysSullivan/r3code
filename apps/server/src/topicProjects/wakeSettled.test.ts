import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import type * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import { settledMessage, wakeSettled } from "./wakeSettled.ts";
import {
  addMessage,
  announce,
  changeActivity,
  markWoken,
  NO_WORK_DONE,
  settledWaits,
  type WorkDoneMessage,
  type WorkDoneState,
} from "./workDone.ts";
import * as PeerMessagesTestkit from "../peer/PeerMessages.testkit.ts";

const now = Effect.map(DateTime.now, DateTime.formatIso);
const said = (type: WorkDoneMessage["type"], name: string, at: string) =>
  ({ itemId: `${type}-${name}`, runId: null, type, at }) as WorkDoneMessage;

/** Chats whose agents wait, and who of them was woken. The state outlives a restart of the rest. */
const setUp = Effect.gen(function* () {
  const state = yield* Ref.make<WorkDoneState>(NO_WORK_DONE);
  const events = yield* PubSub.unbounded<void>();
  const woken = yield* Ref.make<ReadonlyArray<string>>([]);
  const commands = new Set<string>();
  let broken: string | undefined;
  const engine = {
    getThreadShell: (threadId) =>
      Effect.succeed({
        id: threadId,
        deletedAt: null,
        archivedAt: null,
      } as unknown as OrchestrationV2ThreadShell),
    dispatch: (command) =>
      Effect.gen(function* () {
        const threadId = "threadId" in command ? String(command.threadId) : "";
        if (threadId === broken) return yield* Effect.die("no provider");
        // As the real one: a command it has seen does nothing more.
        if (commands.has(command.commandId)) return { sequence: 0 };
        commands.add(command.commandId);
        yield* Ref.update(woken, (all) => [...all, threadId]);
        return { sequence: 0 };
      }) as never,
  } satisfies Pick<Orchestrator.OrchestratorV2["Service"], "dispatch" | "getThreadShell">;
  const change = (edit: (current: WorkDoneState, at: string) => WorkDoneState) =>
    now.pipe(
      Effect.flatMap((at) => Ref.update(state, (current) => edit(current, at))),
      Effect.andThen(PubSub.publish(events, undefined)),
      // Word of it has to get around before the test moves the clock.
      Effect.andThen(Effect.repeat(Effect.yieldNow, { times: 20 })),
    );
  const start = wakeSettled(engine, {
    name: "chat",
    settled: Effect.map(Ref.get(state), settledWaits),
    woken: (wait) => Ref.update(state, (current) => markWoken(current, wait)),
    changes: Stream.fromPubSub(events),
  }).pipe(
    Effect.provide(PeerMessagesTestkit.layerWithoutLinks),
    Effect.scoped,
    Effect.forkScoped,
    Effect.tap(Effect.yieldNow),
  );
  return {
    woken: Ref.get(woken),
    state: Ref.get(state),
    start,
    breakChat: (name: string | undefined) => {
      broken = name;
    },
    ask: (name: string) =>
      change((current, at) => {
        const asked = announce(
          current,
          {
            threadId: ThreadId.make(name),
            text: `${name} needs you`,
            isInProgress: false,
            waits: true,
          },
          at,
        )!;
        return addMessage(asked.state, asked.id, said("news", name, at));
      }),
    act: (type: "settle" | "unsettle" | "restore", ...ids: ReadonlyArray<string>) =>
      change((current, at) =>
        changeActivity(current, { type, workDone: ids as never, responsibilities: [] }, at),
      ),
    snooze: (id: string, until: string) =>
      change((current, at) =>
        changeActivity(
          current,
          { type: "snooze", until, workDone: [id] as never, responsibilities: [] },
          at,
        ),
      ),
    reply: (id: string) => change((current, at) => addMessage(current, id, said("reply", id, at))),
  };
});

it.effect("wakes an agent once, after the time the user can take it back", () =>
  Effect.gen(function* () {
    const chats = yield* setUp;
    yield* chats.start;
    yield* chats.ask("tax");
    yield* TestClock.adjust("1 day");
    expect(yield* chats.woken).toEqual([]);
    yield* chats.act("settle", "w1");
    yield* TestClock.adjust("9 seconds");
    expect(yield* chats.woken).toEqual([]);
    yield* TestClock.adjust("1 second");
    expect(yield* chats.woken).toEqual(["tax"]);
    // Taking it out of the settled ones later, and settling it again, is no second answer.
    yield* chats.act("unsettle", "w1");
    yield* chats.act("settle", "w1");
    yield* TestClock.adjust("1 hour");
    expect(yield* chats.woken).toEqual(["tax"]);
  }),
);

it.effect("keeps it waiting when the user takes it back, snoozes it or answers", () =>
  Effect.gen(function* () {
    const chats = yield* setUp;
    yield* chats.start;
    for (const name of ["undone", "snoozed", "answered"]) yield* chats.ask(name);
    yield* chats.act("settle", "w1", "w2", "w3");
    yield* TestClock.adjust("4 seconds");
    yield* chats.act("restore", "w1");
    yield* chats.snooze("w2", "2030-01-01T00:00:00.000Z");
    // The reply wakes the agent itself.
    yield* chats.reply("w3");
    yield* TestClock.adjust("1 hour");
    expect(yield* chats.woken).toEqual([]);
    yield* chats.act("settle", "w1");
    yield* TestClock.adjust("10 seconds");
    expect(yield* chats.woken).toEqual(["undone"]);
  }),
);

it.effect("wakes each of several on its own, also after one that cannot be woken", () =>
  Effect.gen(function* () {
    const chats = yield* setUp;
    yield* chats.start;
    for (const name of ["one", "broken", "three"]) yield* chats.ask(name);
    chats.breakChat("broken");
    yield* chats.act("settle", "w1", "w2", "w3");
    yield* TestClock.adjust("10 seconds");
    expect(yield* chats.woken).toHaveLength(1);
    yield* TestClock.adjust("5 seconds");
    expect((yield* chats.woken).toSorted()).toEqual(["one", "three"]);
    chats.breakChat(undefined);
    yield* TestClock.adjust("1 minute");
    expect((yield* chats.woken).toSorted()).toEqual(["broken", "one", "three"]);
  }),
);

it.effect("loses none to a restart, and wakes none twice", () =>
  Effect.gen(function* () {
    const chats = yield* setUp;
    yield* chats.ask("before");
    yield* chats.act("settle", "w1");
    // Nothing ran while the user settled it.
    yield* TestClock.adjust("1 hour");
    yield* chats.start;
    yield* TestClock.adjust("5 seconds");
    expect(yield* chats.woken).toEqual(["before"]);
    // Another start, as if the first had stopped before it noted that the agent was woken.
    yield* chats.start;
    yield* TestClock.adjust("1 hour");
    expect(yield* chats.woken).toEqual(["before"]);
  }),
);

it("tells the agent that settling approves nothing", () => {
  const { text, commandId, messageId } = settledMessage("chat", {
    id: "w1",
    threadId: ThreadId.make("tax"),
    named: 'your notification "Can I pay the invoice?"',
    settledAt: "2026-12-29T20:00:00.000Z",
  });
  expect(text).toContain("It approves nothing");
  expect(text).toContain("check first that it is really done");
  expect(commandId).toBe("server:notification-settled:chat:tax:w1:2026-12-29T20:00:00.000Z");
  // Codex has to copy it without a mistake.
  expect(messageId.length).toBeLessThan(50);
});
