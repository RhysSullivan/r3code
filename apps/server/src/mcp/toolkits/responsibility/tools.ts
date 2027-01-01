import { ScheduledTaskId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
} from "@t3tools/contracts/orchestratorMcp";
import {
  NEEDED_USER,
  ResponsibilityId,
  ResponsibilityKind,
  ResponsibilityNote,
  ResponsibilityTitle,
} from "@t3tools/contracts/responsibility";
import { TopicProjectSlug } from "@t3tools/contracts/topicProject";
import { MESSAGE_USER_TOOL_NAME } from "@t3tools/shared/toolOutput";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import {
  RESPONSIBILITIES_LIST_TOOL,
  RESPONSIBILITIES_UPDATE_TOOL,
} from "../../../orchestration-v2/captain.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ScheduledTaskService from "../../../scheduledTasks/ScheduledTaskService.ts";
import * as TopicProjectStore from "../../../topicProjects/TopicProjectStore.ts";
import { RepairArguments } from "../../advertisedJsonSchema.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    TopicProjectStore.TopicProjectStore,
  ],
};
const updates = {
  ...shared,
  dependencies: [...shared.dependencies, ScheduledTaskService.ScheduledTaskService],
};

const MessageRef = Schema.String.check(Schema.isPattern(/^m[0-9a-f]{8}$/));
const MessageRefs = Schema.Array(MessageRef);

const changeable = {
  kind: Schema.optionalKey(
    ResponsibilityKind.annotate({
      description: "Default `task`. `recurring` or `ongoing` for a duty that does not end.",
    }),
  ),
  status: Schema.optionalKey(
    Schema.Literals(["not_started", "in_progress", "built", "done", "dropped"]).annotate({
      description:
        "`in_progress` also while it waits for the user: say so in `note`, and send what they must answer or do as a mention with `wait`. `built`: finished, but the user cannot use it yet. `done`: they can use the result now; a finished thread is not enough. `dropped`: only when they drop it.",
    }),
  ),
  note: Schema.optionalKey(
    ResponsibilityNote.annotate({
      description: "Where it stands, in one plain sentence for the user.",
    }),
  ),
  snoozeUntil: Schema.optionalKey(
    Schema.NullOr(Schema.String).annotate({
      description:
        "When the user puts it off: the time they want it back, like `2026-12-29T11:30:00-08:00`. Until then it waits quietly under Coming up, then returns by itself. Keep its status. `null` brings it back now.",
    }),
  ),
  threads: Schema.optionalKey(
    Schema.Array(ThreadId).annotate({ description: "Threads working on it, by id." }),
  ),
  schedules: Schema.optionalKey(
    Schema.Array(ScheduledTaskId).annotate({ description: "Schedules that see to it, by id." }),
  ),
  handledBy: Schema.optionalKey(
    Schema.Literals(["captain", "user"]).annotate({
      description: "You or the user, when no thread or schedule has it.",
    }),
  ),
  alsoIn: Schema.optionalKey(
    Schema.Array(TopicProjectSlug).annotate({
      description:
        "Slugs of other projects it clearly touches, to show it there too. It stays this project's. Replaces earlier ones.",
    }),
  ),
};

/**
 * What a captain means whose chat kept an older definition of the tool. Back then an entry could
 * wait for the user and hold the question.
 */
