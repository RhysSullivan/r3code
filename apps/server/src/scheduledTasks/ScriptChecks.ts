import type { ScheduledTaskId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  DEFAULT_SCRIPT_QUESTIONS_PER_DAY,
  DEFAULT_SCRIPT_WAKES_PER_DAY,
  type ScheduledTask,
  type ScheduledTaskScriptUse,
} from "@t3tools/contracts/scheduledTask";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveSelfInvocation, selfInvocationArgs } from "@t3tools/shared/nodeRuntime";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Hex from "effect/encoding/Hex";

import { SCRIPT_TOKEN_ENV } from "../cli/scriptCommands.ts";
import * as ServerConfig from "../config.ts";
import { makeFileMemo } from "../fileMemo.ts";
import { NO_NEWS, ScriptNews, type WholeOutput, withoutLimit } from "./scriptNews.ts";

/** How many long outputs a check keeps besides those that no agent has read yet. */
const KEPT_OUTPUTS = 10;
/** How long they outlive their task: an agent can delete it before it opens the file. */
const OUTPUTS_AFTER_TASK = Duration.days(7);

export type ScriptSpend = "wakes" | "questions";

/** The thread a script acts for: the one whose agent wrote it. */
export interface ScriptAuthor {
  readonly threadId: ThreadId;
  readonly providerInstanceId: ProviderInstanceId;
}

/** A script that is running now, as its token names it. */
export interface ScriptRun {
  readonly runId: string;
  readonly task: Pick<ScheduledTask, "id" | "title" | "schedule">;
  readonly author: ScriptAuthor | null;
}

export class ScriptChecksError extends Schema.TaggedError<ScriptChecksError>()(
  "ScriptChecksError",
  { detail: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return this.detail;
  }
}

export class DailyLimitReached extends Schema.TaggedError<DailyLimitReached>()(
  "DailyLimitReached",
  { kind: Schema.Literals(["wakes", "questions"]), limit: Schema.Int },
) {
  override get message(): string {
    return dailyLimitText(this.kind, this.limit);
  }
}

export const dailyLimitText = (kind: ScriptSpend, limit: number) =>
  `This check reached its limit of ${limit} ${kind === "wakes" ? "wake-ups" : "questions"} a day.`;

// A file from before a field existed is not damaged. Every field added here needs a default.
const AddedLater = Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false)));
const Use = Schema.Struct({
  day: Schema.String,
  wakes: Schema.Int,
  questions: Schema.Int,
  lastCheckedAt: Schema.NullOr(Schema.String),
  lastWokeAt: Schema.NullOr(Schema.String),
  /** The limit this check ran into, until it is turned on again. */
  reached: Schema.NullOr(Schema.Literals(["wakes", "questions"])),
  /** An agent already started today's count over once. */
  agentRestarted: AddedLater,
  /** What the last check came to. Unknown until the first one of a version that notes it. */
  lastResult: Schema.optionalKey(Schema.Literals(["nothing_new", "news", "failed"])),
  lastError: Schema.optionalKey(Schema.String),
});
type Use = typeof Use.Type;
const UseJson = Schema.fromJsonString(Use);
const decodeUse = Schema.decodeEffect(UseJson);
const encodeUse = Schema.encodeEffect(UseJson);
const NewsJson = Schema.fromJsonString(ScriptNews);
const decodeNews = Schema.decodeEffect(NewsJson);
const encodeNews = Schema.encodeEffect(NewsJson);

export const dailyLimits = (schedule: ScheduledTask["schedule"]): Record<ScriptSpend, number> => {
  const set = schedule.type === "webhook" ? undefined : schedule.dailyLimits;
  return {
    wakes: set?.wakes ?? DEFAULT_SCRIPT_WAKES_PER_DAY,
    questions: set?.questions ?? DEFAULT_SCRIPT_QUESTIONS_PER_DAY,
  };
};

