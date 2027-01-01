// oxlint-disable effecttsgo/node-builtin-import -- the sha256 compare-and-swap ids and the link checks are synchronous
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  estimateTopicProjectTokens,
  mergeTopicProjectNestings,
  mergeTopicProjectOrders,
  NO_TOPIC_PROJECT_NESTING,
  parseTopicProjectImageIcon,
  TOPIC_PROJECT_MAX_DOC_BYTES,
  TOPIC_PROJECT_MAX_KNOWLEDGE_TOKENS,
  TOPIC_PROJECT_SEARCH_THRESHOLD_TOKENS,
  type TopicProjectChange,
  TopicProjectConflictError,
  type TopicProjectCreateRequest,
  type TopicProjectDeleteResult,
  type TopicProjectDetail,
  type TopicProjectDoc,
  type TopicProjectDocContent,
  type TopicProjectDocKind,
  type TopicProjectDocWriteResult,
  topicProjectImageIcon,
  TopicProjectExistsError,
  TopicProjectInvalidError,
  type TopicProjectKbStats,
  type TopicProjectLink,
  TopicProjectNesting,
  TopicProjectNotFoundError,
  TopicProjectOrder,
  type TopicProjectSearchHit,
  TopicProjectSlug,
  type TopicProjectSummary,
  TopicProjectTooLargeError,
  type TopicProjectUpdateRequest,
  type TopicProjectWriteResult,
} from "@t3tools/contracts/topicProject";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import { foldLatinLowercase } from "@t3tools/shared/path";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import type * as PlatformError from "effect/PlatformError";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import { makeFileMemo } from "../fileMemo.ts";
import {
  NO_RESPONSIBILITIES,
  overviewOf,
  ResponsibilityState,
  waitsIn,
} from "./responsibilities.ts";
import { activityOverviewOf, NO_WORK_DONE, workDoneOverviewOf, WorkDoneState } from "./workDone.ts";
import type { TopicProjectIconImage } from "./topicProjectIconPng.ts";
import { searchTopicProjectDocs } from "./TopicProjectSearch.ts";

const PROJECT_FILE = "project.json";
/** The image behind an `icon` that `topicProjectImageIcon` made. A new one never replaces a file. */
const iconFileName = (revision: string) => `icon-${revision}.png`;
const ICON_FILE = /^icon-[0-9a-f]{16}\.png$/u;
const INSTRUCTIONS_FILE = "PROJECT.md";
const MEMORY_FILE = "MEMORY.md";
const FOLDERS = { doc: "knowledge", report: "reports", topic: "topics" } as const satisfies Record<
  TopicProjectDocKind,
  string
>;
// The older project tools rewrite project.json without keys it does not know. This copy
// restores T3 Code's fields after it does.
const FIELDS_BACKUP_FILE = "t3code.json";
// Shared with the older project tools, which take the same file with the same expiry.
const LOCK_FILE = ".lock";
const LOCK_STALE_MS = 10_000;
const LOCK_RETRY_DELAY = "25 millis";
/** Longer than a lock of a crashed process lasts, or what waits for it would be lost. */
const LOCK_ATTEMPTS = 600;
const MAX_FOLDER_ATTEMPTS = 100;

const Strings = Schema.Array(Schema.String);
const OwnFields = {
  icon: Schema.optionalKey(Schema.String),
  color: Schema.optionalKey(Schema.String),
  memoryGeneralEnabled: Schema.optionalKey(Schema.Boolean),
  coordinatorThreadId: Schema.optionalKey(Schema.NullOr(ThreadId)),
  threadIds: Schema.optionalKey(Schema.Array(ThreadId)),
  excludedThreadIds: Schema.optionalKey(Schema.Array(ThreadId)),
};
const PORTABLE_OWN_KEYS = ["icon", "color", "memoryGeneralEnabled"] as const;
const HOST_THREADS_FILE = "topic-project-threads.json";
const ORDER_FILE = "topic-project-order.json";
const NESTING_FILE = "topic-project-nesting.json";
const RESPONSIBILITIES_FILE = "responsibilities.json";
/** The list as it was while entries could wait for the user, for the way back. */
const RESPONSIBILITIES_BACKUP_FILE = "responsibilities.needs-you.json";
const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const decodeResponsibilityState = Schema.decodeUnknownEffect(ResponsibilityState);
const decodeResponsibilities = Effect.fnUntraced(function* (text: string) {
  const list = yield* decodeJson(text);
  const state = yield* decodeResponsibilityState(list);
  const cleared = waitsIn(list);
  return cleared.length === 0 ? state : { ...state, cleared };
});
const WORK_DONE_FILE = "work-done.json";
const decodeWorkDone = Schema.decodeUnknownEffect(Schema.fromJsonString(WorkDoneState));
const decodeOrder = Schema.decodeUnknownEffect(Schema.fromJsonString(TopicProjectOrder));
const decodeNesting = Schema.decodeUnknownEffect(Schema.fromJsonString(TopicProjectNesting));
const HostThreadBinding = Schema.Struct({
  threadIds: Schema.Array(ThreadId),
  coordinatorThreadId: Schema.optionalKey(Schema.NullOr(ThreadId)),
});
type HostThreadBinding = typeof HostThreadBinding.Type;
const HostThreadBindings = Schema.Record(Schema.String, HostThreadBinding);
type HostThreadBindings = typeof HostThreadBindings.Type;
const decodeHostThreadBindings = Schema.decodeUnknownEffect(
  Schema.fromJsonString(HostThreadBindings),
);
const StoredProject = Schema.Struct({
  slug: TopicProjectSlug,
  name: Schema.String,
  summary: Schema.optionalKey(Schema.String),
  repos: Schema.optionalKey(Strings),
  defaultHost: Schema.optionalKey(Schema.String),
  keywords: Schema.optionalKey(Strings),
  autonomy: Schema.optionalKey(Schema.String),
  createdAt: Schema.optionalKey(Schema.String),
  updatedAt: Schema.optionalKey(Schema.String),
  ...OwnFields,
});
const JsonRecord = Schema.Record(Schema.String, Schema.Unknown);
type JsonRecord = typeof JsonRecord.Type;
const decodeRecord = Schema.decodeUnknownEffect(Schema.fromJsonString(JsonRecord));
const decodeStoredProject = Schema.decodeUnknownEffect(StoredProject);
const decodeAsks = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(Schema.Struct({ status: Schema.String }))),
);
const decodeTopicThreads = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Struct({ threadId: ThreadId }))),
);
const isTopicProjectSlug = Schema.is(TopicProjectSlug);

/** A project as stored, before anything derived from its files. */
export interface TopicProjectRecord {
  readonly slug: string;
  readonly name: string;
  readonly summary: string;
  readonly icon?: string;
  readonly color?: string;
  readonly repos: ReadonlyArray<string>;
  readonly defaultHost?: string;
  readonly keywords: ReadonlyArray<string>;
  readonly autonomy: string;
  readonly memoryGeneralEnabled: boolean;
  readonly coordinatorThreadId: ThreadId | null;
  readonly threadIds: ReadonlyArray<ThreadId>;
  /** Threads the user took out, which title matching must not put back. */
  readonly excludedThreadIds: ReadonlyArray<ThreadId>;
  readonly createdAt?: string;
  readonly updatedAt: string;
  /** The project's folder on this machine. */
  readonly directory: string;
}

