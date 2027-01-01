import type { MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { MESSAGE_USER_MAX_LENGTH } from "@t3tools/shared/toolOutput";
import { questionsIn } from "@t3tools/shared/messageSubject";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as TopicProjectResponsibilities from "../../../topicProjects/TopicProjectResponsibilities.ts";
import * as TopicProjectStore from "../../../topicProjects/TopicProjectStore.ts";
import {
  aboutTheSame,
  announce,
  mayRepeat,
  openProblems,
  type StoredWorkDone,
  type WorkDoneProof,
  sameAgain,
  staysSettled,
} from "../../../topicProjects/workDone.ts";
import { keepMedia } from "../../../topicProjects/workDoneMedia.ts";
import { pageContains } from "../../../topicProjects/workDoneProof.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as LinkedMentions from "../../../peer/LinkedMentions.ts";
import { threadHome } from "../../../peer/threadHome.ts";
import { callerLinkOrigin, fencingLinkOrigin } from "../../linkOrigin.ts";
import { dispatchFailure, loadCaller, newCommandId, unavailable } from "../../threadAccess.ts";
import { takeThreadPage } from "../html/handlers.ts";
import { requireLinkable } from "../responsibility/linkable.ts";
import {
  fileChatMention,
  fileLinkedMention,
  requireTitle,
  resolvedNote,
  SAME_AGAIN,
  sendMentionHome,
} from "./chatMention.ts";
import { plainTitle } from "@t3tools/shared/notificationTitle";
import { claimsLive } from "./liveClaim.ts";
import { MessageToolkit, PROOF_EXAMPLE, type MentionInput } from "./tools.ts";

const UNREAD_TEXT_LIMIT = 4_000;

/** What the user wrote that no turn has read yet: a steer in flight or a queued message. */
export const unreadFromUser = Effect.fn("MessageToolkit.unreadFromUser")(function* (
  threadId: ThreadId,
) {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const { turnItems } = yield* threads.getThreadRecords(threadId, ["turnItems"], {
    turnItemTypes: ["user_message"],
    turnItemStatuses: ["pending"],
  });
  return turnItems.flatMap((item) =>
    item.type === "user_message" && item.createdBy === "user" ? [item] : [],
  );
});

/** Untraced: a check at the start of each tool call, which has the span. */
const requireCaptain = Effect.fnUntraced(function* () {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const { thread } = yield* McpInvocationContext.requireThreadScope(scope, "This tool");
  if (scope.capabilities.has("captain")) return thread;
  return yield* new OrchestratorMcpFailure({
    code: "capability_denied",
    message: "This thread is not a captain. Reply normally; the user sees your regular messages.",
  });
});

const notSent = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message: `Not sent: ${message}` });
const storageFailure = (error: { readonly message: string }) =>
  new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message });

/** What backs up a message that says the user has something now. */
const checkProof = Effect.fn("MessageToolkit.checkProof")(function* (
  message: string,
  { proof, inProgress, problem }: MentionInput,
  now: string,
) {
  if (proof?.url !== undefined && proof.contains !== undefined) {
    const { url, contains } = proof;
    const found = yield* pageContains(url, contains);
    if (found === true) return { url, contains, checkedAt: now } satisfies WorkDoneProof;
    return yield* notSent(
      found === false
        ? `${url} does not say "${contains}" now, so the change is not there yet. Have a thread watch it and send this when it is, or say only what is true now and leave \`proof\` out.`
        : `${url} could not be read. Give the final public address, or say what a thread saw in the running product: ${PROOF_EXAMPLE}.`,
    );
  }
  const seen = proof?.seen?.trim() ?? "";
  const today = DateTime.toParts(DateTime.setZone(yield* DateTime.now, DateTime.zoneMakeLocal()));
  if (seen !== "") return { seen } satisfies WorkDoneProof;
  if (inProgress !== true && problem !== true && claimsLive(message, today)) {
    return yield* notSent(
      `it says something is live, and \`mention\` has no \`proof\` of that. Say what a thread saw in the running product: ${PROOF_EXAMPLE}. Or give a public address and what it says now: \`"proof": {"url": "https://example.com/version", "contains": "1.4.2"}\`. If nobody has looked, say only what you know.`,
    );
  }
  return undefined;
});

