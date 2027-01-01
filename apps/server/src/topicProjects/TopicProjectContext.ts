import { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type TopicProjectDoc,
  type TopicProjectInvalidError,
  type TopicProjectNotFoundError,
  TOPIC_PROJECT_SEARCH_THRESHOLD_TOKENS,
} from "@t3tools/contracts/topicProject";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import { MESSAGE_USER_TOOL_NAME } from "@t3tools/shared/toolOutput";
import { RESPONSIBILITIES_UPDATE_TOOL } from "../orchestration-v2/captain.ts";
import type { ProjectionStoreV2Error } from "../orchestration-v2/ProjectionStore.ts";
import {
  describeForCaptain,
  describeOpenEntries,
  type ThreadReads,
} from "./TopicProjectResponsibilities.ts";
import { forgetTold } from "./responsibilities.ts";
import { describeWorkDone } from "./workDone.ts";
import { readOverview, type TopicProjectOverview } from "./topicProjectOverview.ts";
import * as TopicProjectStore from "./TopicProjectStore.ts";
import * as LinkedGroupNotice from "../agentGroups/LinkedGroupNotice.ts";
import type { LinkedHome } from "../agentGroups/LinkedGroupNotice.ts";
import * as AgentGroupStore from "../agentGroups/AgentGroupStore.ts";
import * as ChatNotificationStore from "./ChatNotificationStore.ts";
import { owedNotice } from "./owedNotice.ts";

const MAX_INSTRUCTIONS_CHARS = 32_000;
const MAX_MEMORY_CHARS = 12_000;
const MAX_LISTED_FILES = 100;

const TopicProjectRole = Schema.Literals(["captain", "coordinator", "worker", "member"]);
/**
 * A worker is run by one of the project's threads rather than assigned to it. A captain already has
 * its own brief on how to coordinate, so it only hears what it does for the project itself.
 */
export type TopicProjectRole = typeof TopicProjectRole.Type;

/** A captain has its own version in its brief. */
const START_NOW =
  "Start now, and do independent parts side by side. Put nothing off to a later date unless the user said so or something concrete blocks it; then name the blocker and the hour it ends. If a step can be undone, do it and watch it. This lifts no guard: spending, deleting data, steps that cannot be undone, live customers, and the user's own limits need what they needed before.";

