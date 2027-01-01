import { CommandId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import {
  type AgentMemoryKill,
  type AgentMemoryLimits,
  AgentScope,
} from "@t3tools/shared/AgentScope";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import { forkParked } from "../serverActivation.ts";
import { MEMORY_KILL_MESSAGE_PREFIX } from "./NotificationMailbox.ts";
import * as Orchestrator from "./Orchestrator.ts";

const gib = (bytes: number) => `${Number((bytes / 1024 ** 3).toPrecision(3))} GiB`;

/** Why an agent's own process was killed, for the turn that failed. */
export const agentOutOfMemoryMessage = (limits: AgentMemoryLimits | undefined) =>
  limits === undefined
    ? "Killed: out of memory."
    : `Killed: out of memory. On this machine one session can use ${gib(limits.session)}, and all agents together ${gib(limits.shared)}.`;

function memoryKillText({ limit, limits, threadId }: AgentMemoryKill): string {
  const reason =
    limit === "session"
      ? `this session reached its memory limit of ${gib(limits.session)}, which covers everything it runs at once`
      : `memory ran out: everything T3 Code's agents run on this machine can use ${gib(limits.shared)} together`;
  const whose =
    threadId === undefined ? "the command that just exited with code 137" : "a process you started";
  return `[T3 Code: Linux killed ${whose}, because ${reason}. You and your other processes are still running. Do not run the same thing again unchanged: find out why it needed that much memory, or make it smaller.]`;
}

const EXIT_SIGKILL = 137;
// A kill and the exit of the command it ended reach T3 Code within moments, in either order.
const MATCH_WINDOW_MS = 10_000;

/**
 * Tells an agent when Linux killed something it started for lack of memory: a tool result says at
 * most "Killed". A process that serves several threads names none of them, so there the notice goes
 * to each thread whose command exited with SIGKILL at that time.
 */
const make = Effect.gen(function* () {
  const agentScope = yield* AgentScope;
  const engine = yield* Orchestrator.OrchestratorV2;

  const tell = Effect.fn("AgentMemoryNotices.tell")(
    function* (threadId: ThreadId, kill: AgentMemoryKill) {
      const key = `${threadId}:${yield* Clock.currentTimeMillis}`;
      yield* engine.dispatch({
        type: "message.dispatch",
        threadId,
        commandId: CommandId.make(`server:memory-kill:${key}`),
        messageId: MessageId.make(`${MEMORY_KILL_MESSAGE_PREFIX}${key}`),
        text: memoryKillText(kill),
        notification: {
          source: { kind: "system" },
          outcome: "failed",
          summary: "A process ran out of memory",
        },
        attachments: [],
        // Steers a running turn when its provider can take that without interrupting a tool.
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "server",
      });
    },
    (effect, threadId) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not tell an agent about a memory kill", { threadId, cause }),
        ),
      ),
  );

  const sharedKills = new Map<string, { readonly kill: AgentMemoryKill; readonly at: number }>();
  /** Commands that exited with SIGKILL, by item, so a repeated update tells nobody twice. */
  const killedCommands = new Map<
    string,
    { readonly threadId: ThreadId; readonly driver: string; readonly at: number; told: boolean }
  >();
  const matchShared = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    for (const [itemId, command] of killedCommands) {
      if (now - command.at > MATCH_WINDOW_MS) {
        killedCommands.delete(itemId);
        continue;
      }
      const match = [...sharedKills.values()].find(
        ({ kill, at }) => kill.agent.startsWith(command.driver) && now - at <= MATCH_WINDOW_MS,
      );
      if (command.told || match === undefined) continue;
      command.told = true;
      yield* tell(command.threadId, match.kill);
    }
  });

  const onKill = Effect.fnUntraced(function* (kill: AgentMemoryKill) {
    yield* Effect.logWarning("Linux killed a process an agent started: out of memory", {
      threadId: kill.threadId,
      agent: kill.agent,
      limit: kill.limit,
    });
    if (kill.threadId !== undefined) return yield* tell(ThreadId.make(kill.threadId), kill);
    sharedKills.set(kill.agent, { kill, at: yield* Clock.currentTimeMillis });
    yield* matchShared;
  });

  const onEvent = Effect.fnUntraced(function* (event: OrchestrationV2DomainEvent) {
    if (event.type !== "turn-item.updated") return;
    const item = event.payload;
    if (item.type !== "command_execution" || item.exitCode !== EXIT_SIGKILL) return;
    if (item.nativeItemRef === null || killedCommands.has(item.id)) return;
    killedCommands.set(item.id, {
      threadId: item.threadId,
      driver: item.nativeItemRef.driver,
      at: yield* Clock.currentTimeMillis,
      told: false,
    });
    yield* matchShared;
  });

  yield* forkParked(Stream.runForEach(agentScope.memoryKills, onKill));
  yield* forkParked(
    Stream.runForEach(engine.streamReactorEvents("withTurnItems"), onEvent).pipe(
      Effect.catchCause((cause) => Effect.logWarning("memory notice events failed", { cause })),
    ),
  );
});

export const layer = Layer.effectDiscard(make);
