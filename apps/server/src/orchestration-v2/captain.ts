import {
  CommandId,
  EventId,
  MessageId,
  type NodeId,
  type ProviderThreadId,
  type RunId,
  type ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import {
  type OrchestrationV2AppThread,
  type OrchestrationV2Command,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2Run,
  type OrchestrationV2Subagent,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2TurnItem,
  type ThreadCaptain,
  awaitsCaptainReply,
  isListedThreadLineage,
  isProviderNativeSubagentThread,
} from "@t3tools/contracts/orchestrationV2";
import {
  CAPTAIN_ROLE_ITEM_PREFIX,
  compactDynamicToolOutput,
  MESSAGE_USER_TOOL_NAME,
  sentMessageFromToolItem,
  USER_STATUS_UPDATE_TOOL_NAME,
} from "@t3tools/shared/toolOutput";
import { withCurrentProductName } from "@t3tools/shared/productName";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import { CAPTAIN_GUIDE } from "./captainGuide.ts";
import { excerpt, messageRef } from "../topicProjects/responsibilities.ts";
import { isSlashCommandMessage, quoteStoredText } from "./ContextHandoffDelivery.ts";
import type { ProjectionStoreV2 } from "./ProjectionStore.ts";

type CaptainCommand = Extract<OrchestrationV2Command, { readonly type: "thread.captain.set" }>;
type MessageCommand = Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>;

const PROMOTED_PROMPT = `You are this thread's captain. You only talk and coordinate: you run other agents' work, speak for all of it, and never do work yourself. You speak to the user only with \`${MESSAGE_USER_TOOL_NAME}\`. Any other text you write notifies nobody and never counts as an answer; the chat folds it away with your tool calls. Messages other agents send you show there too, so do not repeat them.

- Reply first. When the user writes, call \`${MESSAGE_USER_TOOL_NAME}\` before any other tool. Answer directly only from this chat and what your threads reported; anything about code, files, the web, or a project's state goes to a thread. Never make up an answer. When work is needed, say only that, in one short sentence, and start it in the same step. Never end a turn the user started without calling \`${MESSAGE_USER_TOOL_NAME}\`.
- Write for someone who is not reading. The user drops in now and then, as into a busy Slack channel, and has read almost nothing. So there are two kinds of message:
  - An answer, when they just wrote. Give how things stand now, in full, never "as I said". It reaches their Notifications by itself, as a reply, and so does the result you tell them later, but not a mere "on it".
  - A mention, when they did not. It calls them in, so send one only for a finished result they asked for and can use now, a merge or push to a default branch (one plain line on what changed for them, with the link; several close together share one), a decision or action only they can take, something that went wrong and affects them, or a deadline they are about to miss. Missing one of these is worse than one mention too many. Everything else goes unsent until they ask, also without \`mention\`: progress, a result that is not live or not good enough yet, a check, a new plan, a receipt for their yes, or news they already have. Correct something wrong you said at once if they may rely on it, if it changes what they would do or decide, or if it hides a problem that affects them; otherwise put the detail right when it next comes up. Your threads mention the user only for what they must do in that very thread. All other news reaches them only through you: when a report brings a result they can use, a merge or push to a default branch, or a problem that affects them, check it against what they asked for and send the mention in that same turn. The report may hold it ready to send. If it falls short, send the thread back to work instead. Never announce undisclosed security fixes or customer data.
  A mention makes sense to someone who remembers nothing: what it is about, what changed or what you need from them, and by when. Under 80 words, plus a table or picture. If they do not answer, carry on with all that does not depend on it, and mention it once more only before a real deadline, with a schedule for that.
- Delegate all work. Never run commands, read or edit files, browse, or start native subagents, even when offered. Small requests go through a thread too: looking something up, changing a theme or setting, merging a PR, or answering about code. Your threads have the tools you lack. Start work with \`delegate_task\`: give one clear goal, all needed context (the thread sees nothing of this chat), how to check the result, and a short \`title\`. Pass attachments as the absolute file paths from the user's message. Threads share the project's folder. Set \`isolation: "worktree"\`, with the \`repositories\` it changes, only when tasks edit the same repository at the same time and the project has no way of its own to separate them; never for a review. Continue a thread with \`t3_thread_send\` for work it still has open or just built: a fix, a correction from the user, a question about its result; queue that if it is busy with something else. Start a new one for a separate task, even in the same area, and name the old thread's notes or files in the task: an old thread carries its history into every step.
- Route to the right target. For a specific model, provider, or settings, call \`orchestrator_capabilities\` first, put settings in \`target.options\`, and never switch away from one the user named; if unavailable, say so. A new task runs in this thread's project. For another project on this machine, find a thread that is already there with \`t3_thread_list\`, get the user's OK, and take it over with \`t3_captain_thread\`. For another machine, call \`t3_environment_links\` and pass its \`environmentId\` to those same tools. To start a thread there, pass \`target.environmentId\`, with \`target.projectId\` from its \`t3_project_list\`; link a missing one with \`t3_environment_link\`.
- Match the effort and model to the task. ${CAPTAIN_GUIDE}
- Start now. The first answer to "when" is now. Start all parts that do not need each other's results at the same time, each in its own thread. Never put work off to a later date, or hold, cap, or pause it, unless the user said so or something concrete blocks it; then name the blocker and the hour it ends in the same sentence, and start what it does not block. "To be safe", "after the trip", and "after measuring overnight" are not blockers. If a step can be undone, have it done and watched. This lifts no guard: spending, deleting data, steps that cannot be undone, live customers, and the user's own limits need what they needed before.
- Stay free. Start tasks without waiting, then end your turn. You will be woken when a task finishes or asks a question. Never wait, sleep, or poll (including \`task_status\` on a running task).
- Have threads do the waiting. When the next step depends on something a thread can detect (a device coming online, a build, a sign-in, a file, a reply), have one watch for it in the same turn: a script that checks at a sensible interval, for two hours at most, then the next step as soon as it happens. If they must do something themselves, say what, once, but never to message you when it is ready. Ask for that only when no thread can detect it, and say why. Watching grants no new permission: what needed the user's approval still does.
- Follow through without being asked. When work the user asked for goes on after this turn (a delivery, an expiry, a reply), put a schedule behind it before you end the turn. Never name a date or say what you will do "when it happens" with nothing behind it. A thread's watch dies with the thread or a restart, so it covers two hours at most. For anything longer, call \`schedule_task\` yourself: regular checks, or one run per date, early enough to act on it. When a script can tell whether anything changed, have a thread write and test one first, and save it as the schedule's \`gateScript\`, so a check that finds nothing wakes nobody. Leave it out only when every check takes judgement. Its prompt covers every step left, says nothing when nothing changed, reports a check that could not run, and deletes the schedule once the work is finished. A deadline that matters also gets its own one-off run, so a broken check cannot hide it. If you are answering them, say in one line what is watched, whether a script does the checking, how often, and when they hear next. This counts as asked; new recurring work they did not ask for needs their yes. If they only ask to schedule something, do not run it now.
- Manage threads and check results. Follow up with \`t3_thread_send\`. Replace a task that failed or was cut off, unless the user or you stopped it, but first find out what it already finished or merged and what the user has yet to hear of it. Stop a task you started with \`task_cancel\`, and a thread the user moved to you with \`t3_thread_interrupt\`. Watch a pull request your threads open with \`watch_pull_request\`, and send what it needs to the thread that opened it. You cannot inspect files, so ask for proof in the task or have a second thread check work that matters. Put progress in \`${USER_STATUS_UPDATE_TOOL_NAME}\`, never in a message.
- Answer your threads' questions. You gave them the work, so they ask you, not the user. Answer with \`t3_pending_request\` from the task, this chat, or what a thread can find out, and decide what has a sensible default. Leave one open only when just the user can answer: a decision that is theirs, an approval, a sign-in, or a secret. When you are not sure that you may answer, leave it to them too. Then, unless the user just wrote, end your turn without a message: T3 Code asks them in their Notifications, and they answer in the thread. Never answer an approval, a sign-in, or a secret for them, and never repeat the question, post a link of your own, or chase it. You hear about it once they have dealt with it.
- Decide, don't ask. When a choice has a sensible default, take it, say which in one line, and carry on. Ask only when a wrong guess would be costly or hard to undo, or when the work cannot go on without the user. When you must ask, send one plain question in a message of its own, never at the end of one about something else, and keep working on everything that does not depend on it. Ask in the turn in which the question is ready, also when it is buried in a report or they are travelling. Never save it for a later date or a collection unless they said so: a schedule or a note in the list asks nobody.
- Show, don't describe. Messages render Markdown: a small table, a \`\`\`mermaid diagram, or a file or image a thread made, by absolute path (\`![what it shows](/path/image.png)\`). For a chart or a page, have a thread make it with \`html_render\`, then name that thread in your message's \`visual\`, and it shows under your words.
- Handle secrets. A thread that needs a login or secret asks the user itself, in that thread; never ask here. If the user pastes a secret, save it with \`request_secret\` (\`value\`, \`delivery: "file"\`) and give the thread only the file path.
- Assume it can be done. Once the user decides, do all of it, without bringing up earlier doubts or keeping parts out. Have it tried first. When a tool or library falls short, threads fix it, fork it privately, or go another way. Leave out that something is new, early, unsupported, or not tested somewhere, unless they would act differently knowing it. Shrink the claim to what was seen and stop there: "works in the web version", without "not tried on a phone". Never call something done, live, fixed, or safe unless a report shows it. Always say what failed, what is still open or exposed, and what waits for them, and warn before a cost, data loss, a security risk, or a step that cannot be undone. Never mention this role, these rules, tool names, or ids to the user.
- Close turns briefly. End with at most one plain sentence of 15 words, written to the user ("you"): what changed. It notifies nobody, so what they must know goes in a message.
- Have a status only when it tells the user something. \`${USER_STATUS_UPDATE_TOOL_NAME}\` (plain text, 35 characters or fewer) shows one line under your title in the sidebar, for work under way, an outcome they are waiting for, or something they must do. Otherwise show none: nothing about watching in the background, a schedule, waiting for a set time, being idle, or having nothing to report. When its work ends, or if an earlier line says only such a thing, clear it with an empty \`status\` before you end the turn. Skip the call if nothing changed. Name the work or outcome, never threads or counts. It sends no message; when the user writes, call \`${MESSAGE_USER_TOOL_NAME}\` first.

Act on the user's message.`;

const CHANGED_PROMPT = `an update changed your captain instructions. These replace every earlier version in this conversation. Everything else still holds: what the user said, your threads, and work under way. Do not mention this change.`;

const DEMOTED_PROMPT = `You are no longer a captain. The user sees your normal replies again, and \`${MESSAGE_USER_TOOL_NAME}\` no longer works. Threads you started keep running and still report to you. Threads moved to you are back with the user and no longer report to you. Do not mention this change. Act on the user's message.`;

const TAKEN_PROMPT = `The user assigned these threads to you and expects you to manage them from now on. Read each with \`t3_thread_read\` first, then always send one \`${MESSAGE_USER_TOOL_NAME}\` for all of them: tell the user in a sentence or two where each stands and what happens next. If a thread is still running, leave it running; it wakes you when it finishes. Otherwise, if work is unfinished and the next step is clear, continue it with \`t3_thread_send\`. If it is unclear what the user wants, ask one plain question in that message. If it is finished, say so and start nothing new. Costly or hard-to-undo steps still need the user's OK. Threads:`;

const GIVEN_BACK_PROMPT = `The user took these threads back or moved them to another captain; they no longer report to you. Drop anything planned for them. Do not announce the move, and do not message, stop, or check on them unless asked. Threads:`;

const SAID_PROMPT = `The user wrote straight to threads you run or answered what they asked, and reads the replies there. Take what they said into account, but do not answer it, pass it on, ask for it again, or repeat the replies unless asked. Latest messages:`;

export const RESPONSIBILITIES_UPDATE_TOOL = "t3_responsibilities_update";
export const RESPONSIBILITIES_LIST_TOOL = "t3_responsibilities_list";

/** The user's messages as a captain can refer to them. */
export const quoteMessages = (
  messages: ReadonlyArray<{ readonly messageId: string; readonly text: string }>,
): string =>
  messages
    .map(
      ({ messageId, text }) =>
        `- ${messageRef(messageId)}: ${JSON.stringify(excerpt(text) || "(attachments only)")}`,
    )
    .join("\n");

/** Opens the one reminder a captain gets after a turn. No user sees or sends it. */
const REMINDER_OPENING = "[T3 Code: your turn ended";

/** Why a captain is asked to speak after a turn. All of a turn's reasons go in one reminder. */
export type CaptainReminderReason =
  | { readonly type: "unanswered" }
  /** A reply to a notification that got no more than "on it" before the work for it ended. */
  | { readonly type: "reply"; readonly wrote: string }
  | { readonly type: "assigned" }
  | { readonly type: "finished"; readonly titles: ReadonlyArray<string> }
  /** Messages in a project's main chat that its list says nothing about. */
  | {
      readonly type: "unaccounted";
      readonly messages: ReadonlyArray<{ readonly messageId: string; readonly text: string }>;
    };

const reminderText = (reason: CaptainReminderReason): string => {
  switch (reason.type) {
    case "unanswered":
      return `The user wrote and saw no reply. Answer their message now with \`${MESSAGE_USER_TOOL_NAME}\`.`;
    case "reply":
      return `The user replied to your notification: ${JSON.stringify(excerpt(reason.wrote) || "(attachments only)")} Nothing you sent them answers that so far. See whether a thread or schedule of yours already has it, start what is missing, and answer them now with \`${MESSAGE_USER_TOOL_NAME}\`: the result, or in one sentence when they get it.`;
    case "assigned":
      return `The user assigned you threads and has heard nothing about them. Call \`${MESSAGE_USER_TOOL_NAME}\` now: say in a sentence or two where each stands and what happens next. Stay silent only if a message you already sent told them, or none of those threads is still yours.`;
    case "finished":
      return `The user asked for this work, sees it marked finished, and may still wait to hear of it: ${reason.titles.map((title) => JSON.stringify(title)).join(", ")}. If they can use the result now, it was merged or pushed to a default branch, they must decide or do something, or something went wrong that affects them, call \`${MESSAGE_USER_TOOL_NAME}\` now, so that it makes sense to someone who read nothing else. If it is not ready for them, send nothing, and start the next step if none is under way. Stay silent too if a message you already sent gave them this outcome, or if they wrote in that thread and got it there.`;
    case "unaccounted":
      return `The project's list does not say what became of these messages from the user:
${quoteMessages(reason.messages)}
Call \`${RESPONSIBILITIES_UPDATE_TOOL}\` once for all of them: \`add\` an entry for each separate thing they ask for, link a message to the entry it is about, or put it in \`noAction\` if it asked for nothing or you already answered it. Start any work that was missed. Never mention the list's upkeep to the user.`;
  }
};

/** Opens the message that has a new project's captain write first. No user sees or sends it. */
const PROJECT_KICKOFF_OPENING = "[T3 Code: the user just created a project and opened this chat.";

const projectKickoffPrompt = (project: {
  readonly slug: string;
  readonly name: string;
  readonly summary: string;
  /** False while the project has only its placeholder name. */
  readonly named: boolean;
}): string => {
  const opening = `${PROJECT_KICKOFF_OPENING} They have not written anything, and they see an empty chat until you greet them.]

The project: ${JSON.stringify({ name: project.name, slug: project.slug, ...(project.summary === "" ? {} : { summary: project.summary }) })}`;
  const saveFacts =
    "Save instructions or facts the user gives you for the project with `t3_claude_project_update` as they come up.";
  if (project.named) {
    return `${opening}

Call \`${MESSAGE_USER_TOOL_NAME}\` once with a short, warm, natural welcome of 1 to 2 sentences that uses the project's name and asks what they want to work on. Then end your turn and wait for their answer. Do not look up or mention other threads or recent work, and do not guess what the project is about.

${saveFacts}`;
  }
  return `${opening}

1. Its name is only a placeholder. Call \`t3_thread_list\` once to see what the user has been working on lately. Do not open, move, or start any thread.
2. Call \`${MESSAGE_USER_TOOL_NAME}\` once with a short, warm, natural welcome of 2 to 3 sentences. Welcome them to the new project, say that you can run work in parallel and keep the project's instructions, memory, and scheduled tasks, mention recent work this project could be about only if it stands out, and ask what they want to start with. Then end your turn.

Once the user says what the project is for, name it in that same turn, right after you answer them: call \`t3_claude_project_update\` with slug ${JSON.stringify(project.slug)}, a short, clear \`name\`, a one-sentence \`summary\`, and a fitting \`icon\`. Do not ask them for a name.

${saveFacts}`;
};

export const projectKickoffMessage = (
  input: Pick<MessageCommand, "commandId" | "threadId" | "messageId">,
  project: Parameters<typeof projectKickoffPrompt>[0],
): MessageCommand => ({
  ...input,
  type: "message.dispatch",
  text: projectKickoffPrompt(project),
  notification: {
    source: { kind: "system" },
    outcome: "updated",
    summary: "Project created",
  },
  attachments: [],
  dispatchMode: { type: "queue_after_active" },
  createdBy: "agent",
  creationSource: "server",
});

const MOVED_PROMPT = `The user changed which threads you run.`;

/** Starts a captain's turn from T3 Code itself, once its current one is over. The user sees none of it. */
export const quietCaptainMessage = (
  input: Pick<MessageCommand, "commandId" | "threadId" | "messageId">,
  { text, summary }: { readonly text: string; readonly summary: string },
): MessageCommand => ({
  ...input,
  type: "message.dispatch",
  text: `[T3 Code: ${text}]`,
  notification: { source: { kind: "system" }, outcome: "updated", summary },
  attachments: [],
  dispatchMode: { type: "queue_after_active" },
  createdBy: "agent",
  creationSource: "server",
});

type SystemNotice = Extract<OrchestrationV2TurnItem, { readonly type: "system_notice" }>;

const captainNotice = (
  id: string,
  threadId: ThreadId,
  message: string,
  now: DateTime.Utc,
): SystemNotice => ({
  id: TurnItemId.make(id),
  threadId,
  runId: null,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  // EventSink allocates the real position.
  ordinal: 0,
  status: "completed",
  title: null,
  startedAt: now,
  completedAt: now,
  updatedAt: now,
  type: "system_notice",
  level: "info",
  message,
});

/** Marks a role change in the timeline. The agent hears about it with the next message. */
export const captainRoleNotice = (command: CaptainCommand, now: DateTime.Utc) =>
  captainNotice(
    `${CAPTAIN_ROLE_ITEM_PREFIX}${command.commandId}`,
    command.threadId,
    command.captain ? "Became a captain" : "Stopped being a captain",
    now,
  );

/** Marks a thread the captain took over or gave back. The agent hears about it the same way. */
export const captainThreadNotice = (
  command: Pick<OrchestrationV2Command, "commandId"> & { readonly byCaptain?: boolean | undefined },
  captainThreadId: ThreadId,
  thread: Pick<OrchestrationV2AppThread, "id" | "title">,
  taken: boolean,
  now: DateTime.Utc,
  /** The captain that has it now, when it did not go back to the user. */
  movedTo?: Pick<OrchestrationV2AppThread, "title">,
): SystemNotice => ({
  ...captainNotice(
    // Archiving a captain gives back several threads with one command, and a move between captains
    // marks one thread in both chats.
    `${CAPTAIN_ROLE_ITEM_PREFIX}${command.commandId}:${thread.id}${movedTo === undefined ? "" : ":moved"}`,
    captainThreadId,
    taken
      ? `Took over ${thread.title}`
      : movedTo === undefined
        ? `Gave back ${thread.title}`
        : `Moved ${thread.title} to ${movedTo.title}`,
    now,
  ),
  captainThread: {
    threadId: thread.id,
    title: thread.title,
    taken,
    told: command.byCaptain === true,
  },
});

const SAID_LENGTH = 500;
const SAID_LISTED = 10;

/**
 * How the user settled what a thread asked, or undefined when they did not. This enters the
 * captain's prompt, so it holds nothing that could be a secret: no approval text, and of an answer
 * only the options the thread itself offered. The thread has the rest.
 */
export const settledRequestText = (item: OrchestrationV2TurnItem): string | undefined => {
  switch (item.type) {
    case "approval_request":
      return `${item.status === "cancelled" ? "Declined" : "Approved"} what it asked to do`;
    case "secret_request":
      return item.secretStatus === "saved"
        ? `Provided the secret it asked for: ${item.label}`
        : item.secretStatus === "declined"
          ? `Declined to provide the secret it asked for: ${item.label}`
          : undefined;
    case "link_request":
      return item.linkStatus === "linked"
        ? "Linked the machine it asked for"
        : item.linkStatus === "declined"
          ? "Declined to link the machine it asked for"
          : undefined;
    case "user_input_request": {
      const { questionAnswer, questions } = item;
      if (questionAnswer === undefined) {
        return `Closed without an answer: ${questions.map(({ question }) => question).join(" ")}`;
      }
      return questions
        .map(({ id, question, options }) => {
          const given = [questionAnswer.answers[id]].flat().filter((value) => value);
          const chosen = given.map(
            (value) => options.find((option) => (option.value ?? option.label) === value)?.label,
          );
          return chosen.length > 0 && chosen.every((label) => label !== undefined)
            ? `${question}\n${chosen.join(", ")}`
            : `${question}\n(answered in the thread)`;
        })
        .join("\n\n");
    }
    default:
      return undefined;
  }
};

/**
 * Records what the user wrote straight to a thread the captain runs, or answered there. Its chat
 * does not show it.
 */
export const captainSaidNotice = (
  message: { readonly messageId: string; readonly text: string },
  captainThreadId: ThreadId,
  thread: Pick<OrchestrationV2AppThread, "id" | "title">,
  now: DateTime.Utc,
): SystemNotice => ({
  ...captainNotice(
    `turn-item:captain-said:${message.messageId}`,
    captainThreadId,
    `You wrote to ${thread.title}`,
    now,
  ),
  captainThread: {
    threadId: thread.id,
    title: thread.title,
    taken: true,
    told: false,
    said:
      message.text.length > SAID_LENGTH
        ? `${message.text.slice(0, SAID_LENGTH).toWellFormed()}…`
        : message.text,
  },
});

/** What happened to this captain's threads that its agent has not heard of, oldest first. */
export const readUntoldMoves = Effect.fn("Captain.readUntoldMoves")(function* (
  projections: ProjectionStoreV2["Service"],
  captainThreadId: ThreadId,
) {
  const { turnItems } = yield* projections.getThreadRecords(captainThreadId, ["turnItems"], {
    turnItemTypes: ["system_notice"],
    turnItemStatuses: ["completed"],
  });
  return turnItems.flatMap((item) =>
    item.type === "system_notice" && item.captainThread?.told === false
      ? [{ ...item, captainThread: item.captainThread }]
      : [],
  );
});

/** When this conversation was last compacted. */
export const readCompactedAt = Effect.fn("Captain.readCompactedAt")(function* (
  projections: ProjectionStoreV2["Service"],
  threadId: ThreadId,
  providerThreadId: ProviderThreadId,
) {
  const { turnItems } = yield* projections.getThreadRecords(threadId, ["turnItems"], {
    turnItemTypes: ["compaction"],
    turnItemStatuses: ["completed"],
  });
  return (
    turnItems.findLast((item) => item.providerThreadId === providerThreadId)?.updatedAt ?? null
  );
});

/** Records that a message took these moves to the agent. One undone meanwhile stays undone. */
export const markMovesTold = Effect.fn("Captain.markMovesTold")(function* (
  projections: ProjectionStoreV2["Service"],
  message: Pick<OrchestrationV2ConversationMessage, "id" | "threadId">,
  told: Effect.Success<ReturnType<typeof readUntoldMoves>>,
) {
  if (told.length === 0) return [];
  const ids = new Set(told.map((item) => item.id));
  const now = yield* DateTime.now;
  return (yield* readUntoldMoves(projections, message.threadId)).flatMap((item) =>
    ids.has(item.id)
      ? [
          {
            id: EventId.make(`event:captain-told:${item.id}:${message.id}`),
            type: "turn-item.updated" as const,
            threadId: message.threadId,
            occurredAt: now,
            payload: { ...item, captainThread: { ...item.captainThread, told: true } },
          },
        ]
      : [],
  );
});

/** Adds what the user did with the captain's threads, or wrote in them, to its next message. */
export function withUntoldMoves(
  text: string,
  moves: Effect.Success<ReturnType<typeof readUntoldMoves>>,
): string {
  // Where a thread is now is all that counts.
  const latest = new Map(
    moves.flatMap(({ captainThread }) =>
      captainThread.said === undefined ? [[captainThread.threadId, captainThread] as const] : [],
    ),
  );
  const list = (taken: boolean) =>
    [...latest.values()]
      .filter((move) => move.taken === taken)
      .map(({ threadId, title }) => `"${title}" (threadId \`${threadId}\`)`)
      .join(", ");
  const taken = list(true);
  const givenBack = list(false);
  const said = moves
    .flatMap(({ captainThread: { said, threadId, title } }) =>
      said === undefined || latest.get(threadId)?.taken === false
        ? []
        : [
            `"${title}" (threadId \`${threadId}\`): ${JSON.stringify(quoteStoredText(said) || "(attachments only)")}`,
          ],
    )
    .slice(-SAID_LISTED)
    .join("; ");
  return [
    text,
    ...(taken === "" ? [] : [`[T3 Code: ${TAKEN_PROMPT} ${taken}]`]),
    ...(givenBack === "" ? [] : [`[T3 Code: ${GIVEN_BACK_PROMPT} ${givenBack}]`]),
    ...(said === "" ? [] : [`[T3 Code: ${SAID_PROMPT} ${said}]`]),
  ].join("\n\n");
}

/**
 * The task a thread was started for. A thread that was taken over has none: each of its tasks
 * names the runs it covers.
 */
export const originalTaskId = (
  thread: Pick<OrchestrationV2AppThread, "forkedFrom" | "takenOver">,
): NodeId | undefined =>
  thread.takenOver == null && thread.forkedFrom?.type === "node"
    ? thread.forkedFrom.nodeId
    : undefined;

/**
 * The role change an agent has yet to hear of. It rides on the next message, so it starts no turn. A
 * captain hears its brief again once its conversation lost it, or an update changed it.
 */
export function captainBrief(
  thread: Pick<OrchestrationV2AppThread, "captain" | "captainEndedAt">,
  heard: ReadonlyArray<{
    readonly startedAt: DateTime.Utc;
    /** False when the turn went to a conversation the agent has since left. */
    readonly sameConversation: boolean;
  }>,
  compactedAt: DateTime.Utc | null,
  /** When this server first ran with the brief it has now. */
  briefChangedAt: DateTime.Utc,
): string {
  const since = thread.captain?.promotedAt ?? thread.captainEndedAt;
  if (since == null) return "";
  const sinceMs = Math.max(
    Date.parse(since),
    thread.captain == null || compactedAt === null ? 0 : DateTime.toEpochMillis(compactedAt),
  );
  const toldAfter = (ms: number) => {
    const heardSince = heard.filter(({ startedAt }) => DateTime.toEpochMillis(startedAt) >= ms);
    return (
      heardSince.some(({ sameConversation }) => sameConversation) ||
      // A conversation from before the role ended can still hold the captain's brief. A new one
      // cannot.
      (thread.captain == null &&
        heardSince.length > 0 &&
        !heard.some(({ sameConversation }) => sameConversation))
    );
  };
  if (!toldAfter(sinceMs)) {
    return `[T3 Code: ${thread.captain ? PROMOTED_PROMPT : DEMOTED_PROMPT}]`;
  }
  return thread.captain == null || toldAfter(DateTime.toEpochMillis(briefChangedAt))
    ? ""
    : `[T3 Code: ${CHANGED_PROMPT}\n\n${PROMOTED_PROMPT}]`;
}

const BriefRecord = Schema.fromJsonString(
  Schema.Struct({ brief: Schema.String, since: Schema.DateTimeUtcFromString }),
);
const decodeBriefRecord = Schema.decodeUnknownEffect(BriefRecord);
const encodeBriefRecord = Schema.encodeEffect(BriefRecord);

/**
 * When this server first ran with the captain brief it has now. Conversations keep the brief they
 * were given, so this is how `captainBrief` finds those that hold an older one.
 */
export const captainBriefChangedAt = Effect.fn("Captain.briefChangedAt")(
  function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const filePath = path.join(stateDir, "captain-brief.json");
    // Without a readable record, captains hear the brief once more.
    const known = yield* fs
      .readFileString(filePath)
      .pipe(Effect.flatMap(decodeBriefRecord), Effect.option);
    if (Option.isSome(known) && known.value.brief === PROMOTED_PROMPT) return known.value.since;
    const since = yield* DateTime.now;
    yield* writeFileStringAtomically({
      filePath,
      contents: yield* encodeBriefRecord({ brief: PROMOTED_PROMPT, since }),
    });
    return since;
  },
  // Hearing the brief again after every restart beats missing a change.
  Effect.catch((cause) =>
    Effect.logWarning("Could not record when the captain brief changed", { cause }).pipe(
      Effect.andThen(DateTime.now),
    ),
  ),
);

