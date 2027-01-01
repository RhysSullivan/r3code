import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  OrchestratorMcpFailure,
  OrchestratorMcpThreadInterruptInput,
  OrchestratorMcpThreadInterruptResult,
  OrchestratorMcpThreadReadInput,
  OrchestratorMcpThreadReadResult,
  OrchestratorMcpThreadWaitInput,
  OrchestratorMcpThreadWaitResult,
  type OrchestratorMcpEnvironmentLinksResult,
} from "@t3tools/contracts/orchestratorMcp";
import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import type { PeerLinkError } from "@t3tools/contracts/peerLink";
import { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Tool from "effect/ai/Tool";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { runtimeModeRank } from "../mcp/delegatedTaskModes.ts";
import { assertNotLinked } from "../mcp/linkOrigin.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import {
  linkedWaitTimeoutMs,
  readCaller,
  unavailable,
  validateThreadWaitTimeoutMs,
} from "../mcp/threadAccess.ts";
import { AttachmentToolkit } from "../mcp/toolkits/attachment/tools.ts";
import { listedChatFor } from "../orchestration-v2/startedFor.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as PeerAttachments from "./PeerAttachments.ts";
import * as PeerLinks from "./PeerLinks.ts";
import * as PeerMcpClient from "./PeerMcpClient.ts";
import { plainLine } from "../agentGroups/agentGroups.ts";
import { threadHome } from "./threadHome.ts";

type Scope = McpInvocationContext.McpInvocationScope;

/** How much later than it promised a wait's answer may arrive before it counts as lost. */
const WAIT_ANSWER_GRACE_MS = 30_000;

/**
 * Runs T3 MCP tools in a linked environment for an agent here. The tool's own
 * declaration checks the agent here first; the linked environment then holds
 * the call to the link's access, narrowed to the agent's modes, which every
 * forwarded call carries.
 */
export class PeerForwarding extends Context.Service<
  PeerForwarding,
  {
    /**
     * Runs `tool` in the linked environment `environmentId` with `params`. A
     * `t3_thread_wait` goes in pieces short enough to survive any route.
     */
    readonly call: <T extends Tool.Any>(
      scope: Scope,
      tool: T,
      environmentId: EnvironmentId,
      params: Tool.Parameters<T>,
    ) => Effect.Effect<Tool.Success<T>, OrchestratorMcpFailure>;
    /** `t3_thread_read` there. */
    readonly readThread: (
      scope: Scope,
      environmentId: EnvironmentId,
      input: OrchestratorMcpThreadReadInput,
    ) => Effect.Effect<OrchestratorMcpThreadReadResult, OrchestratorMcpFailure>;
    /** `t3_thread_interrupt` there. */
    readonly interruptThread: (
      scope: Scope,
      environmentId: EnvironmentId,
      input: OrchestratorMcpThreadInterruptInput,
    ) => Effect.Effect<OrchestratorMcpThreadInterruptResult, OrchestratorMcpFailure>;
    /** Waits for a thread there. Only a follower passes a question cursor. */
    readonly waitForThread: (
      scope: Scope,
      environmentId: EnvironmentId,
      input: OrchestratorMcpThreadWaitInput,
      questionCursor?: string,
    ) => Effect.Effect<OrchestratorMcpThreadWaitResult, OrchestratorMcpFailure>;
    /**
     * The environment whose thread the caller works for, itself or through the threads above it,
     * or nothing when it works for no other environment.
     */
    readonly home: (
      scope: Scope,
    ) => Effect.Effect<EnvironmentId | undefined, OrchestratorMcpFailure>;
    /** The environments this one links to, as an agent sees them. */
    readonly links: (
      scope: Scope,
    ) => Effect.Effect<OrchestratorMcpEnvironmentLinksResult, OrchestratorMcpFailure>;
  }
>()("t3/peer/PeerForwarding") {}

/** What an agent hears when it names another machine while a managed policy turns links off. */
export const linkedEnvironmentsOff = new OrchestratorMcpFailure({
  code: "capability_denied",
  message:
    "Linked environments is turned off on this machine by its organization's policy, so no tool can act on another machine. Leave out environmentId to work here.",
});

/**
 * The next step for an agent whose machine is not in the list: without it, an
 * empty list reads as a dead end and agents go looking elsewhere, and an agent
 * looking for the machine it is on takes that one for unlinked.
 */
export const notListedHint = (hereLabel: string) =>
  `This machine, ${JSON.stringify(hereLabel)}, is left out: you are already running on it. Any other machine not listed is not linked yet: call t3_environment_link with a hint from the user's words.`;

const isRuntimeMode = Schema.is(RuntimeMode);

/** Tools whose message starts or reaches an agent there, which cannot open a file of this machine. */
const CARRIES_FILES: ReadonlySet<string> = new Set([
  "t3_thread_launch",
  "t3_thread_send",
  "t3_thread_send_attachments",
]);

