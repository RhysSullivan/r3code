import { NonNegativeInt, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
} from "@t3tools/contracts/orchestratorMcp";
import {
  TopicProjectCreateRequest,
  TopicProjectDeleteResult,
  TopicProjectDetail,
  TopicProjectDoc,
  TopicProjectDocDeleteResult,
  TopicProjectDocWriteRequest,
  TopicProjectDocWriteResult,
  TopicProjectMemoryWriteRequest,
  TopicProjectSearchHit,
  TopicProjectSearchRequest,
  TopicProjectSlug,
  TopicProjectUpdateRequest,
} from "@t3tools/contracts/topicProject";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as TopicProjectStore from "../../../topicProjects/TopicProjectStore.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    TopicProjectStore.TopicProjectStore,
    FileSystem.FileSystem,
    Path.Path,
  ],
};

const environmentId = OrchestratorMcpEnvironmentTarget;
const inProject = { environmentId, slug: TopicProjectSlug };
const memoryGeneralEnabled = Schema.optionalKey(
  Schema.Boolean.annotate({
    description: "False keeps the project apart from memory outside it.",
  }),
);

/** Users see it in place of a folder and cannot set it, so agents have to. */
const icon = Schema.String.check(Schema.isMaxLength(4_096)).annotate({
  description:
    "The name of the Lucide icon beside its name, such as `gamepad-2`, or a logo file's absolute path there: a one-color SVG, else a square PNG. Only agents can set it.",
});

/** Which projects a project shows under. Its state is the same wherever it shows. */
const nesting = {
  showUnder: Schema.optionalKey(
    Schema.Array(TopicProjectSlug).annotate({
      description: "Also show it, with all its work, under these projects.",
    }),
  ),
  hideFrom: Schema.optionalKey(
    Schema.Array(TopicProjectSlug).annotate({
      description: "Stop showing it under these. With `showUnder` this moves it.",
    }),
  ),
  showsEverything: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "True: every project under no other shows under this one, new ones too, except those with `hideFrom` this one.",
    }),
  ),
};

const detail = TopicProjectDetail.fields;
export const ClaudeProjectListItem = Schema.Struct({
  slug: detail.slug,
  name: detail.name,
  summary: detail.summary,
  /** Absent: it shows a folder. */
  icon: detail.icon,
  memoryGeneralEnabled: detail.memoryGeneralEnabled,
  coordinatorThreadId: detail.coordinatorThreadId,
  threadIds: detail.threadIds,
  /** The projects it shows under. Absent when there are none. */
  under: Schema.optionalKey(Schema.Array(TopicProjectSlug)),
  showsEverything: Schema.optionalKey(Schema.Literal(true)),
  kbStats: detail.kbStats,
});
const Versions = {
  instructionsSha256: detail.instructionsSha256,
  memorySha256: detail.memorySha256,
};
export const ClaudeProjectDetail = Schema.Struct({
  ...ClaudeProjectListItem.fields,
  ...Versions,
  instructions: detail.instructions,
  memory: detail.memory,
  docs: detail.docs,
});

const ListTool = Tool.make("t3_claude_project_list", {
  ...shared,
  description:
    "List Claude Projects: named groups of chats sharing instructions, memory and files. Repository folders are `t3_project_*` instead.",
  parameters: Schema.Struct({ environmentId }),
  success: Schema.Struct({ projects: Schema.Array(ClaudeProjectListItem) }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const GetTool = Tool.make("t3_claude_project_get", {
  ...shared,
  description: "Read one Claude Project: instructions, memory, file list, capacity and chats.",
  parameters: Schema.Struct(inProject),
  success: ClaudeProjectDetail,
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const CreateTool = Tool.make("t3_claude_project_create", {
  ...shared,
  description:
    "Create a Claude Project. Always pick an `icon` that fits it. To turn this chat into a project, set `includeThisThread`: it becomes the project's coordinator, its main chat. The coordinator becomes a captain, which runs all work in other threads, as soon as its current turn ends, so finish this turn normally. Chats added here leave any project they were in.",
  parameters: Schema.Struct({
    environmentId,
    name: TopicProjectCreateRequest.fields.name,
    summary: TopicProjectCreateRequest.fields.summary,
    icon: Schema.optionalKey(icon),
    instructions: TopicProjectCreateRequest.fields.instructions,
    memory: Schema.optionalKey(TopicProjectMemoryWriteRequest.fields.content),
    memoryGeneralEnabled,
    threadIds: Schema.optionalKey(Schema.Array(ThreadId)),
    includeThisThread: Schema.optionalKey(Schema.Boolean),
    coordinatorThreadId: Schema.optionalKey(
      ThreadId.annotate({ description: "Another chat to coordinate instead of this one." }),
    ),
    captain: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "False keeps the coordinator an ordinary chat that works itself.",
      }),
    ),
  }),
  success: ClaudeProjectDetail,
}).annotate(Tool.Destructive, false);

const UpdateTool = Tool.make("t3_claude_project_update", {
  ...shared,
  description:
    "Update a Claude Project's name, summary, icon, coordinator, instructions, memory, or what it shows under (only when the user asks). Omitted fields stay. `instructions` and `memory` replace the whole text, so read it with `t3_claude_project_get` first.",
  parameters: Schema.Struct({
    ...inProject,
    name: TopicProjectUpdateRequest.fields.name,
    summary: TopicProjectUpdateRequest.fields.summary,
    icon: Schema.optionalKey(Schema.NullOr(icon)),
    coordinatorThreadId: Schema.optionalKey(
      Schema.NullOr(ThreadId).annotate({
        description: "The project's main chat, moved into it if needed. Null: none.",
      }),
    ),
    memoryGeneralEnabled,
    ...nesting,
    instructions: TopicProjectCreateRequest.fields.instructions,
    memory: Schema.optionalKey(TopicProjectMemoryWriteRequest.fields.content),
    expectedSha256: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "Refuse if the text changed since this sha256 was read. Only with one of `instructions` or `memory`.",
      }),
    ),
  }),
  success: Schema.Struct({ ...ClaudeProjectListItem.fields, ...Versions }),
}).annotate(Tool.Destructive, true);

