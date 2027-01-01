import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { OrchestrationV2Subagent } from "@t3tools/contracts/orchestrationV2";
import { plainTitle } from "@t3tools/shared/notificationTitle";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import { tellUserForLinkedWorker } from "../mcp/toolkits/group/handlers.ts";
import { OrchestratorProjectionError } from "../orchestration-v2/Orchestrator.ts";
import { ProjectionStoreThreadNotFoundError } from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { forkParked } from "../serverActivation.ts";
import {
  LINKED_MENTION_TOOL_NAME,
  LINKED_MENTION_WAIT,
  type LinkedMention,
  LinkedMentionAnswer,
  type LinkedMentionOutcome,
  type LinkedMentionRequest,
} from "./linkedMention.ts";
import * as LinkedFiles from "./LinkedFiles.ts";
import * as PeerLinks from "./PeerLinks.ts";
import * as PeerMcpClient from "./PeerMcpClient.ts";

/** How often a new or forgotten link is noticed. */
const LOOK_FOR_LINKS_EVERY = "20 seconds";
/** A route that went dead without closing would otherwise hold a request for minutes. */
const ANSWER_TIMEOUT = Duration.sum(
  Duration.fromInputUnsafe(LINKED_MENTION_WAIT),
  Duration.seconds(30),
);
/** One that cannot be filed must not hold up those behind it for good. */
const MAX_TRIES = 5;

/** How a machine that does not answer is tried again; tests step it faster. */
export const CollectRetrySchedule = Context.Reference<Schedule.Schedule<unknown>>(
  "t3/peer/LinkedMentionCollector/RetrySchedule",
  {
    defaultValue: () =>
      Schedule.exponential(Duration.seconds(2)).pipe(
        Schedule.modifyDelay(({ duration }) =>
          Effect.succeed(Duration.min(duration, Duration.seconds(30))),
        ),
      ),
  },
);

const refused = (reason: string): LinkedMentionOutcome => ({ type: "refused", reason });

const isProjectionError = Schema.is(OrchestratorProjectionError);
const isNotFound = Schema.is(ProjectionStoreThreadNotFoundError);
const isMissingThread = (error: unknown) => isProjectionError(error) && isNotFound(error.cause);

/**
 * Whether a thread here started that task there. It is written down a moment after the task starts
 * there, so one that is missing is looked for again.
 */
const isTaskFromHere = Effect.fn("LinkedMentionCollector.isTaskFromHere")(function* (
  environmentId: EnvironmentId,
  { task, worksFor }: LinkedMention,
) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const look = Effect.gen(function* () {
    // Also for a chat that the user deleted since, whose worker still has something for them.
    const { subagents } = yield* threads
      .getThreadRecords(worksFor, ["subagents"])
      .pipe(
        Effect.catchIf(isMissingThread, () =>
          Effect.succeed({ subagents: [] as ReadonlyArray<OrchestrationV2Subagent> }),
        ),
      );
    return subagents.some(
      ({ remoteChild }) =>
        remoteChild?.environmentId === environmentId && remoteChild.threadId === task,
    );
  });
  return yield* look.pipe(
    Effect.repeat({
      while: (isFound) => !isFound,
      schedule: yield* CollectRetrySchedule,
      times: 3,
    }),
  );
});

/** Puts one into the user's Notifications here, once however often it is collected. */
const file = Effect.fn("LinkedMentionCollector.file")(function* (
  environmentId: EnvironmentId,
  mention: LinkedMention,
) {
  if (!(yield* isTaskFromHere(environmentId, mention))) {
    return refused("no chat on the user's machine started this task here.");
  }
  const { worksFor, sender, text, title, waits, isProblem, withdraws } = mention;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const digest = yield* Digest.Digest;
  // Only the names it gives here are its own, so they can never stand for what others sent.
  const keyOf = (id: string) =>
    digest
      .digest(
        Digest.sha256,
        new TextEncoder().encode(JSON.stringify([environmentId, sender.threadId, id])),
      )
      .pipe(Effect.map((hash) => Hex.encode(hash).slice(0, 32)));
  const filed = yield* tellUserForLinkedWorker(text, {
    key: yield* keyOf(mention.id),
    earlier: yield* Effect.forEach(mention.earlier, keyOf),
    title: plainTitle(title ?? "") || undefined,
    waits,
    isProblem,
    withdraws,
  }).pipe(
    // This environment acts here, for a task that it knows. The link gets no access from it.
    Effect.provideService(McpInvocationContext.McpInvocationContext, {
      environmentId: yield* environment.getEnvironmentId,
      requestNamespace: `linked-mention:${environmentId}`,
      thread: undefined,
      client: {
        sessionId: `linked-mention:${environmentId}`,
        label: sender.title,
        access: "full-access",
        linked: true,
        senderThread: { environmentId, threadId: sender.threadId, title: sender.title },
        worksFor,
      },
      issuedAt: DateTime.toEpochMillis(yield* DateTime.now),
      capabilities: new Set(["orchestration" as const]),
      agentGroups: true,
    }),
  );
  return {
    type: "delivered",
    ...(filed.isResolved ? { isResolved: true as const } : {}),
  } satisfies LinkedMentionOutcome;
});