/** Tools that start threads there, now or on a schedule, for the chat of the caller here. */
const STARTS_THREADS: ReadonlySet<string> = new Set([
  "schedule_task",
  "t3_thread_launch",
  "t3_thread_transfer",
]);

const linkStorageFailure = (error: PeerLinkError) =>
  new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message });

/** The linked environment a call names, or nothing when it names this one. */
export const remoteTarget = (scope: Scope, environmentId: EnvironmentId | undefined) =>
  environmentId === scope.environmentId ? undefined : environmentId;

// Older peers reject beforePosition during parameter validation.
const BEFORE_POSITION_REFUSAL =
  /^Invalid parameters for tool 't3_thread_read': (?:Unknown arguments? (?:"[^"]+", )*"beforePosition"(?:, "[^"]+")*\. Accepted arguments: |Expected no excess property\s+at \["beforePosition"\])/;
export const refusesBeforePosition = (failure: {
  readonly code: string;
  readonly message: string;
}) => failure.code === "invalid_request" && BEFORE_POSITION_REFUSAL.test(failure.message);

/** A newest-page read, retried as the peer always served it when the peer refuses the cursor. */
const readNewestOrRetry = Effect.fn("PeerForwarding.readNewestOrRetry")(function* <A>(
  read: (args: unknown) => Effect.Effect<A, OrchestratorMcpFailure>,
  newest: unknown,
  params: unknown,
) {
  return yield* read(newest).pipe(Effect.catchIf(refusesBeforePosition, () => read(params)));
});

