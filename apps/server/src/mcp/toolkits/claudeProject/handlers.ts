import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type {
  TopicProjectConflictError,
  TopicProjectDetail,
  TopicProjectExistsError,
  TopicProjectInvalidError,
  TopicProjectNotFoundError,
  TopicProjectSummary,
  TopicProjectTooLargeError,
} from "@t3tools/contracts/topicProject";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as TopicProjectCoordinator from "../../../topicProjects/TopicProjectCoordinator.ts";
import {
  TOPIC_PROJECT_ICON_MAX_BYTES,
  type TopicProjectIconImage,
  topicProjectIconPng,
} from "../../../topicProjects/topicProjectIconPng.ts";
import { topicProjectIconSvg } from "../../../topicProjects/topicProjectIconSvg.ts";
import * as TopicProjectNesting from "../../../topicProjects/topicProjectNesting.ts";
import * as TopicProjectStore from "../../../topicProjects/TopicProjectStore.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import {
  assertTargetWithinLimits,
  type Caller,
  loadCaller,
  readCaller,
  threadNotFound,
  unavailable,
} from "../../threadAccess.ts";
import { ClaudeProjectToolkit } from "./tools.ts";

const FILE_PAGE_CHARS = 50_000;

type StoreError =
  | TopicProjectStore.TopicProjectStorageError
  | TopicProjectNesting.TopicProjectNestingRefusedError
  | TopicProjectConflictError
  | TopicProjectExistsError
  | TopicProjectInvalidError
  | TopicProjectNotFoundError
  | TopicProjectTooLargeError;

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const toFailure = (error: StoreError) => {
  if (error._tag === "TopicProjectStorageError") {
    return new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message });
  }
  return invalid(
    error._tag === "TopicProjectNotFoundError" && error.path === undefined
      ? `${error.message} \`t3_claude_project_list\` has every slug.`
      : error.message,
  );
};

type PickedIcon =
  | { readonly name?: undefined; readonly image?: undefined }
  | { readonly name: string; readonly image?: undefined }
  | { readonly name?: undefined; readonly image: TopicProjectIconImage };

/** Takes an icon apart into a name or an image, and refuses one that would show as a folder. */
const pickIcon = Effect.fn("ClaudeProjectToolkit.pickIcon")(function* (
  icon: string | null | undefined,
): Effect.fn.Return<PickedIcon, OrchestratorMcpFailure, FileSystem.FileSystem | Path.Path> {
  if (icon == null) return {};
  const path = yield* Path.Path;
  if (path.isAbsolute(icon)) {
    const fs = yield* FileSystem.FileSystem;
    const unreadable = () => invalid(`Could not read an image file at ${icon}.`);
    const info = yield* fs.stat(icon).pipe(Effect.mapError(unreadable));
    if (info.type !== "File") return yield* unreadable();
    if (Number(info.size) > TOPIC_PROJECT_ICON_MAX_BYTES) {
      return yield* invalid("The icon was not used: it is over 256 KB.");
    }
    const bytes = yield* fs.readFile(icon).pipe(Effect.mapError(unreadable));
    if (path.extname(icon).toLowerCase() === ".svg") {
      const shape = topicProjectIconSvg(new TextDecoder().decode(bytes));
      return "problem" in shape
        ? yield* invalid(`The icon was not used: ${shape.problem}.`)
        : { name: shape.icon };
    }
    const image = topicProjectIconPng(bytes);
    return "problem" in image
      ? yield* invalid(`The icon was not used: ${image.problem}.`)
      : { image };
  }
  // Loaded when needed: the set is large and rarely asked for.
  const { lucideIconNames, lucideIconNode } = yield* Effect.promise(
    () => import("@t3tools/shared/lucideIcon"),
  );
  if (lucideIconNode(icon) !== undefined) return { name: icon };
  const words = icon.toLowerCase().match(/[a-z]{3,}/gu) ?? [];
  const near = lucideIconNames()
    .filter((name) => words.some((word) => name.includes(word)))
    .slice(0, 20);
  return yield* invalid(
    `Lucide has no icon named "${icon.slice(0, 64)}". ${
      near.length === 0 ? "Try another word for it." : `Close: ${near.join(", ")}.`
    }`,
  );
});

type Nesting = Effect.Success<typeof TopicProjectNesting.readGraph>;