/** Files a message for the user's Activity. Returns it as it is to be sent. */
const fileMention = Effect.fn("MessageToolkit.fileMention")(function* (
  threadId: ThreadId,
  message: string,
  input: MentionInput,
) {
  const store = yield* TopicProjectStore.TopicProjectStore;
  const project = yield* TopicProjectResponsibilities.findCoordinatedProject(store, threadId).pipe(
    Effect.mapError(storageFailure),
  );
  if (Option.isNone(project)) {
    return yield* notSent(
      "this chat is not a project's main chat, so nothing from it goes into Notifications. Send it without `mention`.",
    );
  }
  const { slug, directory, name } = project.value;
  yield* requireTitle(input, name);
  const { entries } = yield* store.responsibilities(slug).pipe(Effect.mapError(storageFailure));
  const unknown = (input.responsibilities ?? []).filter(
    (id) => !entries.some((entry) => entry.id === id),
  );
  if (unknown.length > 0) {
    return yield* notSent(
      `the project's list has no ${unknown.join(", ")}. Leave it out, or use ids from the list: \`"mention": {"title": "…", "responsibilities": ["r2"]}\`.`,
    );
  }
  const alsoIn = yield* requireLinkable(slug, input.alsoIn);
  const now = DateTime.formatIso(yield* DateTime.now);
  const about = {
    id: input.id,
    threadId,
    isProblem: input.problem === true,
    responsibilities: input.responsibilities,
  };
  const before = yield* store.workDone(slug).pipe(Effect.mapError(storageFailure));
  const repeated = mayRepeat(before, about, now);
  if (repeated.length > 0) {
    return yield* notSent(
      `the user already knows of ${describeProblems(repeated)}. If this is about the same one, send it with that \`id\`, and only if it is fixed or clearly worse. If it is another one, say which entry of your list it is about: \`"mention": {"title": "…", "problem": true, "responsibilities": ["r2"]}\`.`,
    );
  }
  const title = plainTitle(input.title) || undefined;
  const waits = input.wait === true && input.withdraw !== true;
  const isWithdrawn = input.withdraw === true;
  const proof = yield* checkProof(message, input, now);
  const { limits } = yield* loadCaller();
  // The server reads the files for the agent, so only one that reads files without asking may name them.
  const text =
    limits.runtimeMode === "full-access"
      ? yield* keepMedia(message, directory).pipe(
          Effect.mapError((error) =>
            error._tag === "WorkDoneMediaError" ? notSent(error.message) : storageFailure(error),
          ),
        )
      : message;
  if (text.length > MESSAGE_USER_MAX_LENGTH) {
    return yield* notSent(
      `with its pictures kept, the message is over ${MESSAGE_USER_MAX_LENGTH} characters. Shorten it.`,
    );
  }
  const news = {
    ...about,
    text,
    title,
    isInProgress: input.inProgress === true,
    waits,
    isWithdrawn,
    alsoIn,
    proof,
  };
  const { isAgain, sent } = yield* store
    .changeWorkDone(slug, (state) => {
      // Looked at last, because the user can be done with it while the proof is being checked.
      const isAgain = sameAgain(state, news) !== undefined;
      const result = isAgain ? undefined : announce(state, news, now);
      return Effect.succeed([
        result?.state ?? state,
        {
          isAgain,
          sent: result && { id: result.id, isResolved: staysSettled(result.state, result.id) },
        },
      ] as const);
    })
    .pipe(Effect.mapError(storageFailure));
  if (isAgain) return yield* notSent(SAME_AGAIN);
  if (sent === undefined) {
    return yield* notSent(
      `their Notifications have no ${input.id} of yours. For something new leave \`id\` out.`,
    );
  }
  const still = about.isProblem
    ? undefined
    : aboutTheSame(openProblems(before, threadId, now), input.responsibilities, sent.id);
  return { text, ...sent, still };
});

const describeProblems = (problems: ReadonlyArray<StoredWorkDone>) =>
  problems
    .map(({ id, title, opening }) => `${id} (${JSON.stringify(title ?? opening)})`)
    .join(" and ");

/** A question that only stands in the chat is easy to miss, and nothing else shows it. */
const unlistedNote = (message: string) =>
  questionsIn(message).length === 0
    ? ""
    : 'It asks them something and is not in their Notifications: if you need the answer, send the question with `"mention": {"title": "the question"}`. ';