export class TopicProjectStorageError extends Schema.TaggedError<TopicProjectStorageError>()(
  "TopicProjectStorageError",
  {
    operation: Schema.Literals(["read", "write", "decode", "lock"]),
    path: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.operation === "lock"
      ? "Another process is changing this project."
      : `Failed to ${this.operation} project files at ${this.path}.`;
  }
}

interface TopicProjectCreateInput extends TopicProjectCreateRequest {
  readonly memory?: string;
  readonly memoryGeneralEnabled?: boolean;
}

type ReadError = TopicProjectNotFoundError | TopicProjectStorageError;
type FileError = ReadError | TopicProjectInvalidError;

export class TopicProjectStore extends Context.Service<
  TopicProjectStore,
  {
    /** Every readable project, by slug. Empty when the projects directory does not exist. */
    readonly records: Effect.Effect<ReadonlyArray<TopicProjectRecord>, TopicProjectStorageError>;
    readonly list: Effect.Effect<
      ReadonlyArray<{ readonly record: TopicProjectRecord; readonly summary: TopicProjectSummary }>,
      TopicProjectStorageError
    >;
    /** The user's order of projects as this machine knows it, empty until they first move one. */
    readonly order: Effect.Effect<TopicProjectOrder, TopicProjectStorageError>;
    /** Saves places newer than the known ones and answers with every place. */
    readonly reorder: (
      places: TopicProjectOrder,
    ) => Effect.Effect<TopicProjectOrder, TopicProjectStorageError>;
    /** Which projects show under which, as this machine knows it. */
    readonly nesting: Effect.Effect<TopicProjectNesting, TopicProjectStorageError>;
    /** Saves decisions newer than the known ones and answers with every decision. */
    readonly nest: (
      changes: TopicProjectNesting,
    ) => Effect.Effect<TopicProjectNesting, TopicProjectStorageError>;
    readonly get: (slug: string) => Effect.Effect<TopicProjectDetail, ReadError>;
    readonly create: (
      input: TopicProjectCreateInput,
    ) => Effect.Effect<TopicProjectDetail, ReadError | TopicProjectExistsError>;
    readonly update: (
      slug: string,
      input: TopicProjectUpdateRequest,
    ) => Effect.Effect<TopicProjectDetail, ReadError>;
    /** Makes an image that `topicProjectIconPng` checked the project's icon. */
    readonly writeIcon: (
      slug: string,
      image: TopicProjectIconImage,
    ) => Effect.Effect<void, FileError>;
    /** The file of the project's image. None when it has another icon by now, or a link in its place. */
    readonly iconFile: (
      slug: string,
      revision: string,
    ) => Effect.Effect<Option.Option<string>, TopicProjectStorageError>;
    /** Moves the project to `.trash` in the projects directory. */
    readonly remove: (slug: string) => Effect.Effect<TopicProjectDeleteResult, ReadError>;
    readonly writeInstructions: (
      slug: string,
      input: { readonly content: string; readonly expectedSha256?: string },
    ) => Effect.Effect<TopicProjectWriteResult, FileError | TopicProjectConflictError>;
    readonly writeMemory: (
      slug: string,
      input: { readonly path?: string; readonly content: string; readonly expectedSha256?: string },
    ) => Effect.Effect<TopicProjectWriteResult, FileError | TopicProjectConflictError>;
    readonly listDocs: (
      slug: string,
      kind: TopicProjectDocKind,
    ) => Effect.Effect<ReadonlyArray<TopicProjectDoc>, ReadError>;
    readonly readDoc: (
      slug: string,
      kind: TopicProjectDocKind,
      fileName: string,
    ) => Effect.Effect<TopicProjectDocContent, FileError>;
    readonly writeDoc: (
      slug: string,
      input: { readonly fileName: string; readonly content: string },
    ) => Effect.Effect<TopicProjectDocWriteResult, FileError | TopicProjectTooLargeError>;
    /** Removes an uploaded document, or else the saved report with that name. */
    readonly removeDoc: (
      slug: string,
      fileName: string,
    ) => Effect.Effect<TopicProjectKbStats, FileError>;
    readonly computeKbStats: (slug: string) => Effect.Effect<TopicProjectKbStats, ReadError>;
    readonly search: (
      slug: string,
      input: { readonly query: string; readonly limit?: number },
    ) => Effect.Effect<ReadonlyArray<TopicProjectSearchHit>, FileError>;
    readonly assignThread: (
      slug: string,
      threadId: ThreadId,
    ) => Effect.Effect<TopicProjectSummary, ReadError>;
    readonly unassignThread: (
      slug: string,
      threadId: ThreadId,
    ) => Effect.Effect<TopicProjectSummary, ReadError>;
    /** What the user counts on the project for. Empty until the first one. */
    readonly responsibilities: (slug: string) => Effect.Effect<ResponsibilityState, ReadError>;
    /** One change at a time. An unchanged state is not written, and a damaged file is left alone. */
    readonly changeResponsibilities: <A, E, R>(
      slug: string,
      change: (
        state: ResponsibilityState,
      ) => Effect.Effect<readonly [ResponsibilityState, A], E, R>,
    ) => Effect.Effect<A, E | ReadError, R>;
    /** What the project's captain finished for the user, as messages of its chat. */
    readonly workDone: (slug: string) => Effect.Effect<WorkDoneState, ReadError>;
    readonly changeWorkDone: <A, E, R>(
      slug: string,
      change: (state: WorkDoneState) => Effect.Effect<readonly [WorkDoneState, A], E, R>,
    ) => Effect.Effect<A, E | ReadError, R>;
    /** Every change to which projects show under which, from now on. */
    readonly nestingChanges: Stream.Stream<TopicProjectNesting>;
    /** One value per project whose fields, responsibilities or place changed, from now on. */
    readonly changes: Stream.Stream<TopicProjectChange>;
    /** The project the user assigned this thread to. */
    readonly findProjectForThread: (
      threadId: ThreadId,
    ) => Effect.Effect<Option.Option<TopicProjectRecord>, TopicProjectStorageError>;
  }
>()("t3/topicProjects/TopicProjectStore") {}

export const topicProjectSha256 = (content: string) =>
  NodeCrypto.createHash("sha256").update(content, "utf8").digest("hex");

const isMissing = (error: PlatformError.PlatformError) => error.reason._tag === "NotFound";
const oneLine = (text: string) => text.replace(/\s+/gu, " ").trim();
const unique = <T>(values: ReadonlyArray<T>) => [...new Set(values)];
const without = (threadIds: ReadonlyArray<ThreadId>, threadId: ThreadId) =>
  threadIds.filter((candidate) => candidate !== threadId);
const normalizeKeywords = (keywords: ReadonlyArray<string>) =>
  unique(keywords.map((keyword) => oneLine(keyword).toLowerCase()).filter(Boolean));

