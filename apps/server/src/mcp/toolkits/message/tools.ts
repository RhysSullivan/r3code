import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { ResponsibilityId } from "@t3tools/contracts/responsibility";
import { TopicProjectSlug } from "@t3tools/contracts/topicProjectSlug";
import { WorkDoneId } from "@t3tools/contracts/workDone";
import { HtmlRenderReferenceSchema } from "../html/tools.ts";
import {
  MESSAGE_USER_MAX_LENGTH,
  MESSAGE_USER_TOOL_NAME,
  SEND_TO_USER_MAX_LENGTH,
  SEND_TO_USER_TOOL_NAME,
  USER_STATUS_UPDATE_TOOL_NAME,
} from "@t3tools/shared/toolOutput";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as AgentGroupStore from "../../../agentGroups/AgentGroupStore.ts";
import {
  LINKED_MENTION_TOOL_NAME,
  LinkedMentionAnswer,
  LinkedMentionRequest,
} from "../../../peer/linkedMention.ts";
import * as LinkedMentions from "../../../peer/LinkedMentions.ts";
import * as PeerMessages from "../../../peer/PeerMessages.ts";
import * as HtmlRender from "../../../htmlRender/HtmlRender.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ChatNotificationStore from "../../../topicProjects/ChatNotificationStore.ts";
import * as TopicProjectStore from "../../../topicProjects/TopicProjectStore.ts";
import { NOTIFICATION_TITLE_RULE } from "@t3tools/shared/notificationTitle";
import { RepairArguments } from "../../advertisedJsonSchema.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

/** What makes an agent stop at a message into the user's Notifications, from any chat. */
const waitFields = {
  wait: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "You stop until the user did or decided something only they can. End your turn after this call: it costs nothing, and T3 Code wakes you with their reply, or once they settle it. Settling means done or not needed, and approves nothing.",
    }),
  ),
  withdraw: Schema.optionalKey(
    Schema.Boolean.annotate({
      description: "You no longer need them. Takes the notification away; say why in `message`.",
    }),
  ),
};

const Title = Schema.String.annotate({ description: NOTIFICATION_TITLE_RULE });

const ChatMention = Schema.Struct({
  title: Title,
  id: Schema.optionalKey(
    WorkDoneId.annotate({
      description:
        "For newer word on one you sent: its id, like `w3`. One they settled comes back only for something new they must do (`wait`), or a `problem` with what had been fine.",
    }),
  ),
  problem: Schema.optionalKey(
    Schema.Boolean.annotate({
      description: "Something went wrong for them, or a deadline is close enough to miss.",
    }),
  ),
  ...waitFields,
}).annotate({
  description:
    "Also starts something new in the user's Notifications, a list across all chats, and may alert their phone. What you answer to something they wrote here gets there by itself, as a reply, and later what comes of it. Only for what they alone can move on, with `wait`, something that went wrong and affects them, with `problem`, a finished result they can use now, or a merge or push to a default branch: one plain line on what changed for them, with the link. Merges close together share one, and a result you announce covers its own. Never for progress, for an answer, or with undisclosed security fixes or customer data. They have read nothing: say what it is about, what they must do, and by when. A thread another agent started uses it only when they must do something in that very thread. All else goes into its report as a ready message, which its caller sends.",
});
export type ChatMentionInput = typeof ChatMention.Type;

// Claude 5.1+ returns text written before a tool call only as a short summary; tool input arrives intact.
// It affects only the caller's thread, so read-only sandboxes and plan mode may use it.
const SendToUserTool = Tool.make(SEND_TO_USER_TOOL_NAME, {
  description:
    "Show the user a Markdown message in this thread, exactly as written, before your turn ends. Use it for content the user must read in full mid-turn, such as a draft, a code block, or what a question you are about to ask refers to. Don't repeat it in your reply. With `mention` it also goes into the user's Notifications, and can wait there for them.",
  parameters: Schema.Struct({
    message: Schema.String.check(
      Schema.isMinLength(1),
      Schema.isMaxLength(SEND_TO_USER_MAX_LENGTH),
    ).annotate({ description: "Markdown, shown verbatim." }),
    mention: Schema.optionalKey(ChatMention),
  }),
  success: Schema.Struct({
    sentMessage: Schema.String,
    message: Schema.String,
    workDoneId: Schema.optionalKey(WorkDoneId),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ChatNotificationStore.ChatNotificationStore,
    AgentGroupStore.AgentGroupStore,
    LinkedMentions.LinkedMentions,
    PeerMessages.PeerMessages,
    TopicProjectStore.TopicProjectStore,
    SecureRandom.SecureRandom,
  ],
})
  .annotate(RepairArguments, (input) => repairChatMention(input))
  .annotate(Tool.Title, "Send a message to the user")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.threadsAndLinkedWorkers)
  // Claude Code defers MCP tools behind ToolSearch; Anthropic says to declare this from the first request.
  .annotate(Tool.Meta, { "anthropic/alwaysLoad": true });