/** Collects from one linked environment for as long as it is linked. */
const collectFrom = Effect.fn("LinkedMentionCollector.collectFrom")(function* (
  environmentId: EnvironmentId,
) {
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const links = yield* PeerLinks.PeerLinks;
  const peers = yield* PeerMcpClient.PeerMcpClient;
  const retry = yield* CollectRetrySchedule;
  const home = yield* environment.getEnvironmentId;
  let settled: (typeof LinkedMentionRequest.Type)["settled"];
  let failing: { readonly id: string; readonly tries: number } | undefined;

  const collect = Effect.gen(function* () {
    const { capabilities } = yield* links.resolve(environmentId);
    if (capabilities.linkedMentions !== true) {
      return yield* new OrchestratorMcpFailure({
        code: "orchestration_error",
        message: "The linked environment runs a version that keeps no notifications for this one.",
      });
    }
    const { mention } = yield* peers
      .call({
        environmentId,
        tool: LINKED_MENTION_TOOL_NAME,
        arguments: { home, ...(settled === undefined ? {} : { settled }) },
        limits: { runtimeMode: "full-access", interactionMode: "default" },
        success: LinkedMentionAnswer,
      })
      .pipe(Effect.timeout(ANSWER_TIMEOUT));
    settled = undefined;
    if (mention === undefined) return;
    const { id } = mention;
    const outcome = yield* file(environmentId, mention).pipe(
      Effect.catchIf(
        (error) => error._tag === "OrchestratorMcpFailure" && error.code !== "orchestration_error",
        ({ message }) => Effect.succeed(refused(message)),
      ),
      Effect.catchCause((cause) => {
        if (Cause.hasInterrupts(cause)) return Effect.failCause(cause);
        const tries = failing?.id === id ? failing.tries + 1 : 1;
        failing = { id, tries };
        // Collected again, it is filed where this try stopped.
        return tries < MAX_TRIES
          ? Effect.failCause(cause)
          : Effect.logWarning("A linked environment's notification could not be filed", {
              cause,
              environmentId,
            }).pipe(Effect.as(refused("the user's machine could not take it.")));
      }),
    );
    settled = { id, outcome };
  });
  return yield* collect.pipe(
    Effect.catchDefect((cause) =>
      Effect.logWarning("Collecting from a linked environment stopped short", {
        cause,
        environmentId,
      }).pipe(
        Effect.andThen(
          new OrchestratorMcpFailure({
            code: "orchestration_error",
            message: "The linked environment's notifications could not be collected.",
          }),
        ),
      ),
    ),
    Effect.retry(retry),
    Effect.forever,
  );
});

/**
 * Brings what threads in linked environments send to the user's Notifications here. Those
 * environments need no link to this one: it collects, over the link that started their work.
 */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const links = yield* PeerLinks.PeerLinks;
    if (links.disabled !== undefined) return;
    // Used if it is there, and without it the files that a message names would stay behind.
    const files = yield* LinkedFiles.LinkedFiles;
    const collectors = yield* FiberMap.make<EnvironmentId>();
    const look = Effect.gen(function* () {
      const linked = new Set((yield* links.names).map(({ environmentId }) => environmentId));
      for (const [environmentId] of collectors) {
        if (!linked.has(environmentId)) yield* FiberMap.remove(collectors, environmentId);
      }
      for (const environmentId of linked) {
        yield* FiberMap.run(
          collectors,
          environmentId,
          collectFrom(environmentId).pipe(Effect.provideService(LinkedFiles.LinkedFiles, files)),
          { onlyIfMissing: true },
        );
      }
    }).pipe(Effect.ignoreCause({ log: true }));
    yield* forkParked(
      look.pipe(Effect.andThen(Effect.sleep(LOOK_FOR_LINKS_EVERY)), Effect.forever),
    );
  }),
);