const ROLE_GUIDANCE: Record<TopicProjectRole, ReadonlyArray<string>> = {
  captain: [
    "You are the captain of this project and own its shared instructions, memory, and files. Keeping them current is the one kind of work you do yourself: use the `t3_claude_project_*` tools, not a thread. Threads you run inherit them automatically, so do not repeat them in tasks. The user sees its icon beside its name and cannot set one, so once you know what the project is for, give it a fitting `icon` if it has none. Never rename the project unless the user asks, or T3 Code told you its name is only a placeholder.",
    `A finished result is a mention once the user can use it. You send it, not the thread that made it, in the turn in which its report comes. Send it once, with \`${MESSAGE_USER_TOOL_NAME}\` and \`"mention": {"title": "One hotel picked for your Lisbon trip"}\`. That one message is both your chat message and the entry in their Notifications, which they skim across projects. The title is all they see there, so it has to say it alone. Write it as a considerate assistant would text a friend, in under 80 words: what is different for them now, one concrete result, and a before and an after side by side. Claim only what was seen instead of closing with what was not tested, and say if a part does not work for them. Like this: "From your next trip, one agent compares the hotels and sends you a single pick. In a small test you got one message instead of five. ![Before](/path) ![After](/path) You can open the pick to see the others." The pictures share a line. No headings and no lists: two things are two messages. Use a short muted clip for motion, a photo of what was bought or made, and \`visual\` for a chart. With nothing worth showing, send text alone, never a stand-in. Leave out ids, commits, thread names and status words, and never include customer data, secrets, private addresses or undisclosed security details, in words or in pictures. It does not cover tests, refactors or housekeeping, unless they were merged: a merge gets one plain line with its link. Roll small related changes into one. To say that something is live, a thread must have seen it, and you say what it saw: \`"mention": {"title": "…", "proof": {"seen": "Opened the shop on the live site and saw the green button"}}\`. When it changes, breaks or is undone, say so plainly in a new message with the \`id\` T3 Code gave the first one, like \`w3\`, and \`"problem": true\` for the last two; anything new has none. One they settled is dealt with. Bring it back with its \`id\` only for something new they must do or decide, or when what you told them works has broken, with a title that says what is new.`,
    'An answer to what they just wrote and a small thing they just asked you to do are ordinary messages without `mention`: they reach their Notifications by themselves, as replies. In a turn they did not start, send a mention or nothing, unless you still owe them an answer. A problem is a mention only when something went wrong and affects them, or a deadline is close enough to miss, not when you can fix it before it matters to them: `"mention": {"title": "…", "problem": true}`. Say what happened, what it means for them, and what they must do, or that there is nothing to do. One problem is one entry: send again with its `id` once it is fixed or clearly worse, never for another try.',
    `Nothing the user asks for may get lost. They see this project's list of responsibilities in the sidebar, each with its status and what is handling it, instead of threads; you keep it with \`${RESPONSIBILITIES_UPDATE_TOOL}\`. Each message from the user ends with its ref. After you answer, and before the turn ends, account for every one: \`add\` an entry for each separate thing they ask for, link the message to the entry it is about, or put it in \`noAction\`. Pass \`responsibilityId\` to \`delegate_task\` so the entry shows that thread, and add threads you reuse to the entry yourself. If an entry clearly touches another project, or the user says so, show it there with \`alsoIn\`; most touch only this one. Their Notifications are the only place that says something waits for them, so whatever you need from them is a mention: a question, or something only they can do, such as signing in, with its entry in \`responsibilities\`. Add \`"wait": true\` when you can go no further, and end your turn: their reply wakes you, and so does settling it, which approves nothing. Meanwhile the entry stays \`in_progress\`, and its note says what it waits for. When they put something off, set \`snoozeUntil\`: the entry waits out of their way and comes back by itself. Keep status and note true as threads report. A finished thread does not finish an entry: use \`built\` until the user can use the result, then \`done\`. Never mention the list's upkeep, refs, or ids to them.`,
  ],
  coordinator: [
    "You are the main coordinator chat for this project. Keep this conversation focused on talking with the user, steering, and decisions. Delegate substantive research, coding, builds, or verification to parallel background threads via delegate_task (delegated threads automatically inherit this project's instructions, memory, and files). Use t3_claude_project_* (via tool_search) to keep this project's instructions, memory, and files up to date.",
    START_NOW,
  ],
  worker: [
    "This thread is a worker thread for the project above. Follow its instructions, memory, and files.",
    "Bring proof the user can judge at a glance. If your work changes something they can see, take a picture before you change it and one after, of the same view at the same size, or a muted clip of a few seconds if it is about motion. If you bought or made something, get a picture of the real item. Give their absolute paths in your result, and say what you saw running that shows the user has it now. Nothing private may show in them.",
    "Assume it can be done. When a tool or library falls short, fix it, fork it privately, or go another way. Test what you would otherwise list as untested. Leave open only what failed, with evidence.",
    START_NOW,
    "Mention the user, with `send_to_user` and `mention`, only when they must do something in this very thread: sign in, approve, give a secret, or settle a question or blocker that only they can. If they write here, answer what they wrote with `send_to_user` without `mention`, once and in full, also if the result comes in a later turn: T3 Code brings that to their Notifications by itself, and your final message is for the agent, not for them. A yes, a sign-in, or a secret they gave needs no answer unless something goes wrong with it. Say in your report what you answered them, and what they still wait for. Everything else they should hear, such as a result they can use now, a merge or push to a default branch, or something that went wrong for them, goes at the top of your final message, ready to send: a title, under 80 words, pictures, the link, and what you saw as proof. The agent that gave you the task sends it or passes it on, and nobody else tells them. If a thread you started gives you such a message, check it and put it into yours. If something went wrong for them and is urgent, message that agent at once, or, if you cannot, end your turn with it and name what is left to do. What is missing in your task is for the agent that gave it to you, not for the user: go on with the best assumption and name it in your report, and ask that agent only if you cannot go on without the answer. A decision, an approval, a sign-in, or a secret stays the user's.",
    "Your final message reaches the agent that gave you the task by itself and wakes it, so it needs no `t3_thread_send` with the same news. Message that agent while you work when it can use something now: a question, a problem, or a finished part. The rest goes into the final message.",
  ],
  member: [],
};