const decodeJsonText = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const textOf = (value: unknown) => (typeof value === "string" ? value.trim() : "");
/** The `question` argument captains had until it was retired: text, with or without choices. */
function readQuestion(sent: unknown) {
  const parsed =
    typeof sent === "string" ? Option.getOrElse(decodeJsonText(sent), () => sent) : sent;
  const question = Predicate.isObject(parsed)
    ? parsed
    : { text: typeof parsed === "string" ? parsed : sent };
  const text = textOf(question.text);
  const choices = Array.isArray(question.choices)
    ? question.choices.map(textOf).filter((choice) => choice !== "")
    : [];
  return text === "" ? undefined : { text, choices };
}

/** What a message has yet to say of a question, as one sentence. */
function missingFrom(message: string, question: NonNullable<ReturnType<typeof readQuestion>>) {
  const plain = (text: string) => text.toLowerCase().replace(/[*_`]/g, "").replace(/\s+/g, " ");
  const says = (text: string) => plain(message).includes(plain(text));
  return [
    ...(says(question.text) ? [] : [question.text]),
    ...(question.choices.every(says) ? [] : [`(${question.choices.join(" / ")})`]),
  ].join(" ");
}

const isWorkDoneId = Schema.is(WorkDoneId);
const MENTION_FIELDS = [
  "title",
  "id",
  "problem",
  "wait",
  "withdraw",
  "inProgress",
  "responsibilities",
  "alsoIn",
  "proof",
] as const;
export const PROOF_EXAMPLE =
  '`"mention": {"title": "…", "proof": {"seen": "Opened the shop on the live site and saw the green button"}}`';

const listOf = (value: unknown) => (typeof value === "string" ? [value] : value);
const parsed = (value: unknown) =>
  typeof value === "string" ? Option.getOrElse(decodeJsonText(value), () => value) : value;

/**
 * What a captain means by its `mention`. A chat keeps the tool definition it started with, so one
 * from before an update calls it `workDone` and a problem `broke`, or writes what seems natural.
 */
function readMention(sent: unknown, beside: Readonly<Record<string, unknown>>) {
  const value = parsed(sent);
  if (value === undefined || value === null || value === false) return undefined;
  const {
    title,
    id,
    broke,
    problem,
    wait,
    withdraw,
    inProgress,
    responsibilities,
    alsoIn,
    proof,
    ...others
  } = {
    ...beside,
    ...(Predicate.isObject(value) ? value : {}),
  } as Readonly<Record<string, unknown>>;
  const seen = parsed(proof);
  const given = {
    // Without one the message is refused in words that help, not by its form.
    title: typeof title === "string" ? title : "",
    id: isWorkDoneId(id) ? id : undefined,
    problem: problem ?? broke,
    wait,
    withdraw,
    inProgress,
    responsibilities: listOf(responsibilities),
    alsoIn: listOf(alsoIn),
    proof: typeof proof === "string" && !Predicate.isObject(seen) ? { seen: proof } : seen,
  };
  return {
    mention: Object.fromEntries(Object.entries(given).filter(([, field]) => field != null)),
    notes: [
      ...(id == null || isWorkDoneId(id)
        ? []
        : [
            `Ignored the id ${JSON.stringify(String(id).slice(0, 64))}: T3 Code names each entry itself, like \`w3\`.`,
          ]),
      ...(Object.keys(others).length === 0
        ? []
        : [`\`mention\` takes only ${listNames(MENTION_FIELDS)}.`]),
    ],
  };
}

const listNames = (names: ReadonlyArray<string>) => names.map((name) => `\`${name}\``).join(", ");

/** One without a title is refused in words that help, not by its form. */
export const repairChatMention = (input: Readonly<Record<string, unknown>>) => {
  const mention = parsed(input.mention);
  return Predicate.isObject(mention) && typeof mention.title !== "string"
    ? { ...input, mention: { ...mention, title: "" } }
    : undefined;
};

/**
 * The user sees nothing else a captain says, so an argument this tool does not take must not cost
 * them the message. Captains briefed before `question` was retired still send it.
 */