const nestingOf = ({ graph, nesting }: Nesting, slug: string) => {
  const under = [...(graph.parents.get(slug)?.keys() ?? [])];
  return {
    ...(under.length === 0 ? {} : { under }),
    ...(nesting.everything[slug]?.on === true ? { showsEverything: true as const } : {}),
  };
};

const listItem = (project: TopicProjectSummary, nesting: Nesting) => ({
  slug: project.slug,
  name: project.name,
  summary: project.summary,
  // The drawing itself is of no use to an agent.
  ...(project.icon === undefined ? {} : { icon: project.icon.replace(/^shape:.*/su, "shape") }),
  memoryGeneralEnabled: project.memoryGeneralEnabled,
  coordinatorThreadId: project.coordinatorThreadId,
  threadIds: project.threadIds,
  ...nestingOf(nesting, project.slug),
  kbStats: project.kbStats,
});

const detail = (project: TopicProjectDetail) =>
  Effect.map(TopicProjectNesting.readGraph, (nesting) => ({
    ...listItem(project, nesting),
    instructions: project.instructions,
    instructionsSha256: project.instructionsSha256,
    memory: project.memory,
    memorySha256: project.memorySha256,
    // Saved reports are project files too, as in the app's file list.
    docs: [...project.docs, ...project.reports],
  }));

/** The chat a call is made for: here, or in the linked environment that forwarded it. */
const callingThreadId = ({ scope }: Pick<Caller, "scope">) =>
  scope.thread?.threadId ?? scope.client?.senderThread?.threadId;

const requireCallingThreadId = (context: Caller) => {
  const threadId = callingThreadId(context);
  return threadId === undefined
    ? Effect.fail(
        new OrchestratorMcpFailure({
          code: "target_required",
          message: "Name the thread by id: this MCP client is not running inside a T3 thread.",
        }),
      )
    : Effect.succeed(threadId);
};

const liveThreadShell = (context: Caller, threadId: ThreadId) =>
  context.threads.getThreadShell(threadId).pipe(
    Effect.mapError(unavailable),
    Effect.map((shell) => (shell === null || shell.deletedAt !== null ? undefined : shell)),
  );

/** A project may hold a chat that runs on the linked environment calling, so that one is not looked up. */
const requireAssignable = Effect.fn("ClaudeProjectToolkit.requireAssignable")(function* (
  context: Caller,
  threadId: ThreadId,
) {
  if (threadId === callingThreadId(context)) return;
  if ((yield* liveThreadShell(context, threadId)) === undefined) {
    return yield* threadNotFound(
      context.threads,
      context.scope,
      threadId,
      "The thread was not found.",
    );
  }
});

const projectsHolding = Effect.fn("ClaudeProjectToolkit.projectsHolding")(function* (
  threadId: ThreadId,
) {
  const store = yield* TopicProjectStore.TopicProjectStore;
  return (yield* store.records)
    .filter(
      (record) => record.threadIds.includes(threadId) || record.coordinatorThreadId === threadId,
    )
    .map((record) => record.slug);
});

const setThread = McpToolAccess.writesThreads(
  ({ threadId }: { readonly threadId?: ThreadId }) => [threadId],
  (input: { readonly slug: string | null; readonly threadId?: ThreadId }) =>
    Effect.gen(function* () {
      const context = yield* readCaller();
      const store = yield* TopicProjectStore.TopicProjectStore;
      const { slug } = input;
      const threadId = input.threadId ?? (yield* requireCallingThreadId(context));
      if (slug !== null) yield* requireAssignable(context, threadId);
      const removedFrom = (yield* projectsHolding(threadId).pipe(
        Effect.mapError(toFailure),
      )).filter((held) => held !== slug);
      if (slug === null) {
        yield* Effect.forEach(removedFrom, (held) => store.unassignThread(held, threadId)).pipe(
          Effect.mapError(toFailure),
        );
      } else {
        // Assigning takes the thread out of every other project.
        yield* store.assignThread(slug, threadId).pipe(Effect.mapError(toFailure));
      }
      return { threadId, slug, removedFrom };
    }),
);