const repairListUpdate = (input: Readonly<Record<string, unknown>>) => {
  const asked: string[] = [];
  const repaired = (entries: unknown) =>
    Array.isArray(entries)
      ? entries.map((entry: unknown) => {
          if (!Predicate.isObject(entry)) return entry;
          const { question, ...rest } = entry as Readonly<Record<string, unknown>>;
          const waits = rest.status === NEEDED_USER || (question != null && question !== "");
          if (!waits) return question === undefined ? entry : rest;
          asked.push(String(rest.id ?? rest.title));
          return rest.status === undefined || rest.status === NEEDED_USER
            ? { ...rest, status: "in_progress" }
            : rest;
        })
      : entries;
  const { add, update } = input;
  const changed = {
    ...input,
    ...(add === undefined ? {} : { add: repaired(add) }),
    ...(update === undefined ? {} : { update: repaired(update) }),
  };
  if (asked.length === 0) {
    return JSON.stringify(changed) === JSON.stringify(input) ? undefined : changed;
  }
  return {
    ...changed,
    notice: `The list no longer has \`needs_you\` or \`question\`: ${asked.join(", ")} is \`in_progress\`. The user sees what waits for them only in their Notifications. If it is not there yet, send it with \`${MESSAGE_USER_TOOL_NAME}\` and \`"mention": {"title": "…", "wait": true, "responsibilities": ["r2"]}\`.`,
  };
};

const Line = Schema.Struct({
  responsibilities: Schema.Array(Schema.String),
  /** What is left to do about them, if anything. */
  note: Schema.optionalKey(Schema.String),
});

const UpdateTool = Tool.make(RESPONSIBILITIES_UPDATE_TOOL, {
  ...updates,
  description:
    "Keep the project's list of what the user counts on it for, which they see in the sidebar. One call can add and update several entries and account for several messages. One entry per separate ask: a message with two asks gets two, and a message about an existing entry is linked to it with `update`.",
  parameters: Schema.Struct({
    add: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          title: ResponsibilityTitle.annotate({
            description: "The outcome they want in a few plain words, without jargon.",
          }),
          messages: Schema.optionalKey(
            MessageRefs.annotate({ description: "Refs of the messages that ask for it." }),
          ),
          ...changeable,
        }),
      ),
    ),
    update: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          id: ResponsibilityId,
          title: Schema.optionalKey(ResponsibilityTitle),
          messages: Schema.optionalKey(
            MessageRefs.annotate({ description: "Refs of further messages about it." }),
          ),
          ...changeable,
          removeThreads: Schema.optionalKey(Schema.Array(ThreadId)),
        }),
      ),
    ),
    noAction: Schema.optionalKey(
      MessageRefs.annotate({
        description:
          "Refs of messages that need no entry: a comment, thanks, or a question you fully answered.",
      }),
    ),
    notice: Schema.optional(Schema.String).annotateKey({ internal: true }),
  }),
  success: Line,
})
  .annotate(Tool.Title, "Update the project's list")
  // Like `user_status_update`, it changes only what the user reads.
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.captainsOnly)
  .annotate(Tool.Meta, { "anthropic/alwaysLoad": true })
  .annotate(RepairArguments, repairListUpdate);

const ListTool = Tool.make(RESPONSIBILITIES_LIST_TOOL, {
  ...shared,
  description:
    "Read the project's list, or with `project` another one's. To fill it from older chat, when the user asks: page through `messages: true` from the oldest, then `add` what is still open and leave out what was finished, dropped or replaced.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    project: Schema.optionalKey(
      TopicProjectSlug.annotate({ description: "Default: the project of this chat." }),
    ),
    closed: Schema.optionalKey(
      Schema.Boolean.annotate({ description: "Include done and dropped entries." }),
    ),
    messages: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "Read what the user wrote in this chat instead, oldest first, with refs and the entries each is linked to.",
      }),
    ),
    after: Schema.optionalKey(
      MessageRef.annotate({ description: "With `messages`: continue after this ref." }),
    ),
  }),
  success: Schema.Struct({
    ...Line.fields,
    messages: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          ref: Schema.String,
          sentAt: Schema.String,
          text: Schema.String,
          linkedTo: Schema.Array(Schema.String),
        }),
      ),
    ),
    more: Schema.optionalKey(Schema.Boolean),
  }),
})
  .annotate(Tool.Title, "Read the project's list")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.captainsOnly);

export const ResponsibilityToolkit = Toolkit.make(UpdateTool, ListTool);