const DeleteTool = Tool.make("t3_claude_project_delete", {
  ...shared,
  description:
    "Delete a Claude Project, with its instructions, memory and files, to the trash folder. Its chats stay.",
  parameters: Schema.Struct(inProject),
  success: TopicProjectDeleteResult,
}).annotate(Tool.Destructive, true);

const SetThreadTool = Tool.make("t3_claude_project_set_thread", {
  ...shared,
  description:
    "Move a chat into a Claude Project and out of any other, or with `slug: null` out of every project. It gets the project's context from its next turn. New chat in a project: `t3_thread_launch` without `message`, this, then `t3_thread_send`.",
  parameters: Schema.Struct({
    environmentId,
    slug: Schema.NullOr(TopicProjectSlug),
    threadId: Schema.optionalKey(ThreadId.annotate({ description: "Default: this chat." })),
  }),
  success: Schema.Struct({
    threadId: ThreadId,
    slug: Schema.NullOr(TopicProjectSlug),
    /** Projects the thread left. */
    removedFrom: Schema.Array(TopicProjectSlug),
  }),
})
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const ReadFileTool = Tool.make("t3_claude_project_read_file", {
  ...shared,
  description: "Read a Claude Project's text file. Long files come in pages: pass `nextOffset`.",
  parameters: Schema.Struct({
    ...inProject,
    fileName: Schema.String,
    offset: Schema.optionalKey(NonNegativeInt),
  }),
  success: Schema.Struct({
    ...TopicProjectDoc.fields,
    content: Schema.String,
    nextOffset: Schema.NullOr(NonNegativeInt),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const WriteFileTool = Tool.make("t3_claude_project_write_file", {
  ...shared,
  description: "Add a text file to a Claude Project, or replace the one with that name.",
  parameters: Schema.Struct({ ...inProject, ...TopicProjectDocWriteRequest.fields }),
  success: TopicProjectDocWriteResult,
}).annotate(Tool.Destructive, true);

const DeleteFileTool = Tool.make("t3_claude_project_delete_file", {
  ...shared,
  description: "Delete a file from a Claude Project for good.",
  parameters: Schema.Struct({ ...inProject, fileName: Schema.String }),
  success: TopicProjectDocDeleteResult,
}).annotate(Tool.Destructive, true);

const SearchTool = Tool.make("t3_claude_project_search", {
  ...shared,
  description: "Search the files in a Claude Project. Returns the best snippet of each match.",
  parameters: Schema.Struct({ ...inProject, ...TopicProjectSearchRequest.fields }),
  success: Schema.Struct({ results: Schema.Array(TopicProjectSearchHit) }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

/** A worker's project is where the thread it works for is. */
const atHome = <T extends Tool.Any>(tool: T): T =>
  tool.annotate(McpInvocationContext.ActsAtHome, true) as T;

export const ClaudeProjectToolkit = Toolkit.make(
  atHome(ListTool),
  atHome(GetTool),
  atHome(CreateTool),
  atHome(UpdateTool),
  atHome(DeleteTool),
  atHome(SetThreadTool),
  atHome(ReadFileTool),
  atHome(WriteFileTool),
  atHome(DeleteFileTool),
  atHome(SearchTool),
);