/** What a provider session last received, so later turns send only what changed. */
const Receipt = Schema.Struct({
  slug: Schema.String,
  nativeThreadId: Schema.NullOr(Schema.String),
  runId: RunId,
  role: Schema.optionalKey(TopicProjectRole),
  /** What a captain was told to do for its project. Absent in receipts from before it was kept. */
  guidance: Schema.optionalKey(Schema.String),
  deliveredAt: Schema.Number,
  instructions: Schema.String,
  memory: Schema.String,
  knowledge: Schema.String,
  /** The version of each file it holds in full. Absent when it only has their names. */
  docs: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  /** Absent in receipts from before projects kept a list, and in chats that do not keep it. */
  responsibilities: Schema.optionalKey(Schema.String),
  /** The open entries it knows, in the user's order. */
  entries: Schema.optionalKey(
    Schema.Array(Schema.Struct({ id: Schema.String, version: Schema.String })),
  ),
  /** What it was told of its notifications. */
  workDone: Schema.optionalKey(Schema.String),
  /** The version of each line about other projects. */
  overview: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
});
export type TopicProjectContextReceipt = typeof Receipt.Type;
const ReceiptJson = Schema.fromJsonString(Receipt);
const decodeReceipt = Schema.decodeUnknownEffect(ReceiptJson);
const encodeReceipt = Schema.encodeEffect(ReceiptJson);

type ReadableProject = Pick<
  TopicProjectStore.TopicProjectRecord,
  "slug" | "name" | "directory" | "memoryGeneralEnabled"
>;

export interface TopicProjectContextSections {
  readonly instructions?: string;
  readonly memory?: string;
  /** Only the captain's. It keeps the list. */
  readonly responsibilities?: string;
  /** Only a captain's too: the projects under its own, and what else shows there. */
  readonly overview?: string;
  readonly knowledge?:
    | {
        readonly mode: "full";
        readonly docs: ReadonlyArray<{ readonly fileName: string; readonly content: string }>;
        /** Set when the session holds the other files: `docs` has only what is new or different. */
        readonly gone?: ReadonlyArray<string>;
      }
    | {
        readonly mode: "search";
        readonly fileNames: ReadonlyArray<string>;
        /** Folders under the project that hold those files. */
        readonly folders: ReadonlyArray<string>;
      };
}

const escapeAttribute = (value: string) =>
  value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");

// A pasted document must not be able to close its own block and speak as the project.
const contain = (text: string) =>
  text.replace(/<(?=\/?(?:claude_project|project_\w+|document)\b)/giu, "&lt;").trim();

const clip = (text: string, limit: number, file: string) =>
  text.length <= limit
    ? contain(text) || "None."
    : `${contain(text.slice(0, limit).toWellFormed())}\n[Cut here. Read the rest in ${file}.]`;

const listFiles = (names: ReadonlyArray<string>) =>
  [
    ...names.slice(0, MAX_LISTED_FILES).map((name) => `- ${contain(name)}`),
    ...(names.length > MAX_LISTED_FILES ? [`- and ${names.length - MAX_LISTED_FILES} more`] : []),
  ].join("\n");

/**
 * @public
 * Stable text first and nothing that varies by turn, so a provider can reuse its prompt cache.
 */