export const repairMessageArguments = (input: Readonly<Record<string, unknown>>) => {
  const { message, visual, about, mention, workDone, question, ...rest } = input;
  const asked = readQuestion(question);
  const beside = Object.fromEntries(
    [...MENTION_FIELDS, "broke"].flatMap((field) => (field in rest ? [[field, rest[field]]] : [])),
  );
  const filed = readMention(mention ?? workDone, beside);
  const names = [
    ...Object.keys(rest).filter((name) => filed === undefined || !(name in beside)),
    ...(question != null && asked === undefined ? ["question"] : []),
  ];
  // The tool lists no `workDone`, so even an empty one would have the whole message refused.
  const isAsListed =
    workDone === undefined &&
    (filed === undefined
      ? mention === undefined
      : JSON.stringify(filed.mention) === JSON.stringify(mention));
  const ids = (Array.isArray(about) ? about : [about]).map(textOf).filter((id) => id !== "");
  const isAboutListed = about === undefined || JSON.stringify(ids) === JSON.stringify(about);
  if (question === undefined && names.length === 0 && isAsListed && isAboutListed) return undefined;
  const said = textOf(message);
  if (said === "" && asked === undefined) return undefined;
  const addition = asked === undefined ? "" : missingFrom(said, asked);
  const notes = [
    ...(asked === undefined
      ? []
      : [
          "There are no question cards anymore, so your question went out as plain text. From now on, ask in `message` and leave out `question`.",
        ]),
    ...(names.length === 0
      ? []
      : [
          `Ignored ${names
            .slice(0, 5)
            .map((name) => JSON.stringify(name.slice(0, 64)))
            .join(
              ", ",
            )}${names.length > 5 ? ` and ${names.length - 5} more` : ""}: this tool takes only \`message\`, \`visual\`, \`about\` and \`mention\`.`,
        ]),
    ...(filed?.notes ?? []),
  ];
  return {
    message: said === "" ? addition : message,
    ...(visual === undefined ? {} : { visual }),
    ...(ids.length === 0 ? {} : { about: ids }),
    ...(filed === undefined ? {} : { mention: filed.mention }),
    ...(said === "" || addition === "" ? {} : { addition }),
    ...(notes.length === 0 ? {} : { notice: notes.join(" ") }),
  };
};

const Visual = Schema.Struct({
  threadId: ThreadId,
  title: Schema.optionalKey(
    Schema.String.annotate({ description: "Which of its pages. Omit for the latest." }),
  ),
}).annotate({
  description:
    "A page that a thread you run made with html_render, shown as part of this message, under the text. Do not describe it.",
});

const Mention = Schema.Struct({
  title: Title,
  id: Schema.optionalKey(
    WorkDoneId.annotate({
      description:
        "Only for newer word on an earlier entry: finished now, changed, broken, undone or fixed. The id T3 Code gave it, like `w3`. Omit it for something new. One they settled comes back only for something new they must do or decide, or a `problem` with what had been fine. Any other word on it only updates it, and they see it in this chat.",
    }),
  ),
  problem: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "Something went wrong and affects them, or a deadline is close enough to miss. With an `id`: that broke or was undone. Shows at once, even if they snoozed it. Say what it means for them and what they must do, if anything. One problem is one entry: send again with its `id` once it is fixed or clearly worse, never for another try.",
    }),
  ),
  ...waitFields,
  inProgress: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "What this says is not finished. Rarely right, because the user wants to hear once they can use it. With an `id` it marks that entry as open again.",
    }),
  ),
  responsibilities: Schema.optionalKey(
    Schema.Array(ResponsibilityId).annotate({
      description: "Ids of the list entries it was done for, like `r2`.",
    }),
  ),
  alsoIn: Schema.optionalKey(
    Schema.Array(TopicProjectSlug).annotate({
      description: "Slugs of other projects it clearly touches, to show it there too.",
    }),
  ),
  proof: Schema.optionalKey(
    Schema.Struct({
      url: Schema.optionalKey(
        Schema.String.annotate({ description: "Public address that names the running version." }),
      ),
      contains: Schema.optionalKey(
        Schema.String.annotate({
          description: "The version there that has this change. T3 Code checks it before sending.",
        }),
      ),
      seen: Schema.optionalKey(
        Schema.String.annotate({
          description: "Where no address says it: what a thread saw in the running product.",
        }),
      ),
    }).annotate({
      description:
        'How you know the user has it now. Needed when the message says that something is live. Either `{"seen": "what a thread saw"}`, or `url` with `contains`.',
    }),
  ),
}).annotate({
  description:
    'Also puts this message in the user\'s Notifications, a feed of all their projects: a finished result they can use now, a merge, or a problem. Your threads do not announce these: you do, in the turn in which the report comes. Never for progress, or an answer to what they just wrote: that gets there by itself, as a reply. It must make sense on its own. `{}` is enough. Something live: `{"proof": {"seen": "Opened the shop on the live site and saw the green button"}}`.',
});