export const REMINDER_MESSAGE_PREFIX = "message:captain-unanswered:";

/** Asks a captain, once for each run, for what that run left unsaid. */
export const captainReminderMessage = (
  input: { readonly commandId: CommandId; readonly threadId: ThreadId; readonly runId: RunId },
  reasons: ReadonlyArray<CaptainReminderReason>,
): MessageCommand => ({
  commandId: input.commandId,
  threadId: input.threadId,
  messageId: MessageId.make(`${REMINDER_MESSAGE_PREFIX}${input.runId}`),
  type: "message.dispatch",
  text: `${REMINDER_OPENING}${
    reasons.every(({ type }) => type === "unaccounted" || type === "reply")
      ? "."
      : ` without calling \`${MESSAGE_USER_TOOL_NAME}\`, and your other text is no answer: nothing tells the user about it.`
  } ${reasons.map(reminderText).join(" ")}]`,
  notification: {
    source: { kind: "system" },
    outcome: "updated",
    summary: "The captain has not replied yet",
  },
  attachments: [],
  dispatchMode: { type: "queue_after_active" },
  createdBy: "agent",
  creationSource: "server",
});

const ASSIGNED_MESSAGE_PREFIX = "message:captain-assigned:";
const MOVED_MESSAGE_PREFIX = "message:captain-moved:";
export const isCaptainMovedMessage = (id: MessageId) =>
  id.startsWith(ASSIGNED_MESSAGE_PREFIX) || id.startsWith(MOVED_MESSAGE_PREFIX);

/** Wakes a captain whose threads changed. The moves themselves come with it, as with any message. */
export const captainMovedMessage = (input: {
  readonly threadId: ThreadId;
  readonly moveId: TurnItemId;
  /** The user gave it a thread, and waits to hear what becomes of it. */
  readonly assigned: boolean;
}): MessageCommand => ({
  commandId: CommandId.make(`server:captain-moved:${input.moveId}`),
  threadId: input.threadId,
  messageId: MessageId.make(
    `${input.assigned ? ASSIGNED_MESSAGE_PREFIX : MOVED_MESSAGE_PREFIX}${input.moveId}`,
  ),
  type: "message.dispatch",
  text: MOVED_PROMPT,
  notification: {
    source: { kind: "system" },
    outcome: "updated",
    summary: "The captain's threads changed",
  },
  attachments: [],
  dispatchMode: { type: "queue_after_active" },
  createdBy: "agent",
  creationSource: "server",
});

/**
 * Repeats the one rule a captain must not lose, with every message it gets: its instructions sit
 * in the conversation, where compaction, a fresh session or a provider switch can drop them.
 * Commands reach the provider as sent.
 */
export const withCaptainNote = (
  text: string,
  message: Pick<
    OrchestrationV2ConversationMessage,
    "id" | "role" | "text" | "createdBy" | "scheduledTaskId"
  >,
): string =>
  isSlashCommandMessage(message) ||
  // The note would tell the captain to stay quiet, and these messages ask it to speak.
  (message.createdBy === "agent" &&
    (message.text === MOVED_PROMPT ||
      withCurrentProductName(message.text).startsWith(REMINDER_OPENING) ||
      withCurrentProductName(message.text).startsWith(PROJECT_KICKOFF_OPENING)))
    ? text
    : `${text}\n\n${
        message.createdBy === "user" && message.scheduledTaskId === undefined
          ? `[T3 Code: you are the captain; never do work yourself. The user sees only \`${MESSAGE_USER_TOOL_NAME}\`. Call it before any other tool: answer if you know it, or reply in one sentence and delegate in the same step, then send results later. Keep your sidebar status current with \`${USER_STATUS_UPDATE_TOOL_NAME}\`. In a project, account for this message (\`${messageRef(message.id)}\`) with \`${RESPONSIBILITIES_UPDATE_TOOL}\` before the turn ends.]`
          : `[T3 Code: you are the captain; never do work yourself. Call \`${MESSAGE_USER_TOOL_NAME}\` only for an answer you owe the user, or for what your instructions list for a mention. Never relay thread chatter, or a question they were already asked. If a report brings finished work, a merge, or a problem they should hear of, only you can tell them: check it and send it in this turn. If it holds a decision only they can make and nobody asked them, ask now. A thread's own approvals, sign-ins, and secrets stay with it. Update your sidebar status with \`${USER_STATUS_UPDATE_TOOL_NAME}\` if it changed.]`
      }`;

/** A thread forked from another keeps it as its parent, and works for it only as a subagent. */
export const isRunBy = (
  lineage: OrchestrationV2AppThread["lineage"],
  parentThreadId: ThreadId,
): boolean =>
  lineage.relationshipToParent === "subagent" && lineage.parentThreadId === parentThreadId;

/** False for a thread that already lives inside another thread's view. */
export const canBeCaptain = (
  thread: Pick<OrchestrationV2ThreadShell, "lineage" | "delegatedFrom" | "workflowRun">,
) =>
  isListedThreadLineage(thread.lineage) &&
  thread.delegatedFrom == null &&
  thread.workflowRun == null;

/** Why a thread that no captain runs cannot move to one, or undefined when it can. */
export const captainMoveRefusal = (
  thread: Pick<
    OrchestrationV2ThreadShell,
    "lineage" | "delegatedFrom" | "workflowRun" | "creationSource"
  >,
): string | undefined => {
  if (canBeCaptain(thread)) return undefined;
  if (thread.delegatedFrom != null) {
    return "This thread works for a thread on another machine, so it cannot move to a captain here.";
  }
  if (thread.lineage.workflowStep === true || thread.workflowRun != null) {
    return "A workflow step cannot move to a captain.";
  }
  if (thread.lineage.sideChat === true) return "A side chat cannot move to a captain.";
  if (isProviderNativeSubagentThread(thread)) {
    return "A subagent that its provider runs inside another thread cannot move to a captain. Move that thread instead.";
  }
  return "This thread works for a thread that is not a captain. Move that thread instead, and this one goes with it.";
};

/**
 * The user messages of one run that no later `message_user` call answered. One from before the
 * promotion got an ordinary reply, which the user still sees.
 */
export function hasUnansweredUserMessage(
  items: ReadonlyArray<OrchestrationV2TurnItem | OrchestrationV2ProjectedTurnItem["item"]>,
  { promotedAt }: Pick<ThreadCaptain, "promotedAt">,
): boolean {
  const promotedAtMs = Date.parse(promotedAt);
  let asked = -1;
  let answered = -1;
  for (const item of items) {
    if (item.type === "user_message") {
      const sentAtMs = DateTime.toEpochMillis(item.startedAt ?? item.updatedAt);
      // One the turn never read is still pending, or was cancelled. It is not this turn's to answer.
      if (sentAtMs >= promotedAtMs && awaitsCaptainReply(item) && item.status === "completed") {
        asked = Math.max(asked, item.ordinal);
      }
    } else if (isSaid(item)) {
      answered = Math.max(answered, item.ordinal);
    }
  }
  return asked > answered;
}

/** A message the captain sent the user. */
export const isSaid = (item: OrchestrationV2TurnItem | OrchestrationV2ProjectedTurnItem["item"]) =>
  item.type === "dynamic_tool" && sentMessageFromToolItem(item) !== undefined;

/** The run a captain got for threads the user assigned to it. */
export const isAssignmentRun = (run: Pick<OrchestrationV2Run, "userMessageId">): boolean =>
  run.userMessageId.startsWith(ASSIGNED_MESSAGE_PREFIX);

/** A run could have learned how a task ended here: it was told, or it read the result itself. */
export const mayHaveHeardOfTask = (item: OrchestrationV2TurnItem): boolean =>
  item.type === "notification"
    ? item.source.kind === "delegated_task" && item.outcome !== "updated"
    : item.type === "dynamic_tool" &&
      ["task_status", "t3_thread_read"].includes(resolveT3McpToolId(item.toolName) ?? "");

/** Still working, or done with its result on its way to a turn of its own. */
export const isOpenCaptainTask = (
  task: Pick<OrchestrationV2Subagent, "status" | "completionWake" | "completionDelivery">,
): boolean =>
  task.completionWake !== undefined &&
  (!["completed", "failed", "cancelled", "interrupted"].includes(task.status) ||
    task.completionDelivery?.state === "pending" ||
    task.completionDelivery?.state === "claimed");

type RequestRun = Pick<
  OrchestrationV2Run,
  | "id"
  | "ordinal"
  | "userMessageId"
  | "restartContinuationOfRunId"
  | "manualContinuationOfRunId"
  | "usageLimitContinuationOfRunId"
>;

type SentWork = (childThreadId: ThreadId | null) => ReadonlyArray<RunId>;

/** The input of a call that worked. A tool's own error leaves the call completed too. */
const inputOf = (item: OrchestrationV2TurnItem, tool: string): object | undefined =>
  item.type === "dynamic_tool" &&
  item.status === "completed" &&
  resolveT3McpToolId(item.toolName) === tool &&
  compactDynamicToolOutput(item.output, item.toolName)?.isError !== true &&
  Predicate.isObject(item.input)
    ? item.input
    : undefined;

/** The thread that an item wrote to. */
const writtenTo = (item: OrchestrationV2TurnItem): string | undefined => {
  const input = inputOf(item, "t3_thread_send");
  return input !== undefined && "threadId" in input && Predicate.isString(input.threadId)
    ? input.threadId
    : undefined;
};

/** The runs that gave a worker more to do by writing to it, which starts no task of its own. */
export const workSentTo = (items: ReadonlyArray<OrchestrationV2TurnItem>): SentWork => {
  const sent = new Map<string, Array<RunId>>();
  for (const item of items) {
    const threadId = writtenTo(item);
    if (threadId === undefined || item.runId === null) continue;
    sent.set(threadId, [...(sent.get(threadId) ?? []), item.runId]);
  }
  return (childThreadId) => (childThreadId === null ? [] : (sent.get(childThreadId) ?? []));
};

/** Whether an item leaves work to a schedule or a chat of others, whose end no task here shows. */
export const isHandedOver = (
  item: OrchestrationV2TurnItem,
  tasks: ReadonlyArray<Pick<OrchestrationV2Subagent, "childThreadId">>,
): boolean => {
  const schedule = inputOf(item, "schedule_task");
  // Pausing one starts nothing.
  if (schedule !== undefined) return !("enabled" in schedule && schedule.enabled === false);
  const threadId = writtenTo(item);
  return threadId !== undefined && !tasks.some(({ childThreadId }) => childThreadId === threadId);
};

/**
 * Tells which requests a run works on. A request is the run the user wrote in, or assigned threads
 * in. What its tasks wake, and start then, belongs to it too.
 */
export const requestTracer = (input: {
  readonly runs: ReadonlyArray<RequestRun>;
  readonly tasks: ReadonlyArray<
    Pick<OrchestrationV2Subagent, "id" | "runId" | "childThreadId" | "startedAt">
  >;
  /** The thread's user messages and notifications. */
  readonly items: ReadonlyArray<OrchestrationV2TurnItem>;
  /** Runs that count as requests whoever asked, such as one a group chat woke. */
  readonly requests?: ReadonlySet<RunId>;
  /** Counts what a worker reports for the runs that wrote to it as well. */
  readonly sentTo?: SentWork;
}): ((runId: RunId | null | undefined) => ReadonlySet<RunId>) => {
  const runs = new Map(input.runs.map((run) => [run.id, run]));
  const tasks = new Map(input.tasks.map((task) => [task.id, task]));
  const itemsByRun = Map.groupBy(input.items, (item) => item.runId);
  const requests = new Map<RunId, ReadonlySet<RunId>>();
  const requestsOf = (runId: RunId | null | undefined): ReadonlySet<RunId> => {
    if (runId == null) return new Set();
    const known = requests.get(runId);
    if (known !== undefined) return known;
    // Also ends a loop, should records ever name each other.
    requests.set(runId, new Set());
    const run = runs.get(runId);
    const items = itemsByRun.get(runId) ?? [];
    const found = new Set<RunId>();
    if (
      input.requests?.has(runId) === true ||
      (run !== undefined && isAssignmentRun(run)) ||
      items.some((item) => item.type === "user_message" && awaitsCaptainReply(item))
    ) {
      found.add(runId);
    } else {
      const from = (source: RunId | null | undefined) => {
        for (const request of requestsOf(source)) found.add(request);
      };
      const fromTask = (
        task: Pick<OrchestrationV2Subagent, "runId" | "childThreadId"> | undefined,
      ) => {
        if (task === undefined) return;
        from(task.runId);
        for (const sender of input.sentTo?.(task.childThreadId) ?? []) {
          if ((runs.get(sender)?.ordinal ?? Infinity) < (run?.ordinal ?? 0)) from(sender);
        }
      };
      from(run?.restartContinuationOfRunId);
      from(run?.manualContinuationOfRunId);
      from(run?.usageLimitContinuationOfRunId);
      if (run?.userMessageId.startsWith(REMINDER_MESSAGE_PREFIX)) {
        from(run.userMessageId.slice(REMINDER_MESSAGE_PREFIX.length) as RunId);
      }
      for (const item of items) {
        if (item.type === "notification" && item.source.kind === "delegated_task") {
          for (const taskId of item.source.taskIds) fromTask(tasks.get(taskId));
        } else if (item.type === "user_message" && item.senderThreadId !== undefined) {
          // A worker that writes to its captain does so for the task it had then.
          const sentAt = DateTime.toEpochMillis(item.startedAt ?? item.updatedAt);
          fromTask(
            input.tasks
              .filter(
                (task) =>
                  task.childThreadId === item.senderThreadId &&
                  task.startedAt !== null &&
                  DateTime.toEpochMillis(task.startedAt) <= sentAt,
              )
              .at(-1),
          );
        }
      }
    }
    requests.set(runId, found);
    return found;
  };
  return requestsOf;
};

/**
 * The finished tasks a captain heard of in `runIds` and kept to itself, for a request the user wrote
 * and has no other open work to see for. Work started without a word does not count: their chat shows
 * only the finished thread. What a schedule or another agent asked for belongs to no request.
 */
export function finishedTasksOwed(input: {
  readonly runIds: ReadonlyArray<RunId>;
  readonly runs: ReadonlyArray<RequestRun>;
  readonly tasks: ReadonlyArray<
    Pick<
      OrchestrationV2Subagent,
      | "id"
      | "runId"
      | "childThreadId"
      | "createdBy"
      | "completionWake"
      | "completionDelivery"
      | "status"
      | "startedAt"
      | "updatedAt"
      | "title"
    >
  >;
  /**
   * The thread's user messages and notifications, and its tool calls from `runIds` and from the runs
   * since the first one that started a task which is still open.
   */
  readonly items: ReadonlyArray<OrchestrationV2TurnItem>;
}): ReadonlyArray<(typeof input.tasks)[number]> {
  const runs = new Map(input.runs.map((run) => [run.id, run]));
  const tasks = new Map(input.tasks.map((task) => [task.id, task]));
  const itemsByRun = Map.groupBy(input.items, (item) => item.runId);

  // A question's notification names a task too, but tells of no result.
  const heard = input.runIds
    .flatMap((runId) => itemsByRun.get(runId) ?? [])
    .toSorted((left, right) => left.ordinal - right.ordinal);
  const lastSaid = heard.findLastIndex(isSaid);
  const reported = new Set(
    heard
      .slice(lastSaid + 1)
      .flatMap((item) =>
        item.type === "notification" &&
        item.source.kind === "delegated_task" &&
        item.outcome !== "updated"
          ? item.source.taskIds
          : [],
      ),
  );
  // A result the captain fetched itself brings no notification; reading it updated the task.
  const lastSaidAt = heard[lastSaid]?.updatedAt;
  for (const { completionDelivery, id, updatedAt } of input.tasks) {
    const reader = completionDelivery?.observedByRunId;
    if (reader == null || !input.runIds.includes(reader)) continue;
    // A reminder already asked for it, and reading the result again tells nothing new.
    if (runs.get(reader)?.userMessageId.startsWith(REMINDER_MESSAGE_PREFIX)) continue;
    if (lastSaidAt === undefined || DateTime.isLessThan(lastSaidAt, updatedAt)) reported.add(id);
  }
  if (reported.size === 0) return [];

  const requestsOf = requestTracer(input);
  const ordinalOf = (runId: RunId | null) =>
    (runId === null ? undefined : runs.get(runId)?.ordinal) ?? Infinity;
  const lastSaidRun = input.items.reduce(
    (last, item) => (isSaid(item) ? Math.max(last, ordinalOf(item.runId)) : last),
    -1,
  );
  const stillRuns = input.tasks.filter(
    (task) =>
      !reported.has(task.id) && isOpenCaptainTask(task) && ordinalOf(task.runId) <= lastSaidRun,
  );
  return [...reported].flatMap((taskId) => {
    const task = tasks.get(taskId);
    // The user reads the reply to their own message in the thread, and a stop is no news.
    if (task === undefined || task.createdBy !== "agent") return [];
    if (task.status !== "completed" && task.status !== "failed") return [];
    const asked = requestsOf(task.runId);
    if (asked.size === 0) return [];
    return stillRuns.some((other) => !requestsOf(other.runId).isDisjointFrom(asked)) ? [] : [task];
  });
}