export function buildTopicProjectContextBlock(
  project: ReadableProject,
  sections: TopicProjectContextSections,
  options: {
    readonly role?: TopicProjectRole;
    readonly update?: boolean;
    /** An update of T3 Code changed what this role is told. */
    readonly guidanceChanged?: boolean;
    readonly replaces?: string;
  } = {},
): string {
  const { instructions, memory, knowledge } = sections;
  const fileAt = (name: string) => `${project.directory}/${name}`;
  const parts = [
    options.update === true
      ? "These parts of this thread's project changed. They replace the earlier versions; the rest still applies."
      : "Standing context for the project this thread belongs to, added by T3 Code. The user's messages take precedence. Do not comment on receiving it.",
    ...(options.update === true && options.guidanceChanged !== true
      ? []
      : ROLE_GUIDANCE[options.role ?? "member"]),
  ];
  if (options.replaces !== undefined) {
    parts.push(
      `This thread moved here from the project ${JSON.stringify(options.replaces)}. Disregard that project's context.`,
    );
  }
  if (instructions !== undefined) {
    parts.push(
      `<project_instructions>\n${clip(instructions, MAX_INSTRUCTIONS_CHARS, fileAt("PROJECT.md"))}\n</project_instructions>`,
    );
  }
  if (memory !== undefined) {
    parts.push(
      [
        "<project_memory>",
        clip(memory, MAX_MEMORY_CHARS, fileAt("MEMORY.md")),
        ...(project.memoryGeneralEnabled
          ? []
          : [
              "This project's memory is kept separate: do not bring in memory from outside it, or save what you learn here anywhere else.",
            ]),
        "</project_memory>",
      ].join("\n"),
    );
  }
  if (knowledge?.mode === "full") {
    parts.push(
      [
        `<project_knowledge mode="${knowledge.gone === undefined ? "full" : "changes"}">`,
        ...(knowledge.gone !== undefined
          ? [
              "Only files that are new or different are here. The others still apply as you have them.",
            ]
          : knowledge.docs.length === 0
            ? ["No files."]
            : []),
        ...knowledge.docs.map(
          (doc) =>
            `<document name="${escapeAttribute(doc.fileName)}">\n${contain(doc.content)}\n</document>`,
        ),
        ...(knowledge.gone === undefined || knowledge.gone.length === 0
          ? []
          : [`No longer in the project:\n${listFiles(knowledge.gone)}`]),
        "</project_knowledge>",
      ].join("\n"),
    );
  } else if (knowledge !== undefined) {
    parts.push(
      [
        '<project_knowledge mode="search">',
        `The project's files are too large to include. Before you answer from general knowledge, search ${knowledge.folders.map((folder) => `\`${contain(fileAt(folder))}\``).join(" and ")} for what the request needs, then read only the matching parts.`,
        listFiles(knowledge.fileNames),
        "</project_knowledge>",
      ].join("\n"),
    );
  }
  if (sections.responsibilities !== undefined) {
    parts.push(
      `<project_responsibilities>\n${contain(sections.responsibilities)}\n</project_responsibilities>`,
    );
  }
  if (sections.overview !== undefined) {
    parts.push(`<project_overview>\n${contain(sections.overview)}\n</project_overview>`);
  }
  return [
    `<claude_project name="${escapeAttribute(project.name)}" slug="${project.slug}" folder="${escapeAttribute(project.directory)}"${options.update === true ? ' update="true"' : ""}>`,
    ...parts,
    "</claude_project>",
  ].join("\n\n");
}

export interface PreparedTopicProjectContext {
  /** Empty when the thread has no project, or its session already has the current version. */
  readonly text: string;
  /** Records that the provider accepted the text in this session. */
  readonly delivered: (input: {
    readonly runId: RunId;
    readonly nativeThreadId: string | undefined;
  }) => Effect.Effect<void>;
}

export const NOTHING: PreparedTopicProjectContext = { text: "", delivered: () => Effect.void };

export class TopicProjectContext extends Context.Service<
  TopicProjectContext,
  {
    /** Never fails: a turn is worth more than its project context. */
    readonly prepare: (input: {
      readonly threadId: ThreadId;
      readonly isCaptain?: boolean;
      /** Whether the user began this turn, or T3 Code for what they wrote. */
      readonly isForUser?: boolean;
      readonly threads: ThreadReads<ProjectionStoreV2Error>;
      /** The threads that run this one, nearest first. */
      readonly ancestorThreadIds?: ReadonlyArray<ThreadId>;
      /** The thread in a linked environment that this one works for, whose group chats it uses. */
      readonly home?: LinkedHome | undefined;
      readonly nativeThreadId: string | undefined;
      readonly modelContextWindow?: number | undefined;
      /** Whether the session still holds the prompt this receipt describes. */
      readonly stillHeld: (receipt: TopicProjectContextReceipt) => Effect.Effect<boolean>;
    }) => Effect.Effect<PreparedTopicProjectContext>;
  }
>()("t3/topicProjects/TopicProjectContext") {}

/** What of the overview the session does not have yet, or undefined when that is nothing. */
function overviewNews(
  lines: TopicProjectOverview,
  versions: Readonly<Record<string, string>>,
  held: Readonly<Record<string, string>> = {},
): string | undefined {
  const changed = [...lines].flatMap(([key, line]) => (held[key] === versions[key] ? [] : [line]));
  const gone = Object.keys(held).flatMap((key) =>
    lines.has(key) || key.startsWith("about:") ? [] : [`\`${key.slice(key.indexOf(":") + 1)}\``],
  );
  if (changed.length + gone.length === 0) return undefined;
  return [
    ...(Object.keys(held).length === 0
      ? []
      : ["Changed since you last heard. What is not named here still holds."]),
    ...changed,
    ...(gone.length === 0 ? [] : [`- No longer shown here: ${gone.join(", ")}`]),
  ].join("\n");
}