export type MentionInput = typeof Mention.Type;

const MessageUserTool = Tool.make(MESSAGE_USER_TOOL_NAME, {
  description:
    "Send a Markdown message to the user, shown verbatim. In this thread they see only these messages; all other text, tool calls, and thread reports are hidden. They read almost nothing here, so send one only to answer what they just wrote, or for a result they can use now, a merge, a decision or action only they can take, a problem that affects them, or a deadline. Never for progress they did not ask about, or news they already have. It must make sense on its own, without the chat above. Do not ask what you can decide. If a wrong guess would be costly or hard to undo, ask one plain question in `message`; they answer by writing back. If the user wrote while you were working, this fails and returns what they wrote. Account for it, then call again.",
  parameters: Schema.Struct({
    message: Schema.String.check(
      Schema.isMinLength(1),
      Schema.isMaxLength(MESSAGE_USER_MAX_LENGTH),
    ).annotate({
      description:
        "Markdown, shown verbatim. Keep it short. The room is for a finished answer you pass on as written: send that in one message, never in parts.",
    }),
    visual: Schema.optionalKey(Visual),
    about: Schema.optionalKey(
      Schema.Array(Schema.String).annotate({
        description:
          "Ids of the entries in the project's list this is about, like `r2`. A click on them then opens this message.",
      }),
    ),
    mention: Schema.optionalKey(Mention),
    addition: Schema.optional(Schema.String).annotateKey({ internal: true }),
    notice: Schema.optional(Schema.String).annotateKey({ internal: true }),
  }),
  success: Schema.Struct({
    ...SendToUserTool.successSchema.fields,
    htmlRender: Schema.optionalKey(HtmlRenderReferenceSchema),
    workDoneId: Schema.optionalKey(WorkDoneId),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    SecureRandom.SecureRandom,
    TopicProjectStore.TopicProjectStore,
    HtmlRender.HtmlRender,
    FileSystem.FileSystem,
    Path.Path,
    Digest.Digest,
  ],
})
  .annotate(Tool.Title, "Message the user")
  // Plan mode and read-only sandboxes must not silence a captain.
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.captainsOnly)
  .annotate(RepairArguments, repairMessageArguments)
  .annotate(Tool.Meta, { "anthropic/alwaysLoad": true });

const UserStatusUpdateTool = Tool.make(USER_STATUS_UPDATE_TOOL_NAME, {
  description: `Set or clear the one-line status under this captain's title in the sidebar. Have one only for work under way, an outcome the user is waiting for, or something they must do. Otherwise have none: never one about watching in the background, a schedule, waiting for a set time, being idle, or nothing to report. It stays until you change it, so clear it with an empty \`status\` when its work ends. Name the work or outcome, never helper threads or counts; the card already shows title, working state, live thread count, and prompts. It does not notify or answer the user; when they write, call \`${MESSAGE_USER_TOOL_NAME}\` first.`,
  parameters: Schema.Struct({
    status: Schema.String.check(Schema.isMaxLength(80)).annotate({
      description:
        'One-line plain text, no Markdown, 35 characters or fewer (cuts off around 36; max 80). Empty clears the line. Name the task or outcome, not workers or counts. Examples: "Investigating login timeout", "Login fix ready, testing it", "OK to print the new bracket?".',
    }),
  }),
  success: Schema.Struct({ message: Schema.String }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    SecureRandom.SecureRandom,
  ],
})
  .annotate(Tool.Title, "Update sidebar status")
  // Like `message_user`, it changes nothing but what the user reads.
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.captainsOnly)
  .annotate(Tool.Meta, { "anthropic/alwaysLoad": true });

const LinkedMentionNextTool = Tool.make(LINKED_MENTION_TOOL_NAME, {
  description:
    "Collect the next notification that a thread here has for the user of the linked environment it works for, and say what became of the last one.",
  parameters: LinkedMentionRequest,
  success: LinkedMentionAnswer,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    LinkedMentions.LinkedMentions,
  ],
})
  .annotate(Tool.Title, "Collect a notification for a linked environment")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  // T3 Code itself calls this over a link; nothing else is offered it.
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.linkedCallersOnly);

export const MessageToolkit = Toolkit.make(
  LinkedMentionNextTool,
  SendToUserTool,
  MessageUserTool,
  UserStatusUpdateTool,
);