const makeHandlers = Effect.sync(() => {
  // Handed to the agent once: the message itself also reaches it, and a second refusal would loop.
  const returned = new Map<ThreadId, ReadonlySet<MessageId>>();
  return {
    send_to_user: McpToolAccess.actsAsParticipant((input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        if (input.mention !== undefined && scope.thread !== undefined) {
          const threads = yield* ThreadManagementService.ThreadManagementService;
          const home = yield* threadHome(threads, scope.thread.threadId).pipe(
            Effect.mapError(unavailable),
          );
          if (home !== undefined && home.environmentId !== scope.environmentId) {
            return {
              sentMessage: input.message,
              message: yield* sendMentionHome(input.message, input.mention, home),
            };
          }
        }
        const filed =
          input.mention === undefined
            ? undefined
            : McpInvocationContext.linkedWorker(scope) === undefined
              ? yield* fileChatMention(input.message, input.mention)
              : yield* fileLinkedMention(input.message, input.mention);
        return {
          sentMessage: input.message,
          ...(filed?.id === undefined ? {} : { workDoneId: filed.id }),
          message: ["Shown to the user. Don't repeat it.", filed?.note].filter(Boolean).join(" "),
        };
      }),
    ),
    t3_linked_mention_next: McpToolAccess.writes(
      ({ home, settled }) =>
        Effect.gen(function* () {
          const caller = yield* loadCaller();
          if (callerLinkOrigin(caller) === undefined) {
            return yield* new OrchestratorMcpFailure({
              code: "capability_denied",
              message: "Only a linked environment collects notifications here.",
            });
          }
          const session = fencingLinkOrigin(caller)?.sessionId;
          const mentions = yield* LinkedMentions.LinkedMentions;
          if (settled !== undefined) {
            yield* mentions.settle(settled.id, settled.outcome, session);
          }
          const mention = yield* mentions.next(home, session);
          return mention === undefined ? {} : { mention };
        }),
      { linkedCallers: "allowed" },
    ),
    message_user: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const thread = yield* requireCaptain();
        const sentMessage =
          input.addition === undefined
            ? input.message
            : `${input.message.trimEnd()}\n\n${input.addition}`;
        // Clients drop a longer one, and nobody would know.
        if (sentMessage.length > MESSAGE_USER_MAX_LENGTH) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: `Not sent: with the question added, the message is over ${MESSAGE_USER_MAX_LENGTH} characters. ${input.notice ?? ""} Call \`message_user\` again with a shorter \`message\` that ends with the question.`,
          });
        }
        // A failed read must not keep the captain from speaking.
        const unread = yield* unreadFromUser(thread.threadId).pipe(Effect.orElseSucceed(() => []));
        const seen = returned.get(thread.threadId);
        const fresh = unread.filter((item) => !seen?.has(item.messageId));
        if (unread.length === 0) returned.delete(thread.threadId);
        else returned.set(thread.threadId, new Set(unread.map((item) => item.messageId)));
        if (fresh.length > 0) {
          const said = fresh.map((item) => item.text).join("\n\n");
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: `Not sent. The user wrote while you were working:\n\n${said.slice(0, UNREAD_TEXT_LIMIT)}\n\nAccount for this message, then call \`message_user\` again.`,
          });
        }
        const htmlRender =
          input.visual === undefined
            ? undefined
            : yield* takeThreadPage(thread.threadId, input.visual);
        const filed =
          input.mention === undefined
            ? undefined
            : yield* fileMention(thread.threadId, sentMessage, input.mention);
        return {
          sentMessage: filed?.text ?? sentMessage,
          ...(htmlRender === undefined ? {} : { htmlRender }),
          ...(filed === undefined ? {} : { workDoneId: filed.id }),
          message: `Sent to the user. ${filed === undefined ? unlistedNote(sentMessage) : `${filed.isResolved ? resolvedNote(filed.id) : `It is ${filed.id} in their Notifications: send anything newer about it with that \`id\`.`} ${filed.still === undefined ? "" : `${describeProblems([filed.still])} still stands there as a problem. Once it is fixed, say so with that \`id\`. `}`}${input.notice === undefined ? "" : `${input.notice} `}If work remains, continue it and message again only if you have something new to report; otherwise clear your status if its work has ended, and end your turn without another message.`,
        };
      }),
    ),
    user_status_update: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const thread = yield* requireCaptain();
        const threads = yield* ThreadManagementService.ThreadManagementService;
        const status = input.status.replace(/\s+/g, " ").trim();
        yield* threads
          .setCaptainStatus({
            threadId: thread.threadId,
            commandId: yield* newCommandId(),
            status: status === "" ? null : status,
          })
          .pipe(Effect.mapError(dispatchFailure));
        return {
          message:
            status === ""
              ? "Cleared. The sidebar card shows no status."
              : "Status updated on the sidebar card.",
        };
      }),
    ),
  } satisfies McpToolAccess.Handlers<typeof MessageToolkit.tools>;
});

export const layer = McpToolAccess.toLayer(MessageToolkit, makeHandlers);