const docVersion = (doc: TopicProjectDoc) => `${doc.sizeBytes}:${doc.updatedAt}`;

const fingerprint = (docs: ReadonlyArray<TopicProjectDoc>, contents: boolean) =>
  docs.map((doc) => (contents ? `${doc.id}:${docVersion(doc)}` : doc.id)).join("\n");

const shortVersion = (text: string) => TopicProjectStore.topicProjectSha256(text).slice(0, 12);

/** @public */
export const make = Effect.gen(function* () {
  const store = yield* TopicProjectStore.TopicProjectStore;
  const agentGroups = yield* AgentGroupStore.AgentGroupStore;
  const chats = yield* ChatNotificationStore.ChatNotificationStore;
  const linkedGroupNotice = yield* LinkedGroupNotice.make;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  // Session state for this server, so it stays out of the shared project folders.
  const receiptPath = (threadId: ThreadId) =>
    path.join(
      stateDir,
      "topic-project-context",
      `${TopicProjectStore.topicProjectSha256(threadId).slice(0, 32)}.json`,
    );

  const readReceipt = (threadId: ThreadId) =>
    fs.readFileString(receiptPath(threadId)).pipe(
      Effect.flatMap(decodeReceipt),
      // Without a readable receipt the session gets the full context again.
      Effect.option,
      Effect.map(Option.getOrUndefined),
    );

  const writeReceipt = (threadId: ThreadId, receipt: TopicProjectContextReceipt) =>
    encodeReceipt(receipt).pipe(
      Effect.flatMap((contents) =>
        writeFileStringAtomically({ filePath: receiptPath(threadId), contents }),
      ),
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.catch((cause: PlatformError.PlatformError | Schema.SchemaError) =>
        Effect.logWarning("Failed to record delivered project context", { threadId, cause }),
      ),
    );

  const prepareForProject = Effect.fn("TopicProjectContext.prepareForProject")(function* (
    input: Parameters<TopicProjectContext["Service"]["prepare"]>[0],
    record: TopicProjectStore.TopicProjectRecord,
    role: TopicProjectRole,
  ): Effect.fn.Return<
    PreparedTopicProjectContext,
    | TopicProjectStore.TopicProjectStorageError
    | TopicProjectNotFoundError
    | TopicProjectInvalidError
  > {
    const project = yield* store.get(record.slug);
    const inlineLimit = Math.min(
      TOPIC_PROJECT_SEARCH_THRESHOLD_TOKENS,
      // A small model keeps most of its window for the work.
      (input.modelContextWindow ?? Infinity) / 4,
    );
    const files = [...project.docs, ...project.reports];
    const useSearch = project.kbStats.useSearch || project.kbStats.knowledgeTokens > inlineLimit;
    const versions = {
      instructions: project.instructionsSha256,
      memory: TopicProjectStore.topicProjectSha256(
        `${project.memorySha256}\n${project.memoryGeneralEnabled}`,
      ),
      knowledge: TopicProjectStore.topicProjectSha256(
        `${useSearch ? "search" : "full"}\n${fingerprint(files, !useSearch)}`,
      ),
    };

    const keepsList = role === "captain" && record.coordinatorThreadId === input.threadId;
    const list = keepsList
      ? yield* store.responsibilities(record.slug).pipe(
          Effect.flatMap((state) =>
            Effect.map(
              Effect.all([
                describeForCaptain(input.threads, input.threadId, state),
                Effect.map(store.workDone(record.slug), describeWorkDone),
              ]),
              ([{ entries, notes }, workDone]) => ({
                entries,
                notes,
                workDone,
                told: new Set(state.untold.map(({ id }) => id)),
              }),
            ),
          ),
          // The rest of the project is worth having without it.
          Effect.catch((cause) =>
            Effect.logWarning("Could not read a project's responsibilities", {
              slug: record.slug,
              cause,
            }).pipe(Effect.as(undefined)),
          ),
        )
      : undefined;
    const listVersion =
      list &&
      TopicProjectStore.topicProjectSha256(
        [describeOpenEntries(list.entries, shortVersion), ...list.notes, list.workDone].join(
          "\n\n",
        ),
      );
    const overview = keepsList
      ? yield* readOverview(record.slug).pipe(
          Effect.provideService(TopicProjectStore.TopicProjectStore, store),
          Effect.catch((cause) =>
            Effect.logWarning("Could not read the projects under a project", {
              slug: record.slug,
              cause,
            }).pipe(Effect.as(undefined)),
          ),
        )
      : undefined;
    const overviewVersions =
      overview && Object.fromEntries([...overview].map(([key, line]) => [key, shortVersion(line)]));

    const receipt = yield* readReceipt(input.threadId);
    const held =
      receipt !== undefined &&
      receipt.slug === record.slug &&
      receipt.nativeThreadId !== null &&
      receipt.nativeThreadId === input.nativeThreadId &&
      // Updates carry no role guidance, so a promoted chat starts over with the whole block.
      (role === "worker" || role === "member" || receipt.role === role) &&
      (yield* input.stillHeld(receipt))
        ? receipt
        : undefined;
    const changed = (section: keyof typeof versions) => held?.[section] !== versions[section];
    const listChanged = listVersion !== undefined && held?.responsibilities !== listVersion;
    const overviewText =
      overview && overviewVersions && overviewNews(overview, overviewVersions, held?.overview);
    // A captain's chat outlives many versions of T3 Code. Other chats keep what they began with.
    const guidance =
      role === "captain"
        ? TopicProjectStore.topicProjectSha256(ROLE_GUIDANCE.captain.join("\n"))
        : undefined;
    const guidanceChanged = guidance !== undefined && held?.guidance !== guidance;
    if (
      !changed("instructions") &&
      !changed("memory") &&
      !changed("knowledge") &&
      !listChanged &&
      overviewText === undefined &&
      !guidanceChanged
    ) {
      return NOTHING;
    }

    const heldDocs = useSearch ? undefined : held?.docs;
    // A session is told that a part is empty only when it already holds an older version.
    const worthSending = (hasContent: boolean) => hasContent || held !== undefined;
    const sections: TopicProjectContextSections = {
      ...(changed("instructions") && worthSending(project.instructions.trim() !== "")
        ? { instructions: project.instructions }
        : {}),
      ...(changed("memory") &&
      worthSending(project.memory.trim() !== "" || !project.memoryGeneralEnabled)
        ? { memory: project.memory }
        : {}),
      ...(list !== undefined && listChanged
        ? {
            responsibilities: [
              describeOpenEntries(list.entries, shortVersion, held?.entries),
              ...list.notes,
              held?.workDone === shortVersion(list.workDone) ? "" : list.workDone,
            ]
              .filter(Boolean)
              .join("\n\n"),
          }
        : {}),
      ...(overviewText === undefined ? {} : { overview: overviewText }),
      ...(changed("knowledge") && worthSending(files.length > 0)
        ? {
            knowledge: useSearch
              ? {
                  mode: "search" as const,
                  fileNames: files.map((file) => file.fileName),
                  folders: [
                    "knowledge",
                    // Files the older project tools saved stay in their own folder.
                    ...(project.reports.length > 0 ? ["reports"] : []),
                  ],
                }
              : {
                  mode: "full" as const,
                  ...(heldDocs === undefined
                    ? {}
                    : {
                        gone: Object.keys(heldDocs).filter(
                          (id) => !files.some((file) => file.id === id),
                        ),
                      }),
                  docs: yield* Effect.forEach(
                    files.filter((file) => heldDocs?.[file.id] !== docVersion(file)),
                    (doc) =>
                      Effect.map(
                        store.readDoc(record.slug, doc.kind, doc.fileName),
                        ({ content }) => ({
                          fileName: doc.fileName,
                          // Files can be dropped into the folder by hand, so not all are text.
                          content: content.includes("\0") ? "[Not a text file.]" : content,
                        }),
                      ),
                  ),
                },
          }
        : {}),
    };
    return {
      text: buildTopicProjectContextBlock(record, sections, {
        role,
        update: held !== undefined,
        guidanceChanged,
        ...(receipt !== undefined &&
        receipt.slug !== record.slug &&
        receipt.nativeThreadId === input.nativeThreadId
          ? { replaces: receipt.slug }
          : {}),
      }),
      delivered: ({ runId, nativeThreadId }) =>
        Clock.currentTimeMillis.pipe(
          Effect.flatMap((deliveredAt) =>
            writeReceipt(input.threadId, {
              slug: record.slug,
              nativeThreadId: nativeThreadId ?? null,
              runId,
              role,
              ...(guidance === undefined ? {} : { guidance }),
              deliveredAt,
              ...versions,
              ...(useSearch
                ? {}
                : { docs: Object.fromEntries(files.map((file) => [file.id, docVersion(file)])) }),
              ...(list === undefined || listVersion === undefined
                ? {}
                : {
                    responsibilities: listVersion,
                    entries: list.entries.map(({ id, text }) => ({
                      id,
                      version: shortVersion(text),
                    })),
                    workDone: shortVersion(list.workDone),
                  }),
              ...(overviewVersions === undefined ? {} : { overview: overviewVersions }),
            }),
          ),
          Effect.andThen(
            list === undefined || list.told.size === 0
              ? Effect.void
              : store
                  .changeResponsibilities(record.slug, (state) =>
                    Effect.succeed([forgetTold(state, list.told), undefined] as const),
                  )
                  .pipe(
                    // Telling the captain twice is better than failing a turn that has begun.
                    Effect.catch((cause) =>
                      Effect.logWarning("Could not record what a captain was told", {
                        slug: record.slug,
                        cause,
                      }),
                    ),
                  ),
          ),
        ),
    };
  });

  const prepare: TopicProjectContext["Service"]["prepare"] = Effect.fn(
    "TopicProjectContext.prepare",
  )(
    function* (input) {
      const own = yield* store.findProjectForThread(input.threadId);
      if (Option.isSome(own)) {
        const role =
          input.isCaptain === true
            ? "captain"
            : own.value.coordinatorThreadId === input.threadId
              ? "coordinator"
              : "member";
        return yield* prepareForProject(input, own.value, role);
      }
      for (const ancestorThreadId of input.ancestorThreadIds ?? []) {
        const inherited = yield* store.findProjectForThread(ancestorThreadId);
        if (Option.isSome(inherited)) {
          return yield* prepareForProject(input, inherited.value, "worker");
        }
      }
      return NOTHING;
    },
    Effect.catch((error) =>
      Effect.logWarning("Starting the turn without its project context", error).pipe(
        Effect.as(NOTHING),
      ),
    ),
  );

  /** Any thread can be in an agent group, in a project or not. */
  const prepareWithGroups: typeof prepare = Effect.fn("TopicProjectContext.prepareWithGroups")(
    function* (input) {
      const project = yield* prepare(input);
      const notice =
        input.home === undefined
          ? yield* agentGroups.notice(input.threadId)
          : (yield* agentGroups.enabled)
            ? yield* linkedGroupNotice(input.threadId, input.home)
            : { text: "", delivered: Effect.void };
      const owed =
        input.isCaptain === true || input.isForUser !== false
          ? ""
          : yield* owedNotice(input.threads, input.threadId).pipe(
              Effect.provideService(TopicProjectStore.TopicProjectStore, store),
              Effect.provideService(ChatNotificationStore.ChatNotificationStore, chats),
              // The agent is asked for the answer once its work is over.
              Effect.catchCause((cause) =>
                Effect.logWarning("Starting the turn without what the user waits for", {
                  threadId: input.threadId,
                  cause,
                }).pipe(Effect.as("")),
              ),
            );
      if (notice.text === "" && owed === "") return project;
      return {
        text: [project.text, notice.text, owed].filter((text) => text !== "").join("\n\n"),
        delivered: (to) => Effect.andThen(project.delivered(to), notice.delivered),
      };
    },
  );

  return TopicProjectContext.of({ prepare: prepareWithGroups });
});

export const layer = Layer.effect(TopicProjectContext, make).pipe(
  Layer.provide(AgentGroupStore.layer),
  Layer.provide(ChatNotificationStore.layer),
);