export const layer = McpToolAccess.toLayer(ClaudeProjectToolkit, {
  t3_claude_project_list: McpToolAccess.reads(() =>
    Effect.gen(function* () {
      yield* readCaller();
      const store = yield* TopicProjectStore.TopicProjectStore;
      const projects = yield* store.list.pipe(Effect.mapError(toFailure));
      const nesting = yield* TopicProjectNesting.readGraph.pipe(Effect.mapError(toFailure));
      return { projects: projects.map(({ summary }) => listItem(summary, nesting)) };
    }),
  ),
  t3_claude_project_get: McpToolAccess.reads(({ slug }) =>
    Effect.gen(function* () {
      yield* readCaller();
      const store = yield* TopicProjectStore.TopicProjectStore;
      return yield* store.get(slug).pipe(Effect.flatMap(detail), Effect.mapError(toFailure));
    }),
  ),
  // A project steers every chat in it, whatever mode that chat runs in, so its text needs full access.
  t3_claude_project_create: McpToolAccess.writesEnvironment(
    ({
      environmentId: _,
      threadIds = [],
      includeThisThread = false,
      coordinatorThreadId,
      captain = true,
      icon,
      ...input
    }) =>
      Effect.gen(function* () {
        const context = yield* readCaller();
        const store = yield* TopicProjectStore.TopicProjectStore;
        const members = new Set(threadIds);
        if (includeThisThread) members.add(yield* requireCallingThreadId(context));
        const coordinator =
          coordinatorThreadId ?? (includeThisThread ? callingThreadId(context) : undefined);
        if (coordinator !== undefined) members.add(coordinator);
        for (const threadId of members) yield* requireAssignable(context, threadId);
        const picked = yield* pickIcon(icon);
        const { slug } = yield* store
          .create({ ...input, ...(picked.name === undefined ? {} : { icon: picked.name }) })
          .pipe(Effect.mapError(toFailure));
        const project = yield* Effect.forEach(members, (threadId) =>
          store.assignThread(slug, threadId),
        ).pipe(
          Effect.andThen(
            picked.image === undefined ? Effect.void : store.writeIcon(slug, picked.image),
          ),
          Effect.andThen(
            coordinator === undefined
              ? store.get(slug)
              : store.update(slug, { coordinatorThreadId: coordinator }),
          ),
          Effect.flatMap(detail),
          Effect.mapError(
            (error) =>
              new OrchestratorMcpFailure({
                code: "orchestration_error",
                message: `Created ${slug}, but its icon or a chat could not be added: ${error.message} Read it with \`t3_claude_project_get\`, then add missing chats with \`t3_claude_project_set_thread\`, and the coordinator or icon with \`t3_claude_project_update\`.`,
              }),
          ),
        );
        if (coordinator !== undefined && captain) {
          yield* context.threads.promoteProjectCaptain({
            threadId: coordinator,
            stillWanted: store.get(slug).pipe(
              Effect.map((current) => current.coordinatorThreadId === coordinator),
              Effect.orElseSucceed(() => false),
            ),
          });
        }
        return project;
      }),
  ),
  t3_claude_project_update: McpToolAccess.writesEnvironment(
    ({
      environmentId: _,
      slug,
      instructions,
      memory,
      expectedSha256,
      showUnder,
      hideFrom,
      showsEverything,
      icon,
      ...rest
    }) =>
      Effect.gen(function* () {
        const store = yield* TopicProjectStore.TopicProjectStore;
        const picked = yield* pickIcon(icon);
        const newIcon = icon === null ? null : picked.name;
        const fields = { ...rest, ...(newIcon === undefined ? {} : { icon: newIcon }) };
        const changesFields = Object.keys(fields).length > 0;
        const nests = [showUnder, hideFrom, showsEverything].some((value) => value !== undefined);
        if (
          !changesFields &&
          picked.image === undefined &&
          !nests &&
          instructions === undefined &&
          memory === undefined
        ) {
          return yield* invalid("Nothing to change: pass at least one field besides `slug`.");
        }
        if (
          expectedSha256 !== undefined &&
          (instructions === undefined) === (memory === undefined)
        ) {
          return yield* invalid(
            "`expectedSha256` goes with exactly one of `instructions` or `memory`.",
          );
        }
        if (fields.coordinatorThreadId != null) {
          yield* requireAssignable(yield* readCaller(), fields.coordinatorThreadId);
        }
        const expected = expectedSha256 === undefined ? {} : { expectedSha256 };
        // The guarded text goes first, so a conflict leaves the whole project as it was.
        return yield* Effect.gen(function* () {
          if (instructions !== undefined) {
            yield* store.writeInstructions(slug, { content: instructions, ...expected });
          }
          if (memory !== undefined) {
            yield* store.writeMemory(slug, { content: memory, ...expected });
          }
          if (picked.image !== undefined) yield* store.writeIcon(slug, picked.image);
          const project = changesFields
            ? yield* TopicProjectCoordinator.updateTopicProject(slug, fields)
            : yield* store.get(slug);
          if (nests) {
            yield* TopicProjectNesting.changeNesting(slug, {
              showUnder,
              hideFrom,
              showsEverything,
            });
          }
          return {
            ...listItem(project, yield* TopicProjectNesting.readGraph),
            instructionsSha256: project.instructionsSha256,
            memorySha256: project.memorySha256,
          };
        }).pipe(Effect.mapError(toFailure));
      }),
  ),
  t3_claude_project_delete: McpToolAccess.writesEnvironment(({ slug }) =>
    Effect.gen(function* () {
      const store = yield* TopicProjectStore.TopicProjectStore;
      return yield* store.remove(slug).pipe(Effect.mapError(toFailure));
    }),
  ),
  t3_claude_project_set_thread: McpToolAccess.afterForwarding(
    setThread,
    // The app shows one project per slug across machines, so a chat moved there also leaves its projects here.
    ({ slug }, _environmentId, moved) =>
      Effect.gen(function* () {
        const context = yield* loadCaller();
        const { threadId } = moved;
        const left = (yield* projectsHolding(threadId).pipe(Effect.mapError(toFailure))).filter(
          (held) => held !== slug,
        );
        if (left.length === 0) return moved;
        if (threadId !== context.caller?.id) {
          const shell = yield* liveThreadShell(context, threadId);
          if (shell !== undefined) {
            yield* assertTargetWithinLimits(context.limits, shell, context.scope.client);
          }
        }
        const store = yield* TopicProjectStore.TopicProjectStore;
        yield* Effect.forEach(left, (held) => store.unassignThread(held, threadId)).pipe(
          Effect.mapError(toFailure),
        );
        return { ...moved, removedFrom: [...new Set([...moved.removedFrom, ...left])] };
      }),
  ),
  t3_claude_project_read_file: McpToolAccess.reads(({ slug, fileName, offset = 0 }) =>
    Effect.gen(function* () {
      yield* readCaller();
      const store = yield* TopicProjectStore.TopicProjectStore;
      // Search also finds saved reports and memory topics, so those open by name or id too.
      const docs = (yield* Effect.forEach(["doc", "report", "topic"] as const, (kind) =>
        store.listDocs(slug, kind),
      ).pipe(Effect.mapError(toFailure))).flat();
      const doc = docs.find((candidate) => [candidate.fileName, candidate.id].includes(fileName));
      if (doc === undefined) return yield* invalid(`${slug} has no file named ${fileName}.`);
      const {
        content,
        sha256: _,
        ...file
      } = yield* store.readDoc(slug, doc.kind, doc.fileName).pipe(Effect.mapError(toFailure));
      if (content.includes("\0")) return yield* invalid(`${doc.fileName} is not a text file.`);
      const rest = content.slice(offset);
      // A cut must not split a surrogate pair.
      const page =
        rest.length <= FILE_PAGE_CHARS
          ? rest
          : rest.slice(0, FILE_PAGE_CHARS).replace(/[\uD800-\uDBFF]$/u, "");
      const end = offset + page.length;
      return { ...file, content: page, nextOffset: end < content.length ? end : null };
    }),
  ),
  t3_claude_project_write_file: McpToolAccess.writesEnvironment(({ slug, fileName, content }) =>
    Effect.gen(function* () {
      const store = yield* TopicProjectStore.TopicProjectStore;
      return yield* store.writeDoc(slug, { fileName, content }).pipe(Effect.mapError(toFailure));
    }),
  ),
  t3_claude_project_delete_file: McpToolAccess.writesEnvironment(({ slug, fileName }) =>
    Effect.gen(function* () {
      const store = yield* TopicProjectStore.TopicProjectStore;
      const kbStats = yield* store.removeDoc(slug, fileName).pipe(Effect.mapError(toFailure));
      return { kbStats };
    }),
  ),
  t3_claude_project_search: McpToolAccess.reads(({ environmentId: _, slug, ...input }) =>
    Effect.gen(function* () {
      yield* readCaller();
      const store = yield* TopicProjectStore.TopicProjectStore;
      return { results: yield* store.search(slug, input).pipe(Effect.mapError(toFailure)) };
    }),
  ),
});