/**
 * What each check script keeps between runs: a folder of its own, how often it woke an agent or
 * asked a model today, and, while it runs, the credential that says whose rights it has. Files, not
 * the database: a check can write them every minute, and removing the task removes all of it, its
 * long outputs a week later.
 */
export class ScriptChecks extends Context.Service<
  ScriptChecks,
  {
    /** The environment for one run of the task's script. Its token stops working when `use` ends. */
    readonly running: <A, E, R>(
      run: Omit<ScriptRun, "runId">,
      use: (env: Record<string, string>) => Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E | ScriptChecksError, R>;
    readonly resolve: (token: string) => ScriptRun | undefined;
    /** Counts one wake-up or question, or refuses it because the day's are used up. */
    readonly spend: (
      task: ScriptRun["task"],
      kind: ScriptSpend,
    ) => Effect.Effect<void, DailyLimitReached | ScriptChecksError>;
    /** The limit the task's script ran into in this run, if any. */
    readonly reached: (id: ScheduledTaskId) => ScriptSpend | null;
    /** Notes what a finished check came to, and why when it could not answer. */
    readonly checked: (
      id: ScheduledTaskId,
      result: NonNullable<ScheduledTaskScriptUse["lastCheckResult"]>,
      error?: string,
    ) => Effect.Effect<void, ScriptChecksError>;
    /** What the script reported and no agent has read yet. */
    readonly news: (id: ScheduledTaskId) => Effect.Effect<ScriptNews, ScriptChecksError>;
    readonly changeNews: (
      id: ScheduledTaskId,
      change: (news: ScriptNews) => ScriptNews,
    ) => Effect.Effect<ScriptNews, ScriptChecksError>;
    /** Files the whole of an output that is too long for a message. */
    readonly keepOutput: (
      id: ScheduledTaskId,
      output: string,
      size: Pick<WholeOutput, "bytes" | "partial">,
    ) => Effect.Effect<WholeOutput & { readonly path: string }, ScriptChecksError>;
    readonly use: (
      task: ScriptRun["task"],
    ) => Effect.Effect<ScheduledTaskScriptUse, ScriptChecksError>;
    /**
     * Turns a check on again after a limit, which starts its day's count over. An agent may do that
     * once a day: a script it did not really fix would otherwise never meet its limit.
     */
    readonly turnOn: (
      task: ScriptRun["task"],
      byAgent: boolean,
    ) => Effect.Effect<void, ScriptChecksError>;
    readonly remove: (id: ScheduledTaskId) => Effect.Effect<void>;
  }
>()("t3/scheduledTasks/ScriptChecks") {}

const quoteForSh = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

/** The `t3` a script finds first: this very server's, whatever else the machine has installed. */
const launcherFor = (command: string, args: ReadonlyArray<string>, windows: boolean) =>
  windows
    ? {
        name: "t3.cmd",
        text: `@echo off\r\n"${command}" ${args.map((arg) => `"${arg}" `).join("")}%*\r\n`,
      }
    : {
        name: "t3",
        text: `#!/bin/sh\nexec ${[command, ...args].map(quoteForSh).join(" ")} "$@"\n`,
      };

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const digest = yield* Digest.Digest;
  const random = yield* SecureRandom.SecureRandom;
  const windows = yield* HostProcess.isWindows;
  const self = yield* resolveSelfInvocation();
  const root = path.join(config.stateDir, "script-checks");
  const binDir = path.join(root, "bin");
  const running = new Map<string, ScriptRun>();
  const limited = new Map<ScheduledTaskId, ScriptSpend>();
  // Counting reads, adds and writes one small file.
  const counting = Semaphore.makeUnsafe(1);

  const failed = (detail: string) => (cause: unknown) => new ScriptChecksError({ detail, cause });
  // An id can hold slashes, colons and more characters than a file name may.
  const folderOf = (id: ScheduledTaskId) =>
    digest.digest(Digest.sha256, new TextEncoder().encode(id)).pipe(
      Effect.map((bytes) => path.join(root, Hex.encode(bytes).slice(0, 32))),
      Effect.orDie,
    );

  const installLauncher = yield* Effect.cached(
    Effect.gen(function* () {
      const launcher = launcherFor(self.command, selfInvocationArgs(self, []), windows);
      const target = path.join(binDir, launcher.name);
      yield* writeFileStringAtomically({ filePath: target, contents: launcher.text });
      yield* fs.chmod(target, 0o700);
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.mapError(failed("Could not set up the t3 command for scripts.")),
    ),
  );

  const today = Effect.map(DateTime.nowInCurrentZone, (now) => ({
    day: DateTime.formatIsoDate(now),
    at: DateTime.formatIso(now),
  })).pipe(DateTime.withCurrentZoneLocal);

  const stored = makeFileMemo(
    Effect.fnUntraced(function* (file: string) {
      const text = yield* fs.readFileString(file).pipe(
        Effect.asSome,
        Effect.catchReason("PlatformError", "NotFound", () => Effect.succeedNone),
        Effect.mapError(failed("Could not read how often this check ran today.")),
      );
      if (Option.isNone(text)) return Option.none<Use>();
      return Option.some(
        yield* decodeUse(text.value).pipe(
          Effect.mapError(failed(`The day's count of this check is damaged. Delete ${file}.`)),
        ),
      );
    }),
  );
  const read = Effect.fn("ScriptChecks.read")(function* (
    id: ScheduledTaskId,
    day: string,
    fresh = false,
  ) {
    const use = yield* stored(path.join(yield* folderOf(id), "use.json"), fresh);
    if (Option.isNone(use)) {
      return {
        day,
        wakes: 0,
        questions: 0,
        lastCheckedAt: null,
        lastWokeAt: null,
        reached: null,
        agentRestarted: false,
      } satisfies Use;
    }
    return use.value.day === day
      ? use.value
      : { ...use.value, day, wakes: 0, questions: 0, agentRestarted: false };
  });

  const update = Effect.fn("ScriptChecks.update")(function* (
    id: ScheduledTaskId,
    change: (use: Use, at: string) => Use,
  ) {
    const { day, at } = yield* today;
    const next = change(yield* read(id, day, true), at);
    const text = yield* encodeUse(next).pipe(Effect.orDie);
    yield* writeFileStringAtomically({
      filePath: path.join(yield* folderOf(id), "use.json"),
      contents: text,
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.mapError(failed("Could not save how often this check ran today.")),
    );
    return next;
  }, counting.withPermits(1));

  const storedNews = makeFileMemo(
    Effect.fnUntraced(function* (file: string) {
      const text = yield* fs.readFileString(file).pipe(
        Effect.asSome,
        Effect.catchReason("PlatformError", "NotFound", () => Effect.succeedNone),
        Effect.mapError(failed("Could not read what this check found.")),
      );
      return Option.isNone(text)
        ? NO_NEWS
        : yield* decodeNews(text.value).pipe(
            Effect.mapError(
              failed(`What this check found is damaged. Look at ${file}, then delete it.`),
            ),
          );
    }),
  );
  const newsFile = (id: ScheduledTaskId) =>
    Effect.map(folderOf(id), (folder) => path.join(folder, "news.json"));
  const news = Effect.fn("ScriptChecks.news")(function* (id: ScheduledTaskId) {
    return yield* storedNews(yield* newsFile(id));
  });
  const changeNews = Effect.fn("ScriptChecks.changeNews")(function* (
    id: ScheduledTaskId,
    change: (current: ScriptNews) => ScriptNews,
  ) {
    const file = yield* newsFile(id);
    const current = yield* storedNews(file, true);
    const next = change(current);
    if (next === current) return current;
    if (next.items.length === 0 && next.givenUp.length === 0) {
      yield* fs
        .remove(file, { force: true })
        .pipe(Effect.mapError(failed("Could not clear what this check found.")));
      return NO_NEWS;
    }
    const contents = yield* encodeNews(next).pipe(Effect.orDie);
    yield* writeFileStringAtomically({ filePath: file, contents }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.mapError(failed("Could not keep what this check found.")),
    );
    return next;
  }, counting.withPermits(1));

  const outputDirOf = (folder: string) => path.join(folder, "output");
  const keepOutput = Effect.fn("ScriptChecks.keepOutput")(function* (
    id: ScheduledTaskId,
    output: string,
    size: Pick<WholeOutput, "bytes" | "partial">,
  ) {
    const dir = outputDirOf(yield* folderOf(id));
    const at = String(DateTime.toEpochMillis(yield* DateTime.now)).padStart(15, "0");
    const suffix = (yield* random.uuidV4().pipe(Effect.orDie)).slice(0, 8);
    const file = path.join(dir, `${at}-${suffix}.txt`);
    yield* fs
      .makeDirectory(dir, { recursive: true, mode: 0o700 })
      .pipe(
        Effect.andThen(writeFileStringAtomically({ filePath: file, contents: output })),
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.mapError(failed("Could not keep what this check printed.")),
      );
    // News that waits for an agent names its file, however many came after it.
    const waiting = yield* encodeNews(yield* news(id)).pipe(Effect.orDie);
    yield* fs.readDirectory(dir).pipe(
      Effect.flatMap((names) =>
        Effect.forEach(
          names
            .filter((name) => name.endsWith(".txt"))
            .toSorted()
            .slice(0, -KEPT_OUTPUTS)
            .filter((name) => !waiting.includes(name)),
          (name) => fs.remove(path.join(dir, name), { force: true }),
          { discard: true },
        ),
      ),
      Effect.ignore({ log: "Warn" }),
    );
    return { path: file, ...size };
  });

  /** Removes the outputs that have outlived their task long enough. */
  const removeOldOutputs = Effect.gen(function* () {
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    const removeIfOld = Effect.fnUntraced(
      function* (folder: string) {
        const entries = yield* fs.readDirectory(folder);
        // Every check that still exists has its day's count here too.
        if (entries.length !== 1 || entries[0] !== "output") return;
        const { mtime } = yield* fs.stat(outputDirOf(folder));
        if (Option.isNone(mtime)) return;
        if (now - mtime.value.getTime() > Duration.toMillis(OUTPUTS_AFTER_TASK))
          yield* fs.remove(folder, { recursive: true, force: true });
      },
      Effect.ignore({ log: "Warn" }),
    );
    yield* Effect.forEach(
      yield* fs.readDirectory(root),
      (name) => removeIfOld(path.join(root, name)),
      { discard: true },
    );
  }).pipe(Effect.ignore({ log: "Warn" }));

  return ScriptChecks.of({
    news,
    changeNews,
    keepOutput,
    checked: Effect.fn("ScriptChecks.checked")(function* (id, result, error) {
      const { day } = yield* today;
      const { lastResult, lastError } = yield* read(id, day);
      // A check that finds nothing every minute writes its count once, not twice.
      if (lastResult === result && lastError === error) return;
      yield* update(id, ({ lastError: _, ...use }) => ({
        ...use,
        lastResult: result,
        ...(error === undefined ? {} : { lastError: error }),
      }));
    }),
    running: Effect.fn("ScriptChecks.running")(function* (run, use) {
      yield* installLauncher;
      const state = path.join(yield* folderOf(run.task.id), "state");
      yield* fs
        .makeDirectory(state, { recursive: true, mode: 0o700 })
        .pipe(Effect.mapError(failed("Could not create this check's folder.")));
      const token = Buffer.from(yield* random.randomBytes(32).pipe(Effect.orDie)).toString(
        "base64url",
      );
      const inherited = (yield* HostProcess.Environment).PATH ?? "";
      const env: Record<string, string> = {
        T3_STATE: state,
        T3CODE_HOME: config.baseDir,
        [SCRIPT_TOKEN_ENV]: token,
        PATH: inherited === "" ? binDir : `${binDir}${windows ? ";" : ":"}${inherited}`,
        ...(run.author === null ? {} : { T3CODE_THREAD_ID: run.author.threadId }),
      };
      yield* update(run.task.id, (counted, at) => ({ ...counted, lastCheckedAt: at }));
      const runId = yield* random.uuidV4().pipe(Effect.orDie);
      limited.delete(run.task.id);
      return yield* Effect.acquireUseRelease(
        Effect.sync(() => running.set(token, { ...run, runId })),
        () => use(env),
        () => Effect.sync(() => running.delete(token)),
      );
    }),
    resolve: (token) => running.get(token),
    spend: Effect.fn("ScriptChecks.spend")(function* (task, kind) {
      const limit = dailyLimits(task.schedule)[kind];
      const { reached } = yield* update(task.id, (use, at) =>
        use.reached !== null || use[kind] >= limit
          ? { ...use, reached: use.reached ?? kind }
          : {
              ...use,
              [kind]: use[kind] + 1,
              ...(kind === "wakes" ? { lastWokeAt: at } : {}),
            },
      );
      if (reached !== null) {
        limited.set(task.id, reached);
        return yield* new DailyLimitReached({
          kind: reached,
          limit: dailyLimits(task.schedule)[reached],
        });
      }
    }),
    reached: (id) => limited.get(id) ?? null,
    use: Effect.fn("ScriptChecks.use")(function* (task) {
      const { day } = yield* today;
      const use = yield* read(task.id, day);
      const { retryAt } = yield* news(task.id);
      const limits = dailyLimits(task.schedule);
      return {
        lastCheckedAt: use.lastCheckedAt,
        lastWokeAt: use.lastWokeAt,
        wakesToday: use.wakes,
        wakesPerDay: limits.wakes,
        questionsToday: use.questions,
        questionsPerDay: limits.questions,
        ...(use.lastResult === undefined ? {} : { lastCheckResult: use.lastResult }),
        ...(use.lastError === undefined ? {} : { lastCheckError: use.lastError }),
        ...(retryAt === null ? {} : { retryAt }),
      };
    }),
    turnOn: Effect.fn("ScriptChecks.turnOn")(function* (task, byAgent) {
      const { day } = yield* today;
      const use = yield* read(task.id, day, true);
      if (use.reached === null) return;
      // A raised limit leaves room by itself.
      const startsOver = use[use.reached] >= dailyLimits(task.schedule)[use.reached];
      if (startsOver && byAgent && use.agentRestarted) {
        return yield* new ScriptChecksError({
          detail:
            "This check used up its daily limit twice today, so an agent cannot turn it on again before tomorrow. Tell the user it is off: they can turn it on in Settings → Scheduled tasks.",
        });
      }
      yield* update(task.id, (current) => ({
        ...current,
        reached: null,
        ...(startsOver
          ? { wakes: 0, questions: 0, agentRestarted: current.agentRestarted || byAgent }
          : {}),
      }));
      yield* changeNews(task.id, withoutLimit);
    }),
    remove: Effect.fn("ScriptChecks.remove")(function* (id) {
      limited.delete(id);
      const folder = yield* folderOf(id);
      const entries = yield* fs
        .readDirectory(folder)
        .pipe(Effect.orElseSucceed((): Array<string> => []));
      if (entries.includes("output")) {
        // What it printed is kept from now on, however old it is.
        const now = DateTime.toDate(yield* DateTime.now);
        yield* fs.utimes(outputDirOf(folder), now, now).pipe(Effect.ignore({ log: "Warn" }));
      }
      const doomed = entries.includes("output")
        ? entries.flatMap((name) => (name === "output" ? [] : [path.join(folder, name)]))
        : [folder];
      yield* Effect.forEach(
        doomed,
        (target) => fs.remove(target, { recursive: true, force: true }),
        { discard: true },
      ).pipe(Effect.ignore({ log: "Warn" }));
      yield* removeOldOutputs;
    }),
  });
});

export const layer = Layer.effect(ScriptChecks, make);