const make = Effect.gen(function* () {
  const peers = yield* PeerMcpClient.PeerMcpClient;
  const links = yield* PeerLinks.PeerLinks;
  const crypto = yield* Digest.Digest;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const carryAttachments = yield* PeerAttachments.make;

  /**
   * The caller's own limits and thread, which travel with every forwarded call: the peer sees only the
   * link's credential, so a caller that may not control threads here is refused here. Work a
   * link started never uses this environment's links, since the peer would see this
   * environment's session instead of that link, and its fence could not hold.
   */
  const forwardingCaller = (scope: Scope) =>
    readCaller().pipe(
      Effect.tap((caller) => assertNotLinked(caller, "use this environment's links")),
      Effect.catchIf(
        ({ code }) => code === "thread_not_found" && scope.thread?.outlivesDeletion === true,
        () =>
          threads.getThreadRecords(scope.thread!.threadId, []).pipe(
            Effect.map(({ thread }) => ({
              caller: thread,
              limits: { runtimeMode: thread.runtimeMode, interactionMode: thread.interactionMode },
            })),
            Effect.mapError(unavailable),
          ),
      ),
      Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
      Effect.provideService(ThreadManagement.ThreadManagementService, threads),
    );

  /**
   * Every caller here reaches the peer as the one link session, so a retry
   * key is scoped to its caller before it leaves: two agents here reusing a
   * key never collide there, and one agent retrying gets its first result.
   */
  const scopedRequestId = (namespace: string, clientRequestId: string) =>
    crypto.digest(Digest.sha256, new TextEncoder().encode(`${namespace}\n${clientRequestId}`)).pipe(
      Effect.map((digest) => `fwd:${Hex.encode(digest)}`),
      Effect.orDie,
    );

  /**
   * The linked environment refuses a mode above the link's access too, but as
   * "broader than parent mode", which misleads when the parent here is broader.
   * A read-only link refuses the launch there with its own capability error,
   * and an expired one is left to say it expired.
   */
  const assertWithinLinkAccess = Effect.fn("PeerForwarding.assertWithinLinkAccess")(function* (
    environmentId: EnvironmentId,
    requested: unknown,
  ) {
    if (!isRuntimeMode(requested)) return;
    const link = yield* links.get(environmentId).pipe(Effect.mapError(linkStorageFailure));
    if (Option.isNone(link)) return;
    if (DateTime.isLessThanOrEqualTo(link.value.expiresAt, yield* DateTime.now)) return;
    const { label, access } = link.value;
    if (access === "read-only" || runtimeModeRank(requested) <= runtimeModeRank(access)) return;
    return yield* new OrchestratorMcpFailure({
      code: "runtime_mode_escalation_denied",
      message: `Linked environment "${label}" was linked with ${access} access, so work there cannot run in ${requested}. Omit runtimeMode to run it at a mode up to ${access}, or link it again with broader access.`,
    });
  });

  const homeOf = (scope: Scope) =>
    scope.thread === undefined
      ? Effect.undefined
      : threadHome(threads, scope.thread.threadId).pipe(Effect.mapError(unavailable));

  const home: PeerForwarding["Service"]["home"] = Effect.fn("PeerForwarding.home")(
    function* (scope) {
      const found = yield* homeOf(scope);
      if (found === undefined || found.environmentId === scope.environmentId) return undefined;
      const link = yield* links.get(found.environmentId).pipe(Effect.mapError(linkStorageFailure));
      if (Option.isNone(link)) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `This thread works for the thread "${plainLine(found.title)}" on another machine and uses the group chats, message search and project there. This machine is not linked to that one, so nothing was done. Tell the agent that started you what you need from them.`,
        });
      }
      return found.environmentId;
    },
  );

  /** Tool and contract schemas are plain data: they encode and decode without services. */
  const forward = Effect.fn("PeerForwarding.forward")(function* <A>(
    scope: Scope,
    toolName: string,
    parameters: Schema.Top,
    success: Schema.Top,
    environmentId: EnvironmentId,
    params: unknown,
    questionCursor?: string,
  ) {
    const { caller, limits } = yield* forwardingCaller(scope);
    const encoded = (yield* Schema.encodeUnknownEffect(parameters as Schema.Encoder<unknown>)(
      params,
    ).pipe(
      Effect.mapError(
        () =>
          // oxlint-disable-next-line t3code/require-error-cause -- MCP wire failure with no cause field
          new OrchestratorMcpFailure({
            code: "invalid_request",
            message: `These arguments do not fit \`${toolName}\` over a link. The call did not run there.`,
          }),
      ),
    )) as Record<string, unknown>;
    const { environmentId: _target, ...args } = encoded;
    yield* assertWithinLinkAccess(environmentId, args.runtimeMode);
    if (typeof args.clientRequestId === "string") {
      args.clientRequestId = yield* scopedRequestId(scope.requestNamespace, args.clientRequestId);
    }
    // So a message sent there names the thread that sent it, even to a client that cannot reach here.
    const sender =
      caller === undefined
        ? undefined
        : {
            environmentId: scope.environmentId,
            threadId: caller.id,
            title: caller.title,
          };
    const from = yield* homeOf(scope);
    // Named here, where the workers above the caller are known.
    const listedChat =
      caller === undefined || !STARTS_THREADS.has(toolName)
        ? undefined
        : yield* listedChatFor((threadId) => threads.getThreadShell(threadId), {
            threadId: caller.id,
          }).pipe(Effect.mapError(unavailable));
    // A thread named without its machine is one of this machine.
    for (const key of ["listUnder", "under"]) {
      const reference = args[key];
      if (typeof reference === "object" && reference !== null) {
        args[key] = { environmentId: scope.environmentId, ...reference };
      }
    }
    const call = {
      environmentId,
      questionCursor,
      limits,
      ...(sender === undefined ? {} : { sender }),
      ...(from?.environmentId === environmentId ? { worksFor: from.threadId } : {}),
      ...(listedChat === undefined
        ? {}
        : {
            listedChat: {
              environmentId: listedChat.environmentId ?? scope.environmentId,
              threadId: listedChat.threadId,
              title: listedChat.title ?? "",
            },
          }),
    };
    if (!CARRIES_FILES.has(toolName)) {
      return yield* peers.call({
        ...call,
        tool: toolName,
        arguments: args,
        success: success as Schema.Decoder<A>,
      });
    }
    const { message, attachments } = yield* carryAttachments(call, {
      message: typeof args.message === "string" ? args.message : undefined,
      attachments: (args.attachments ?? []) as ReadonlyArray<ChatAttachment>,
      key: typeof args.clientRequestId === "string" ? args.clientRequestId : undefined,
      callerId: caller?.id,
    });
    if (toolName === "t3_thread_send" && attachments.length > 0) {
      // Only its own tool there takes attachments, and it always picks the mode itself.
      if (
        (args.mode !== undefined && args.mode !== "auto") ||
        args.freshContext === true ||
        args.outputSchema !== undefined
      ) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message:
            "Not sent: the message names an attachment of this machine, and those go to a linked one only with mode `auto`, without `freshContext` and `outputSchema`. Leave them out, or leave the file out.",
        });
      }
      const tool = AttachmentToolkit.tools.t3_thread_send_attachments;
      const sent = yield* peers.call({
        ...call,
        tool: tool.name,
        arguments: {
          threadId: args.threadId,
          message,
          attachments,
          ...(args.clientRequestId === undefined ? {} : { clientRequestId: args.clientRequestId }),
        },
        success: tool.successSchema,
      });
      return {
        ...sent,
        // An older peer does not say.
        delivery: sent.delivery ?? (sent.status === "queued" ? "queued" : "started"),
      } as A;
    }
    return yield* peers.call({
      ...call,
      tool: toolName,
      arguments: {
        ...args,
        ...(message === undefined ? {} : { message }),
        ...(attachments.length === 0 ? {} : { attachments }),
      },
      success: success as Schema.Decoder<A>,
    });
  });

  const readThread: PeerForwarding["Service"]["readThread"] = (scope, environmentId, input) =>
    forward<OrchestratorMcpThreadReadResult>(
      scope,
      "t3_thread_read",
      OrchestratorMcpThreadReadInput,
      OrchestratorMcpThreadReadResult,
      environmentId,
      input,
    );

  const interruptThread: PeerForwarding["Service"]["interruptThread"] = (
    scope,
    environmentId,
    input,
  ) =>
    forward<OrchestratorMcpThreadInterruptResult>(
      scope,
      "t3_thread_interrupt",
      OrchestratorMcpThreadInterruptInput,
      OrchestratorMcpThreadInterruptResult,
      environmentId,
      input,
    );

  const waitForThread: PeerForwarding["Service"]["waitForThread"] = (
    scope,
    environmentId,
    input,
    questionCursor,
  ) => {
    const timeoutMs = linkedWaitTimeoutMs(input.timeoutMs, questionCursor);
    return forward<OrchestratorMcpThreadWaitResult>(
      scope,
      "t3_thread_wait",
      OrchestratorMcpThreadWaitInput,
      OrchestratorMcpThreadWaitResult,
      environmentId,
      { ...input, timeoutMs },
      questionCursor,
    ).pipe(
      // A route that went dead without closing would otherwise hold the wait for minutes.
      Effect.timeoutOrElse({
        duration: timeoutMs + WAIT_ANSWER_GRACE_MS,
        orElse: () => Effect.fail(PeerMcpClient.PeerTransportFailure.from({ kind: "replyLost" })),
      }),
    );
  };

  // While a policy turns links off, agents start nothing over them. Tasks already running there
  // keep following through readThread, waitForThread and interruptThread, so they still finish.
  const requireEnabled =
    links.disabled === undefined ? Effect.void : Effect.fail(linkedEnvironmentsOff);

  // Older peers page some cursorless reads forward; ask for the newest page, as a read here gets.
  const newestPage = (toolName: string, params: unknown) => {
    if (toolName !== "t3_thread_read") return undefined;
    const input = params as OrchestratorMcpThreadReadInput;
    return input.afterPosition === undefined && input.beforePosition === undefined
      ? { ...input, beforePosition: Number.MAX_SAFE_INTEGER }
      : undefined;
  };

  const call: PeerForwarding["Service"]["call"] = (scope, tool, environmentId, params) => {
    const forwardTool = (
      args: unknown,
    ): Effect.Effect<Tool.Success<typeof tool>, OrchestratorMcpFailure> =>
      forward(scope, tool.name, tool.parametersSchema, tool.successSchema, environmentId, args);
    const newest = newestPage(tool.name, params);
    const forwarded: Effect.Effect<
      Tool.Success<typeof tool>,
      OrchestratorMcpFailure
    > = tool.name === "t3_thread_wait"
      ? (validateThreadWaitTimeoutMs((params as OrchestratorMcpThreadWaitInput).timeoutMs).pipe(
          Effect.flatMap((timeoutMs) => {
            const wait = (timeoutMs: number) =>
              waitForThread(scope, environmentId, {
                ...(params as OrchestratorMcpThreadWaitInput),
                timeoutMs,
              });
            if (scope.thread === undefined) return wait(timeoutMs);
            // The peer cannot see a steer sent here, so end its wait by asking where things stand.
            const steered = threads.awaitUserSteer(scope.thread.threadId);
            return wait(timeoutMs).pipe(
              Effect.asSome,
              Effect.raceFirst(Effect.as(steered, Option.none<OrchestratorMcpThreadWaitResult>())),
              Effect.flatMap(Option.match({ onNone: () => wait(1), onSome: Effect.succeed })),
            );
          }),
        ) as Effect.Effect<Tool.Success<typeof tool>, OrchestratorMcpFailure>)
      : newest === undefined
        ? forwardTool(params)
        : readNewestOrRetry(forwardTool, newest, params);
    return Effect.andThen(requireEnabled, forwarded);
  };

  const listLinks: PeerForwarding["Service"]["links"] = Effect.fn("PeerForwarding.listLinks")(
    function* (scope) {
      yield* forwardingCaller(scope);
      yield* requireEnabled;
      const listed = yield* links.list.pipe(Effect.mapError(linkStorageFailure));
      return {
        environmentId: scope.environmentId,
        links: listed.map((link) => ({
          environmentId: link.environmentId,
          label: link.label,
          status: link.status,
          access: link.access,
          expiresAt: DateTime.formatIso(link.expiresAt),
          lastError: link.lastError,
        })),
        notListed: notListedHint((yield* environment.getDescriptor).label),
      };
    },
  );

  return PeerForwarding.of({
    call,
    readThread,
    interruptThread,
    waitForThread,
    home,
    links: listLinks,
  });
});

export const layer = Layer.effect(PeerForwarding, make);