const slugFor = (name: string) =>
  foldLatinLowercase(name)
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+/u, "")
    .slice(0, 56)
    .replace(/-+$/u, "") || "project";

const MARKDOWN_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.md$/u;
// Uploads keep their own names, in any script, as long as they are one visible path segment.
const DOC_NAME = /^[^\p{C}/\\:*?"<>|.\s](?:[^\p{C}/\\:*?"<>|]*[^\p{C}/\\:*?"<>|.\s])?$/u;
const isDocName = (kind: TopicProjectDocKind, name: string) =>
  kind === "doc" ? DOC_NAME.test(name) && Buffer.byteLength(name) <= 200 : MARKDOWN_NAME.test(name);

const kbStatsOf = (
  docs: ReadonlyArray<TopicProjectDoc>,
  reports: ReadonlyArray<TopicProjectDoc>,
): TopicProjectKbStats => {
  const knowledgeTokens = [...docs, ...reports].reduce((sum, doc) => sum + doc.estimatedTokens, 0);
  return {
    knowledgeTokens,
    searchThreshold: TOPIC_PROJECT_SEARCH_THRESHOLD_TOKENS,
    maxTokens: TOPIC_PROJECT_MAX_KNOWLEDGE_TOKENS,
    useSearch: knowledgeTokens > TOPIC_PROJECT_SEARCH_THRESHOLD_TOKENS,
    fileCount: docs.length + reports.length,
    docCount: docs.length,
    reportCount: reports.length,
  };
};

/** @public */
export const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const override = yield* Config.String("T3_PROJECTS_DIR").pipe(Config.option, Effect.orDie);
  // The same folder the older project tools use, unless this server has its own T3 home.
  const root = path.resolve(
    Option.getOrUndefined(Option.filter(override, (value) => value.trim() !== "")) ??
      path.join(config.baseDir, "projects"),
  );
  // Thread IDs belong to this machine's SQLite DB, so keep them in host-local stateDir rather than
  // inside synced project folders.
  const hostThreadsPath = path.join(config.stateDir, HOST_THREADS_FILE);
  // One file each for all projects, because they also place those only other machines have.
  const orderPath = path.join(config.stateDir, ORDER_FILE);
  const nestingPath = path.join(config.stateDir, NESTING_FILE);
  const orderWrites = yield* Semaphore.make(1);
  const changeEvents = yield* PubSub.unbounded<TopicProjectChange>();
  const changeRevision = yield* Ref.make(0);
  const nestingEvents = yield* PubSub.unbounded<TopicProjectNesting>();
  const tellChanged = Effect.fnUntraced(function* (slug: string) {
    yield* PubSub.publish(changeEvents, {
      slug,
      revision: yield* Ref.updateAndGet(changeRevision, (count) => count + 1),
    });
  });
  // A move touches two projects; one at a time keeps a thread in a single project.
  const threadMoves = yield* Semaphore.make(1);
  /** Changes of this process stand in line. The file only keeps out other processes. */
  const inLine = yield* KeyedLock.make<string>();

  const storage = (operation: "read" | "write", target: string) =>
    Effect.mapError(
      (cause: PlatformError.PlatformError) =>
        new TopicProjectStorageError({ operation, path: target, cause }),
    );
  const orWhenMissing = <A>(value: A) =>
    Effect.catch((error: PlatformError.PlatformError) =>
      isMissing(error) ? Effect.succeed(value) : Effect.fail(error),
    );
  const readText = (target: string) =>
    fs
      .readFileString(target)
      .pipe(Effect.asSome, orWhenMissing(Option.none<string>()), storage("read", target));
  const writeText = (target: string, contents: string) =>
    writeFileStringAtomically({ filePath: target, contents }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      storage("write", target),
    );
  const writeJson = (target: string, value: unknown) =>
    writeText(target, `${JSON.stringify(value, null, 2)}\n`);
  // One synchronous look: asked for every project and document, where a failing `readLink` costs a
  // turn in the thread pool and an error each time.
  const isSymlink = (target: string) =>
    Effect.sync(() => {
      try {
        return NodeFS.lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink() === true;
      } catch {
        return false;
      }
    });
  const exists = (target: string) => fs.exists(target).pipe(storage("read", target));
  const timestamp = Effect.map(DateTime.now, DateTime.formatIso);

  // A link inside a project could point reads and writes outside it.
  const guardLinks = Effect.fn("TopicProjectStore.guardLinks")(function* (
    slug: string,
    relativePath: string,
  ) {
    const target = path.join(root, slug, relativePath);
    const links = yield* Effect.forEach(
      [path.join(root, slug), path.dirname(target), target],
      isSymlink,
    );
    if (links.includes(true)) return yield* new TopicProjectInvalidError({ reason: "symlink" });
    return target;
  });

  const hostBindingsMemo = makeFileMemo((file) =>
    readText(file).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.succeed<HostThreadBindings>({}),
          onSome: (text) =>
            decodeHostThreadBindings(text).pipe(
              Effect.orElseSucceed((): HostThreadBindings => ({})),
            ),
        }),
      ),
    ),
  );
  const readHostBindings = Effect.fn("TopicProjectStore.readHostBindings")((fresh = false) =>
    hostBindingsMemo(hostThreadsPath, fresh),
  );

  const writeHostBindings = Effect.fn("TopicProjectStore.writeHostBindings")(function* (
    bindings: HostThreadBindings,
  ) {
    yield* writeJson(hostThreadsPath, bindings);
  });

  // A damaged file must not take the project list down with it.
  const readArrangement = <A, E>(
    target: string,
    decode: (text: string) => Effect.Effect<A, E>,
    none: A,
  ) =>
    readText(target).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.succeed(none),
          onSome: (text) =>
            decode(text).pipe(
              Effect.catch((error) => Effect.logWarning(error).pipe(Effect.as(none))),
            ),
        }),
      ),
    );
  const order = readArrangement<TopicProjectOrder, Schema.SchemaError>(
    orderPath,
    decodeOrder,
    {},
  ).pipe(Effect.withSpan("TopicProjectStore.order"));
  const nesting = readArrangement(nestingPath, decodeNesting, NO_TOPIC_PROJECT_NESTING).pipe(
    Effect.withSpan("TopicProjectStore.nesting"),
  );

  const nest = Effect.fn("TopicProjectStore.nest")(function* (changes: TopicProjectNesting) {
    const next = yield* orderWrites.withPermits(1)(
      Effect.gen(function* () {
        const merged = mergeTopicProjectNestings([yield* nesting, changes]);
        yield* writeJson(nestingPath, merged);
        return merged;
      }),
    );
    const [slug] = [...Object.keys(changes.links), ...Object.keys(changes.everything)];
    // Clients read every project's place again at any one change.
    if (slug !== undefined) {
      yield* tellChanged(slug);
      yield* PubSub.publish(nestingEvents, next);
    }
    return next;
  });

  /** A deleted project's decisions must not come back with a new one that has its slug. */
  const forgetNesting = Effect.fn("TopicProjectStore.forgetNesting")(function* (slug: string) {
    const { links, everything } = yield* nesting;
    const now = yield* Clock.currentTimeMillis;
    const cleared: Record<string, Record<string, TopicProjectLink>> = {};
    for (const [child, parents] of Object.entries(links)) {
      for (const [parent, { key, hidden, at }] of Object.entries(parents)) {
        if ((child !== slug && parent !== slug) || (key === null && hidden !== true)) continue;
        (cleared[child] ??= {})[parent] = { key: null, at: Math.max(now, at + 1) };
      }
    }
    const showedAll = everything[slug];
    if (Object.keys(cleared).length === 0 && showedAll?.on !== true) return;
    yield* nest({
      links: cleared,
      everything:
        showedAll?.on === true
          ? { [slug]: { on: false, at: Math.max(now, showedAll.at + 1) } }
          : {},
    });
  });

  const reorder = Effect.fn("TopicProjectStore.reorder")(function* (places: TopicProjectOrder) {
    return yield* orderWrites.withPermits(1)(
      Effect.gen(function* () {
        const next = mergeTopicProjectOrders([yield* order, places]);
        yield* writeJson(orderPath, next);
        return next;
      }),
    );
  });

  /** None when the folder is not a project, such as a repository T3 Code created beside them. */
  const jsonMemo = makeFileMemo(
    Effect.fnUntraced(function* (file: string) {
      const text = yield* readText(file);
      if (Option.isNone(text)) return Option.none<JsonRecord>();
      return Option.some(
        yield* decodeRecord(text.value).pipe(
          Effect.mapError(
            (cause) => new TopicProjectStorageError({ operation: "decode", path: file, cause }),
          ),
        ),
      );
    }),
  );
  /** `fresh` for a caller that writes the project back: it reads the files whatever is known. */
  const readRaw = Effect.fn("TopicProjectStore.readRaw")(function* (slug: string, fresh = false) {
    const directory = path.join(root, slug);
    if (!isTopicProjectSlug(slug) || (yield* isSymlink(directory)))
      return Option.none<JsonRecord>();
    const raw = yield* jsonMemo(path.join(directory, PROJECT_FILE), fresh);
    if (Option.isNone(raw) || raw.value.slug !== slug) return Option.none<JsonRecord>();
    const fields = yield* jsonMemo(path.join(directory, FIELDS_BACKUP_FILE), fresh);
    return Option.isNone(fields) ? raw : Option.some<JsonRecord>({ ...fields.value, ...raw.value });
  });

  const toRecord = Effect.fn("TopicProjectStore.toRecord")(function* (
    slug: string,
    raw: JsonRecord,
    hostBindings?: HostThreadBindings,
  ) {
    const directory = path.join(root, slug);
    const stored = yield* decodeStoredProject(raw).pipe(
      Effect.mapError(
        (cause) =>
          new TopicProjectStorageError({
            operation: "decode",
            path: path.join(directory, PROJECT_FILE),
            cause,
          }),
      ),
    );
    const bindings = hostBindings ?? (yield* readHostBindings());
    const localBinding = bindings[slug];
    const excludedThreadIds = stored.excludedThreadIds ?? [];
    let coordinatorThreadId =
      localBinding !== undefined
        ? (localBinding.coordinatorThreadId ?? null)
        : stored.coordinatorThreadId;
    if (coordinatorThreadId === undefined) {
      // Projects made by the older project tools keep their main thread in topics.json.
      const topics = yield* readText(path.join(directory, "topics.json"));
      const coordinator = Option.isNone(topics)
        ? undefined
        : yield* decodeTopicThreads(topics.value).pipe(
            Effect.map((entries) => entries.coordinator?.threadId),
            Effect.orElseSucceed(() => undefined),
          );
      coordinatorThreadId =
        coordinator !== undefined && !excludedThreadIds.includes(coordinator) ? coordinator : null;
    }
    const threadIds =
      localBinding !== undefined ? localBinding.threadIds : (stored.threadIds ?? []);
    return {
      slug,
      name: stored.name,
      summary: stored.summary ?? "",
      ...(stored.icon === undefined ? {} : { icon: stored.icon }),
      ...(stored.color === undefined ? {} : { color: stored.color }),
      repos: stored.repos ?? [],
      ...(stored.defaultHost === undefined ? {} : { defaultHost: stored.defaultHost }),
      keywords: stored.keywords ?? [],
      autonomy: stored.autonomy ?? "",
      memoryGeneralEnabled: stored.memoryGeneralEnabled ?? true,
      coordinatorThreadId,
      threadIds,
      excludedThreadIds,
      ...(stored.createdAt === undefined ? {} : { createdAt: stored.createdAt }),
      updatedAt: stored.updatedAt ?? "",
      directory,
    } satisfies TopicProjectRecord;
  });

  const requireRaw = Effect.fn("TopicProjectStore.requireRaw")(function* (
    slug: string,
    fresh = false,
  ) {
    const raw = yield* readRaw(slug, fresh);
    if (Option.isNone(raw)) return yield* new TopicProjectNotFoundError({ slug });
    return raw.value;
  });
  const requireRecord = Effect.fn("TopicProjectStore.requireRecord")(function* (
    slug: string,
    fresh = false,
  ) {
    return yield* toRecord(slug, yield* requireRaw(slug, fresh), yield* readHostBindings(fresh));
  });

  const readRecords = Effect.fn("TopicProjectStore.records")(function* (fresh = false) {
    const names = yield* fs
      .readDirectory(root)
      .pipe(orWhenMissing<ReadonlyArray<string>>([]), storage("read", root));
    const hostBindings = yield* readHostBindings(fresh);
    const found = yield* Effect.forEach(
      names.filter(isTopicProjectSlug).toSorted(),
      (slug) =>
        readRaw(slug, fresh).pipe(
          Effect.flatMap(
            Option.match({
              onNone: () => Effect.succeed(Option.none<TopicProjectRecord>()),
              onSome: (raw) => Effect.asSome(toRecord(slug, raw, hostBindings)),
            }),
          ),
          // One damaged project must not hide the others.
          Effect.catch((error) =>
            Effect.logWarning(error).pipe(Effect.as(Option.none<TopicProjectRecord>())),
          ),
        ),
      { concurrency: 8 },
    );
    return found.flatMap(Option.toArray);
  });
  const records = Effect.suspend(() => readRecords());

  const readDocs = Effect.fn("TopicProjectStore.readDocs")(function* (
    slug: string,
    kind: TopicProjectDocKind,
  ) {
    const folder = path.join(root, slug, FOLDERS[kind]);
    if (yield* isSymlink(folder)) return [];
    const names = yield* fs
      .readDirectory(folder)
      .pipe(orWhenMissing<ReadonlyArray<string>>([]), storage("read", folder));
    const docs = yield* Effect.forEach(
      names.filter((name) => isDocName(kind, name)).toSorted(),
      Effect.fnUntraced(function* (fileName): Effect.fn.Return<
        ReadonlyArray<TopicProjectDoc>,
        TopicProjectStorageError
      > {
        const target = path.join(folder, fileName);
        if (yield* isSymlink(target)) return [];
        const info = yield* fs
          .stat(target)
          .pipe(
            Effect.asSome,
            orWhenMissing(Option.none<FileSystem.File.Info>()),
            storage("read", target),
          );
        if (Option.isNone(info) || info.value.type !== "File") return [];
        const sizeBytes = Number(info.value.size);
        return [
          {
            id: `${FOLDERS[kind]}/${fileName}`,
            fileName,
            kind,
            sizeBytes,
            estimatedTokens: estimateTopicProjectTokens(sizeBytes),
            updatedAt: Option.match(info.value.mtime, {
              onNone: () => "",
              onSome: (mtime) => mtime.toISOString(),
            }),
          },
        ];
      }),
      { concurrency: 8 },
    );
    return docs.flat();
  });

  const listDocs = Effect.fn("TopicProjectStore.listDocs")(function* (
    slug: string,
    kind: TopicProjectDocKind,
  ) {
    yield* requireRaw(slug);
    return yield* readDocs(slug, kind);
  });

  const readKbStats = Effect.fn("TopicProjectStore.readKbStats")(function* (slug: string) {
    return kbStatsOf(yield* readDocs(slug, "doc"), yield* readDocs(slug, "report"));
  });
  const computeKbStats = Effect.fn("TopicProjectStore.computeKbStats")(function* (slug: string) {
    yield* requireRaw(slug);
    return yield* readKbStats(slug);
  });

  /** One thing a project keeps in a file of its own. A damaged file is reported and left alone. */
  const keptState = <S>(
    name: string,
    decode: (text: string) => Effect.Effect<S, Schema.SchemaError>,
    none: S,
    /** Where a file goes before the first change to it that an older version could not read back. */
    backup?: { readonly file: string; readonly isDue: (text: string) => Effect.Effect<boolean> },
  ) => {
    const fileOf = (slug: string) => path.join(root, slug, name);
    const memo = makeFileMemo(
      Effect.fnUntraced(function* (file: string) {
        const text = yield* readText(file);
        if (Option.isNone(text)) return none;
        return yield* decode(text.value).pipe(
          Effect.mapError(
            (cause) => new TopicProjectStorageError({ operation: "decode", path: file, cause }),
          ),
        );
      }),
    );
    const read = (slug: string, fresh = false) => memo(fileOf(slug), fresh);
    return {
      read,
      get: (slug: string) => Effect.andThen(requireRaw(slug), read(slug)),
      change: <A, E, R>(
        slug: string,
        change: (state: S) => Effect.Effect<readonly [S, A], E, R>,
      ): Effect.Effect<A, E | ReadError, R> =>
        withLock(
          slug,
          Effect.gen(function* () {
            const before = yield* read(slug, true);
            const [after, result] = yield* change(before);
            if (after !== before) {
              const file = fileOf(slug);
              if (yield* isSymlink(file)) {
                return yield* new TopicProjectStorageError({ operation: "write", path: file });
              }
              if (backup !== undefined) {
                const text = Option.getOrElse(yield* readText(file), () => "");
                const kept = path.join(root, slug, backup.file);
                if (yield* backup.isDue(text)) {
                  yield* writeText(kept, text);
                }
              }
              yield* writeJson(file, after);
              yield* tellChanged(slug);
            }
            return result;
          }),
        ),
    };
  };
  const responsibilities = keptState(
    RESPONSIBILITIES_FILE,
    decodeResponsibilities,
    NO_RESPONSIBILITIES,
    {
      file: RESPONSIBILITIES_BACKUP_FILE,
      isDue: (text) =>
        text === ""
          ? Effect.succeed(false)
          : decodeJson(text).pipe(
              Effect.map((list) => waitsIn(list).length > 0),
              Effect.orElseSucceed(() => false),
            ),
    },
  );
  const workDone = keptState(WORK_DONE_FILE, decodeWorkDone, NO_WORK_DONE);

  const summarize = Effect.fn("TopicProjectStore.summarize")(function* (
    record: TopicProjectRecord,
  ) {
    const { slug } = record;
    const kbStats = yield* readKbStats(slug);
    const topics = yield* readDocs(slug, "topic");
    const asks = yield* readText(path.join(record.directory, "asks.json"));
    // A damaged file must not take the project list down with it.
    const unlessDamaged = <A>(overview: Effect.Effect<A, TopicProjectStorageError>) =>
      overview.pipe(Effect.catch((error) => Effect.logWarning(error).pipe(Effect.as(undefined))));
    const now = DateTime.formatIso(yield* DateTime.now);
    const list = yield* unlessDamaged(responsibilities.read(slug));
    const tracked = list && overviewOf(list);
    const done = yield* unlessDamaged(workDone.read(slug));
    const finished = done && workDoneOverviewOf(done, now);
    const openAsks = Option.isNone(asks)
      ? []
      : (yield* decodeAsks(asks.value).pipe(Effect.orElseSucceed(() => []))).filter(
          (ask) => ask.status === "open",
        );
    return {
      slug,
      name: record.name,
      summary: record.summary,
      ...(record.icon === undefined ? {} : { icon: record.icon }),
      ...(record.color === undefined ? {} : { color: record.color }),
      repos: record.repos,
      ...(record.defaultHost === undefined ? {} : { defaultHost: record.defaultHost }),
      memoryGeneralEnabled: record.memoryGeneralEnabled,
      coordinatorThreadId: record.coordinatorThreadId,
      threadIds: record.threadIds,
      kbStats,
      openAskCount: openAsks.length,
      ...(tracked === undefined ? {} : { responsibilities: tracked }),
      ...(finished === undefined ? {} : { workDone: finished }),
      ...(done === undefined ? {} : { activity: activityOverviewOf(done, now) }),
      reportCount: kbStats.reportCount,
      topicCount: topics.length,
      ...(record.createdAt === undefined ? {} : { createdAt: record.createdAt }),
      updatedAt: record.updatedAt,
    } satisfies TopicProjectSummary;
  });

  const list = records.pipe(
    Effect.flatMap(
      Effect.forEach(
        (record) => Effect.map(summarize(record), (summary) => ({ record, summary })),
        { concurrency: 4 },
      ),
    ),
    Effect.withSpan("TopicProjectStore.list"),
  );

  const get = Effect.fn("TopicProjectStore.get")(function* (slug: string) {
    const record = yield* requireRecord(slug);
    const read = (file: string) =>
      Effect.map(
        guardLinks(slug, file).pipe(
          Effect.flatMap(readText),
          Effect.catchTags({
            TopicProjectInvalidError: () => Effect.succeed(Option.none<string>()),
          }),
        ),
        Option.getOrElse(() => ""),
      );
    const instructions = yield* read(INSTRUCTIONS_FILE);
    const memory = yield* read(MEMORY_FILE);
    return {
      ...(yield* summarize(record)),
      instructions,
      instructionsSha256: topicProjectSha256(instructions),
      memory,
      memorySha256: topicProjectSha256(memory),
      docs: yield* readDocs(slug, "doc"),
      topics: yield* readDocs(slug, "topic"),
      reports: yield* readDocs(slug, "report"),
      keywords: record.keywords,
      autonomy: record.autonomy,
    } satisfies TopicProjectDetail;
  });

  const withLock = <A, E, R>(slug: string, action: Effect.Effect<A, E, R>) => {
    const lock = path.join(root, slug, LOCK_FILE);
    const acquire = Effect.gen(function* () {
      for (let attempt = 0; attempt < LOCK_ATTEMPTS; attempt += 1) {
        const taken = yield* fs.writeFileString(lock, "", { flag: "wx" }).pipe(
          Effect.as(true),
          Effect.catchIf(
            (error) => error.reason._tag === "AlreadyExists",
            () => Effect.succeed(false),
          ),
          Effect.mapError((cause) =>
            isMissing(cause)
              ? new TopicProjectNotFoundError({ slug })
              : new TopicProjectStorageError({ operation: "write", path: lock, cause }),
          ),
        );
        if (taken) return;
        const now = yield* Clock.currentTimeMillis;
        const heldSince = yield* fs.stat(lock).pipe(
          Effect.map((info) => Option.getOrUndefined(info.mtime)?.getTime()),
          Effect.orElseSucceed(() => undefined),
        );
        // Its holder crashed: every critical section is far shorter than the expiry.
        if (heldSince !== undefined && now - heldSince > LOCK_STALE_MS) {
          yield* fs.remove(lock, { force: true }).pipe(Effect.ignore);
        } else {
          yield* Effect.sleep(LOCK_RETRY_DELAY);
        }
      }
      return yield* new TopicProjectStorageError({ operation: "lock", path: lock });
    });
    return Effect.andThen(
      requireRaw(slug),
      inLine.withLock(
        slug,
        Effect.acquireUseRelease(
          acquire,
          () => action,
          () => fs.remove(lock, { force: true }).pipe(Effect.ignore({ log: true })),
        ),
      ),
    );
  };

  /**
   * Projects used to keep their threads in project.json, which every write now clears of them, so
   * this machine's bindings take them over first. Call inside `threadMoves` and before the
   * project's lock: `update` takes the two in that order, and the reverse would deadlock.
   */
  const keepLegacyThreads = Effect.fn("TopicProjectStore.keepLegacyThreads")(function* (
    slug: string,
  ) {
    const bindings = yield* readHostBindings(true);
    if (bindings[slug] !== undefined) return;
    const raw = yield* requireRaw(slug, true);
    const { threadIds, excludedThreadIds, coordinatorThreadId } = yield* toRecord(
      slug,
      raw,
      bindings,
    );
    // A coordinator the user cleared would otherwise come back from topics.json.
    const cleared = raw.coordinatorThreadId === null || excludedThreadIds.length > 0;
    if (threadIds.length === 0 && coordinatorThreadId === null && !cleared) return;
    yield* writeHostBindings({ ...bindings, [slug]: { threadIds, coordinatorThreadId } });
  });

  /** A write inside the project's folder, which ends by patching project.json. */
  const withProjectWrite = <A, E, R>(slug: string, write: Effect.Effect<A, E, R>) =>
    Effect.andThen(threadMoves.withPermits(1)(keepLegacyThreads(slug)), withLock(slug, write));

  /**
   * Call inside the project's lock, after `keepLegacyThreads`. Undefined values remove their key.
   */
  const patchProjectFile = Effect.fn("TopicProjectStore.patchProjectFile")(function* (
    slug: string,
    patch: JsonRecord,
  ) {
    const directory = path.join(root, slug);
    const raw = yield* requireRaw(slug, true);
    const next: JsonRecord = {
      ...raw,
      ...patch,
      threadIds: undefined,
      excludedThreadIds: undefined,
      coordinatorThreadId: undefined,
      updatedAt: yield* timestamp,
    };
    const cleaned = Object.fromEntries(
      Object.entries(next).filter(([, value]) => value !== undefined),
    );
    // Keep the current file if the change would make it unreadable.
    const record = yield* toRecord(slug, cleaned);
    yield* writeJson(
      path.join(directory, FIELDS_BACKUP_FILE),
      Object.fromEntries(
        PORTABLE_OWN_KEYS.flatMap((key) =>
          cleaned[key] === undefined ? [] : [[key, cleaned[key]]],
        ),
      ),
    );
    yield* writeJson(path.join(directory, PROJECT_FILE), cleaned);
    return record;
  });

  const create = Effect.fn("TopicProjectStore.create")(function* (input: TopicProjectCreateInput) {
    const base = input.slug ?? slugFor(input.name);
    let slug = base;
    // T3 Code also keeps repositories it creates here, so a derived name steps past those.
    for (let attempt = 2; yield* exists(path.join(root, slug)); attempt += 1) {
      if (
        input.slug !== undefined ||
        attempt > MAX_FOLDER_ATTEMPTS ||
        Option.isSome(yield* readRaw(slug).pipe(Effect.orElseSucceed(() => Option.none())))
      ) {
        return yield* new TopicProjectExistsError({ slug });
      }
      slug = `${base}-${attempt}`;
    }
    const name = oneLine(input.name);
    const summary = oneLine(input.summary ?? "");
    const createdAt = yield* timestamp;
    // The home of the projects beside it, or this machine for the first one.
    const defaultHost =
      (yield* records).find((record) => record.defaultHost !== undefined)?.defaultHost ??
      NodeOS.hostname().toLowerCase().split(".")[0]!;
    const own = {
      ...(input.icon === undefined ? {} : { icon: input.icon }),
      ...(input.color === undefined ? {} : { color: input.color }),
      memoryGeneralEnabled: input.memoryGeneralEnabled ?? true,
    };
    const project = {
      slug,
      name,
      summary,
      repos: unique(input.repos ?? []),
      defaultHost,
      keywords: normalizeKeywords(input.keywords ?? []),
      autonomy: "",
      ...own,
      createdAt,
      updatedAt: createdAt,
    };
    yield* fs.makeDirectory(root, { recursive: true }).pipe(storage("write", root));
    // Built beside its final place, then renamed, so a half-made project is never listed.
    yield* Effect.scoped(
      Effect.gen(function* () {
        const staging = yield* fs
          .makeTempDirectoryScoped({ directory: root, prefix: ".tmp-" })
          .pipe(storage("write", root));
        const staged = path.join(staging, slug);
        yield* fs.makeDirectory(staged).pipe(storage("write", staged));
        yield* writeText(path.join(staged, INSTRUCTIONS_FILE), input.instructions ?? "");
        yield* writeText(path.join(staged, MEMORY_FILE), input.memory ?? "");
        yield* writeText(path.join(staged, "topics.json"), "{}\n");
        yield* writeText(path.join(staged, "asks.json"), "[]\n");
        yield* writeJson(path.join(staged, FIELDS_BACKUP_FILE), own);
        yield* writeJson(path.join(staged, PROJECT_FILE), project);
        const target = path.join(root, slug);
        yield* fs
          .rename(staged, target)
          .pipe(
            Effect.catch((cause) =>
              Effect.flatMap(exists(target), (taken) =>
                Effect.fail(
                  taken
                    ? new TopicProjectExistsError({ slug })
                    : new TopicProjectStorageError({ operation: "write", path: target, cause }),
                ),
              ),
            ),
          );
      }),
    );
    yield* forgetNesting(slug);
    return yield* get(slug);
  });

  const assign = Effect.fn("TopicProjectStore.assign")(function* (
    slug: string,
    threadId: ThreadId,
    coordinator?: ThreadId | null,
  ) {
    const all = yield* readRecords(true);
    const target = all.find((record) => record.slug === slug);
    if (target === undefined) return yield* new TopicProjectNotFoundError({ slug });
    const bindings: Record<string, HostThreadBinding> = { ...(yield* readHostBindings(true)) };
    for (const project of all) {
      if (project.slug === slug) {
        bindings[project.slug] = {
          threadIds: unique([...project.threadIds, threadId]),
          ...(coordinator !== undefined
            ? { coordinatorThreadId: coordinator }
            : project.coordinatorThreadId !== null
              ? { coordinatorThreadId: project.coordinatorThreadId }
              : {}),
        };
      } else if (project.threadIds.includes(threadId) || project.coordinatorThreadId === threadId) {
        const nextCoordinator =
          project.coordinatorThreadId === threadId ? null : project.coordinatorThreadId;
        bindings[project.slug] = {
          threadIds: without(project.threadIds, threadId),
          ...(nextCoordinator !== null ? { coordinatorThreadId: nextCoordinator } : {}),
        };
      }
    }
    yield* writeHostBindings(bindings);
    return yield* requireRecord(slug);
  });

  const release = Effect.fn("TopicProjectStore.release")(function* (
    slug: string,
    threadId: ThreadId,
  ) {
    const current = yield* requireRecord(slug, true);
    const bindings: Record<string, HostThreadBinding> = { ...(yield* readHostBindings(true)) };
    const nextCoordinator =
      current.coordinatorThreadId === threadId ? null : current.coordinatorThreadId;
    bindings[slug] = {
      threadIds: without(current.threadIds, threadId),
      ...(nextCoordinator !== null ? { coordinatorThreadId: nextCoordinator } : {}),
    };
    yield* writeHostBindings(bindings);
    return yield* requireRecord(slug);
  });

  const assignThread = Effect.fn("TopicProjectStore.assignThread")(function* (
    slug: string,
    threadId: ThreadId,
  ) {
    return yield* summarize(yield* threadMoves.withPermits(1)(assign(slug, threadId)));
  });
  const unassignThread = Effect.fn("TopicProjectStore.unassignThread")(function* (
    slug: string,
    threadId: ThreadId,
  ) {
    return yield* summarize(yield* threadMoves.withPermits(1)(release(slug, threadId)));
  });

  const update = Effect.fn("TopicProjectStore.update")(function* (
    slug: string,
    input: TopicProjectUpdateRequest,
  ) {
    const { coordinatorThreadId } = input;
    const patch: JsonRecord = {
      ...(input.name === undefined ? {} : { name: oneLine(input.name) }),
      ...(input.summary === undefined ? {} : { summary: oneLine(input.summary) }),
      ...(input.icon === undefined ? {} : { icon: input.icon ?? undefined }),
      ...(input.color === undefined ? {} : { color: input.color ?? undefined }),
      ...(input.repos === undefined ? {} : { repos: unique(input.repos) }),
      ...(input.keywords === undefined ? {} : { keywords: normalizeKeywords(input.keywords) }),
      ...(input.memoryGeneralEnabled === undefined
        ? {}
        : { memoryGeneralEnabled: input.memoryGeneralEnabled }),
    };
    yield* threadMoves.withPermits(1)(
      Effect.gen(function* () {
        if (Object.keys(patch).length > 0 || coordinatorThreadId === undefined) {
          yield* keepLegacyThreads(slug);
          yield* withLock(slug, patchProjectFile(slug, patch));
          yield* tellChanged(slug);
        }
        if (coordinatorThreadId !== undefined) {
          if (coordinatorThreadId === null) {
            const current = yield* requireRecord(slug, true);
            const bindings: Record<string, HostThreadBinding> = {
              ...(yield* readHostBindings(true)),
            };
            bindings[slug] = {
              threadIds: [...current.threadIds],
              coordinatorThreadId: null,
            };
            yield* writeHostBindings(bindings);
          } else {
            yield* assign(slug, coordinatorThreadId, coordinatorThreadId);
          }
        }
      }),
    );
    return yield* get(slug);
  });

  const writeIcon: TopicProjectStore["Service"]["writeIcon"] = Effect.fn(
    "TopicProjectStore.writeIcon",
  )(function* (slug, { png, type }) {
    const sha256 = NodeCrypto.createHash("sha256").update(png).digest("hex");
    const icon = topicProjectImageIcon({ type, sha256 });
    const name = iconFileName(sha256.slice(0, 16));
    yield* withProjectWrite(
      slug,
      Effect.gen(function* () {
        const target = yield* guardLinks(slug, name);
        // Beside its place, then renamed, so that nobody is served half an image.
        const staged = `${target}.new`;
        yield* fs
          .remove(staged, { force: true })
          .pipe(
            Effect.andThen(fs.writeFile(staged, png, { flag: "wx" })),
            Effect.andThen(fs.rename(staged, target)),
            storage("write", target),
          );
        yield* patchProjectFile(slug, { icon });
        // Only now that nothing names them.
        const directory = path.join(root, slug);
        yield* fs
          .readDirectory(directory)
          .pipe(
            Effect.flatMap(
              Effect.forEach((file) =>
                ICON_FILE.test(file) && file !== name
                  ? fs.remove(path.join(directory, file))
                  : Effect.void,
              ),
            ),
            Effect.ignore({ log: true }),
          );
      }),
    );
    yield* tellChanged(slug);
  });

  const iconFile = Effect.fn("TopicProjectStore.iconFile")(function* (
    slug: string,
    revision: string,
  ) {
    const raw = yield* readRaw(slug);
    if (Option.isNone(raw)) return Option.none<string>();
    const { icon } = yield* toRecord(slug, raw.value);
    return icon !== undefined && parseTopicProjectImageIcon(icon)?.revision === revision
      ? yield* guardLinks(slug, iconFileName(revision)).pipe(Effect.option)
      : Option.none<string>();
  });

  const remove = Effect.fn("TopicProjectStore.remove")(function* (slug: string) {
    const trashedTo = `.trash/${slug}-${yield* Clock.currentTimeMillis}`;
    const target = path.join(root, trashedTo);
    yield* withLock(
      slug,
      Effect.gen(function* () {
        yield* fs.makeDirectory(path.dirname(target), { recursive: true });
        yield* fs.rename(path.join(root, slug), target);
        yield* fs.remove(path.join(target, LOCK_FILE), { force: true });
      }).pipe(storage("write", target)),
    );
    yield* threadMoves.withPermits(1)(
      Effect.gen(function* () {
        const bindings: Record<string, HostThreadBinding> = { ...(yield* readHostBindings(true)) };
        if (slug in bindings) {
          delete bindings[slug];
          yield* writeHostBindings(bindings);
        }
      }),
    );
    return { slug, trashedTo };
  });

  const writeVersioned = Effect.fn("TopicProjectStore.writeVersioned")(function* (
    slug: string,
    relativePath: string,
    input: { readonly content: string; readonly expectedSha256?: string },
  ) {
    return yield* withProjectWrite(
      slug,
      Effect.gen(function* () {
        const target = yield* guardLinks(slug, relativePath);
        if (input.expectedSha256 !== undefined) {
          const current = Option.map(yield* readText(target), topicProjectSha256);
          const currentSha256 = Option.getOrNull(current);
          if (currentSha256 !== input.expectedSha256.toLowerCase()) {
            return yield* new TopicProjectConflictError({ path: relativePath, currentSha256 });
          }
        }
        yield* writeText(target, input.content);
        yield* patchProjectFile(slug, {});
        return { path: relativePath, sha256: topicProjectSha256(input.content) };
      }),
    );
  });

  const writeInstructions: TopicProjectStore["Service"]["writeInstructions"] = Effect.fn(
    "TopicProjectStore.writeInstructions",
  )(function* (slug, input) {
    return yield* writeVersioned(slug, INSTRUCTIONS_FILE, input);
  });

  const writeMemory: TopicProjectStore["Service"]["writeMemory"] = Effect.fn(
    "TopicProjectStore.writeMemory",
  )(function* (slug, input) {
    const relativePath = input.path ?? MEMORY_FILE;
    const [folder, name, ...rest] = relativePath.split("/");
    const allowed =
      relativePath === MEMORY_FILE ||
      (folder === FOLDERS.topic &&
        name !== undefined &&
        rest.length === 0 &&
        isDocName("topic", name));
    if (!allowed) return yield* new TopicProjectInvalidError({ reason: "memory_path" });
    return yield* writeVersioned(slug, relativePath, input);
  });

  const docPath = Effect.fn("TopicProjectStore.docPath")(function* (
    slug: string,
    kind: TopicProjectDocKind,
    fileName: string,
  ) {
    if (!isDocName(kind, fileName)) {
      return yield* new TopicProjectInvalidError({ reason: "file_name" });
    }
    return yield* guardLinks(slug, `${FOLDERS[kind]}/${fileName}`);
  });

  const readDoc = Effect.fn("TopicProjectStore.readDoc")(function* (
    slug: string,
    kind: TopicProjectDocKind,
    fileName: string,
  ) {
    yield* requireRaw(slug);
    const target = yield* docPath(slug, kind, fileName);
    const doc = (yield* readDocs(slug, kind)).find((candidate) => candidate.fileName === fileName);
    const content = yield* readText(target);
    if (doc === undefined || Option.isNone(content)) {
      return yield* new TopicProjectNotFoundError({ slug, path: `${FOLDERS[kind]}/${fileName}` });
    }
    return { ...doc, content: content.value, sha256: topicProjectSha256(content.value) };
  });

  const writeDoc = Effect.fn("TopicProjectStore.writeDoc")(function* (
    slug: string,
    input: { readonly fileName: string; readonly content: string },
  ) {
    const sizeBytes = Buffer.byteLength(input.content);
    if (sizeBytes > TOPIC_PROJECT_MAX_DOC_BYTES) {
      return yield* new TopicProjectTooLargeError({ limit: "doc_bytes" });
    }
    return yield* withProjectWrite(
      slug,
      Effect.gen(function* () {
        const target = yield* docPath(slug, "doc", input.fileName);
        const docs = yield* readDocs(slug, "doc");
        const replaced = docs.find((doc) => doc.fileName === input.fileName);
        const stats = yield* readKbStats(slug);
        const tokens =
          stats.knowledgeTokens -
          (replaced?.estimatedTokens ?? 0) +
          estimateTopicProjectTokens(sizeBytes);
        if (tokens > TOPIC_PROJECT_MAX_KNOWLEDGE_TOKENS) {
          return yield* new TopicProjectTooLargeError({ limit: "project_tokens" });
        }
        yield* writeText(target, input.content);
        yield* patchProjectFile(slug, {});
        const doc = (yield* readDocs(slug, "doc")).find(
          (candidate) => candidate.fileName === input.fileName,
        );
        if (doc === undefined) {
          return yield* new TopicProjectStorageError({ operation: "write", path: target });
        }
        return { doc, kbStats: yield* readKbStats(slug) };
      }),
    );
  });

  const removeDoc = Effect.fn("TopicProjectStore.removeDoc")(function* (
    slug: string,
    fileName: string,
  ) {
    return yield* withProjectWrite(
      slug,
      Effect.gen(function* () {
        const uploaded = yield* docPath(slug, "doc", fileName);
        const target =
          !(yield* exists(uploaded)) && isDocName("report", fileName)
            ? yield* docPath(slug, "report", fileName)
            : uploaded;
        yield* fs
          .remove(target)
          .pipe(
            Effect.mapError((cause) =>
              isMissing(cause)
                ? new TopicProjectNotFoundError({ slug, path: `${FOLDERS.doc}/${fileName}` })
                : new TopicProjectStorageError({ operation: "write", path: target, cause }),
            ),
          );
        yield* patchProjectFile(slug, {});
        return yield* readKbStats(slug);
      }),
    );
  });

  const search = Effect.fn("TopicProjectStore.search")(function* (
    slug: string,
    input: { readonly query: string; readonly limit?: number },
  ) {
    yield* requireRaw(slug);
    const docs = (yield* Effect.forEach(["doc", "report", "topic"] as const, (kind) =>
      readDocs(slug, kind),
    )).flat();
    return yield* searchTopicProjectDocs({
      docs,
      read: (doc) =>
        readText(path.join(root, slug, doc.id)).pipe(Effect.map(Option.getOrElse(() => ""))),
      ...input,
    });
  });

  const findProjectForThread = Effect.fn("TopicProjectStore.findProjectForThread")(function* (
    threadId: ThreadId,
  ) {
    return Option.fromUndefinedOr(
      (yield* records).find((record) => record.threadIds.includes(threadId)),
    );
  });

  return TopicProjectStore.of({
    records,
    list,
    order,
    reorder,
    nesting,
    nest,
    get,
    create,
    update,
    writeIcon,
    iconFile,
    remove,
    writeInstructions,
    writeMemory,
    listDocs,
    readDoc,
    writeDoc,
    removeDoc,
    computeKbStats,
    search,
    assignThread,
    unassignThread,
    responsibilities: responsibilities.get,
    changeResponsibilities: responsibilities.change,
    workDone: workDone.get,
    changeWorkDone: workDone.change,
    nestingChanges: Stream.fromPubSub(nestingEvents),
    changes: Stream.fromPubSub(changeEvents),
    findProjectForThread,
  });
});

export const layer = Layer.effect(TopicProjectStore, make);
