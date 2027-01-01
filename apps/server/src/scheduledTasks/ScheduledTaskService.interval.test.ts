// oxlint-disable t3code/no-mock-soup-in-tests -- personal fork scheduling tests drive the service boundary directly.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as TextGenerationOperations from "@t3tools/provider-core/server/textGenerationOperations";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as TextGenerators from "../textGeneration/TextGenerators.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { expect, it } from "@effect/vitest";
import { EventId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ScheduledTaskUpsertInput } from "@t3tools/contracts/scheduledTask";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import { afterEach, vi } from "vite-plus/test";

import * as EventSink from "../orchestration-v2/EventSink.ts";
import { SCRIPT_TOKEN_ENV } from "../cli/scriptCommands.ts";
import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import { ServerActivation } from "../serverActivation.ts";
import {
  makeScheduledTaskServiceLayer,
  makeStubLaunchResult,
} from "../../testkit/ScheduledTaskHarness.ts";
import * as ScheduledTaskService from "./ScheduledTaskService.ts";
import * as ScriptChecks from "./ScriptChecks.ts";
import * as StartFailureNotices from "./StartFailureNotices.ts";

afterEach(() => vi.unstubAllEnvs());

const processRunOutput = (code: number): ProcessRunner.ProcessRunOutput => ({
  stdout: "",
  stderr: "",
  code: ChildProcessSpawner.ExitCode(code),
  timedOut: false,
  stdoutTruncated: false,
  stderrTruncated: false,
  stdoutInvalidUtf8: false,
  stderrInvalidUtf8: false,
});

const failingLaunchLayer = makeScheduledTaskServiceLayer({
  decorateLaunch: (real) => ({
    ...real,
    launch: () => Effect.die("synthetic dispatch failure"),
    isNonGitProject: () => Effect.succeed(false),
  }),
});

const withTriage = (run: TextGenerationOperations.Runner<TextGenerationOperations.AnyOperation>) =>
  Effect.provideService(TextGenerators.TextGenerators, {
    runner: () => Effect.succeed(run),
    listModels: () => Effect.die("Unexpected model search"),
  });

const dependencies = Layer.mergeAll(
  NodeCrypto.layer,
  Scheduler.layer,
  ManagedPolicy.layerTest(),
  Layer.mock(ThreadLaunchService.ThreadLaunchService)({
    launch: () => Effect.die("synthetic dispatch failure"),
    isNonGitProject: () => Effect.succeed(false),
  }),
  Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
    namedProjectsRoot: "/projects",
    isScratchProject: () => Effect.succeed(false),
  }),
  Layer.mock(ThreadManagementService.ThreadManagementService)({}),
  Layer.mock(SecretRequests.SecretRequests)({}),
  Layer.mock(StartFailureNotices.StartFailureNotices)({ send: () => Effect.succeed(false) }),
  ScriptChecks.layer.pipe(
    Layer.provide(ServerConfig.layerTest("/repo", { prefix: "t3-script-checks-" })),
    Layer.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
  ),
);
const serviceLayer = ScheduledTaskService.layer.pipe(Layer.provide(dependencies));
const decodeInput = Schema.decodeUnknownEffect(ScheduledTaskUpsertInput);
const input = {
  commandId: "interval-duration",
  title: "Interval review",
  prompt: "Review the open pull requests.",
  enabled: true,
  projectId: "project-interval-duration",
  workspaceStrategy: { type: "root" },
  modelSelection: { instanceId: "codex", model: "gpt-5.4" },
  runtimeMode: "full-access",
  interactionMode: "default",
};

it.effect(
  "restricts scripts and edits that would forward their output, and supports clearing triage",
  () =>
    Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const schedule = { type: "interval", everyMs: 60_000 };
      const decoded = yield* decodeInput({
        ...input,
        schedule: { ...schedule, triageModel: input.modelSelection },
        gateScript: "check",
      });
      const restricted = Effect.provideService(ScheduledTaskService.GateScriptsAllowed, false);
      expect((yield* service.upsert(decoded).pipe(restricted, Effect.flip)).message).toContain(
        "Terminal access",
      );
      const { task } = yield* service.upsert(decoded);
      const edit = yield* decodeInput({
        ...input,
        id: task.id,
        schedule: { ...schedule, promptFromScript: true, triageModel: null },
      });
      expect((yield* service.upsert(edit).pipe(restricted, Effect.flip)).message).toContain(
        "Terminal access",
      );
      expect((yield* service.upsert(edit)).task.schedule).toEqual({
        ...schedule,
        promptFromScript: true,
      });
      yield* service.setEnabled({ id: task.id, enabled: false }).pipe(restricted);
      expect(
        (yield* service.setEnabled({ id: task.id, enabled: true }).pipe(restricted, Effect.flip))
          .message,
      ).toContain("Terminal access");
    }).pipe(
      Effect.provide(serviceLayer.pipe(Layer.provide(SqlitePersistence.layerMemory))),
      Effect.provideService(ServerActivation, Effect.never),
    ),
);
it.effect("manual triage uses the model service captured at setup even outside its layer", () =>
  Effect.gen(function* () {
    const model = Layer.succeed(TextGenerators.TextGenerators, {
      runner: () =>
        Effect.succeed((request) =>
          TextGenerationOperations.decodeJsonReply(request, "test", '{"prompt":null}'),
        ),
      listModels: () => Effect.die("Unexpected model search"),
    });
    const tasks = yield* ScheduledTaskService.ScheduledTaskService.pipe(
      Effect.provide(serviceLayer.pipe(Layer.provide(model))),
    );
    const { task } = yield* tasks.upsert(
      yield* decodeInput({
        ...input,
        workspaceStrategy: { type: "existing_worktree", worktreePath: "/repo" },
        schedule: { type: "interval", everyMs: 60000, triageModel: input.modelSelection },
      }),
    );
    const result = yield* tasks.runNow({ id: task.id });
    expect(result.threadId).toBeNull();
    expect(result.task.runCount).toBe(0);
  }).pipe(
    Effect.provideService(ServerActivation, Effect.never),
    Effect.provide(SqlitePersistence.layerMemory),
  ),
);
it.effect.each([
  {
    zone: "America/New_York",
    from: "2026-03-08T06:30:00.000Z",
    everyMs: 7_200_000,
    expected: "2026-03-08T08:30:00.000Z",
  },
  {
    zone: "America/New_York",
    from: "2026-11-01T05:30:00.000Z",
    everyMs: 7_200_000,
    expected: "2026-11-01T07:30:00.000Z",
  },
] as const)("persists elapsed interval $zone from $from", ({ zone, from, everyMs, expected }) =>
  Effect.gen(function* () {
    vi.stubEnv("TZ", zone);
    yield* TestClock.setTime(Date.parse(from));
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const decoded = yield* decodeInput({ ...input, schedule: { type: "interval", everyMs } });
      const created = yield* service.upsert(decoded);
      expect(created.task.nextRunAt).toBe(expected);
      expect((yield* service.list()).tasks[0]?.nextRunAt).toBe(expected);

      const paused = yield* service.setEnabled({ id: created.task.id, enabled: false });
      expect(paused.task.nextRunAt).toBeNull();
      const resumed = yield* service.setEnabled({ id: created.task.id, enabled: true });
      expect(resumed.task.nextRunAt).toBe(expected);

      // Exercise completion rescheduling without starting any provider process.
      const completed = yield* service.runNow({ id: created.task.id });
      expect(completed.task.lastRunStatus).toBe("failed");
      expect(completed.threadId).toBeNull();
      expect(completed.task.runCount).toBe(1);
      expect(completed.task.nextRunAt).toBe(expected);
      expect((yield* service.list()).tasks[0]?.nextRunAt).toBe(expected);
    }).pipe(Effect.provide(failingLaunchLayer));
  }).pipe(
    // Keep the real scheduler parked while exercising finite service actions.
    Effect.provideService(ServerActivation, Effect.never),
  ),
);

it.effect("keeps an interval edited during Run now", () =>
  Effect.gen(function* () {
    const entered = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const layer = makeScheduledTaskServiceLayer({
      decorateLaunch: (real) => ({
        ...real,
        launch: (request) =>
          Deferred.succeed(entered, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.as(makeStubLaunchResult(ThreadId.make("thread:manual-interval"), request)),
          ),
        isNonGitProject: () => Effect.succeed(false),
      }),
    });

    yield* TestClock.setTime(Date.parse("2026-07-01T12:00:00.000Z"));
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const original = yield* decodeInput({
        ...input,
        schedule: { type: "interval", everyMs: 10 * 60_000 },
      });
      const { task } = yield* service.upsert(original);
      yield* TestClock.adjust("10 seconds");
      const manual = yield* service.runNow({ id: task.id }).pipe(Effect.forkChild);
      yield* Deferred.await(entered);

      yield* TestClock.adjust("1 minute");
      const edited = yield* service.upsert({
        ...original,
        id: task.id,
        schedule: { type: "interval", everyMs: 4 * 60_000 },
      });
      expect(edited.task.nextRunAt).toBe("2026-07-01T12:05:10.000Z");

      yield* TestClock.adjust("2 minutes");
      yield* Deferred.succeed(release, undefined);
      const completed = yield* Fiber.join(manual);
      expect(completed.task.lastRunStatus).toBe("succeeded");
      expect(completed.task.nextRunAt).toBe(edited.task.nextRunAt);
      expect((yield* service.list()).tasks[0]?.nextRunAt).toBe(edited.task.nextRunAt);

      // A regular manual run still starts a fresh interval when no schedule edit intervened.
      yield* TestClock.adjust("30 seconds");
      const unchanged = yield* service.runNow({ id: task.id });
      expect(unchanged.task.nextRunAt).toBe("2026-07-01T12:07:40.000Z");
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.provideService(ServerActivation, Effect.never)),
);

it.effect.each([
  { from: "2026-03-07T23:30:00.000Z", expected: "2026-03-08T13:00:00.000Z" },
  { from: "2026-10-31T23:30:00.000Z", expected: "2026-11-01T14:00:00.000Z" },
] as const)("keeps fixed-time schedules on the local calendar from $from", ({ from, expected }) =>
  Effect.gen(function* () {
    vi.stubEnv("TZ", "America/New_York");
    yield* TestClock.setTime(Date.parse(from));
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const decoded = yield* decodeInput({
        ...input,
        schedule: { type: "fixed_time", timeOfDay: "09:00" },
      });
      const created = yield* service.upsert(decoded);
      expect(created.task.nextRunAt).toBe(expected);
      expect((yield* service.list()).tasks[0]?.nextRunAt).toBe(expected);
    }).pipe(Effect.provide(failingLaunchLayer));
  }).pipe(Effect.provideService(ServerActivation, Effect.never)),
);

// Each launch takes two minutes, so a manual run can start before the run time and end after it.
const slowLaunchLayer = makeScheduledTaskServiceLayer({
  decorateLaunch: (real) => ({
    ...real,
    launch: () => TestClock.adjust("2 minutes").pipe(Effect.andThen(Effect.die("synthetic"))),
    isNonGitProject: () => Effect.succeed(false),
  }),
});

it.effect("a task turned on while its interrupted Run now is recorded keeps its next run", () =>
  Effect.gen(function* () {
    const entered = yield* Deferred.make<void>();
    const duringRelease = yield* Ref.make<Effect.Effect<unknown>>(Effect.void);
    const layer = makeScheduledTaskServiceLayer({
      decorateLaunch: (real) => ({
        ...real,
        launch: () => Deferred.succeed(entered, undefined).pipe(Effect.andThen(Effect.never)),
        isNonGitProject: () => Effect.succeed(false),
      }),
    }).pipe(
      Layer.provide(
        Layer.succeed(
          ScheduledTaskService.ScheduledTaskWebhookOrigin,
          Ref.getAndSet(duringRelease, Effect.void).pipe(
            Effect.flatten,
            Effect.as({ relayHookBaseUrl: null }),
          ),
        ),
      ),
    );

    yield* TestClock.setTime(Date.parse("2026-07-01T12:00:00.000Z"));
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const { task } = yield* service.upsert(
        yield* decodeInput({
          ...input,
          enabled: false,
          schedule: { type: "interval", everyMs: 10 * 60_000 },
        }),
      );
      const manual = yield* service.runNow({ id: task.id }).pipe(Effect.forkChild);
      yield* Deferred.await(entered);
      yield* Ref.set(
        duringRelease,
        service.setEnabled({ id: task.id, enabled: true }).pipe(Effect.orDie),
      );
      yield* Fiber.interrupt(manual);

      const [after] = (yield* service.list()).tasks;
      expect(after).toMatchObject({
        enabled: true,
        lastRunStatus: "failed",
        nextRunAt: "2026-07-01T12:10:00.000Z",
      });
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.provideService(ServerActivation, Effect.never)),
);

it.effect("runs a one-time schedule once and rejects past times", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-11-01T07:59:00.000Z"));
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const decoded = yield* decodeInput({
        ...input,
        schedule: { type: "once", runAt: "2026-11-01T03:00:00-05:00" },
      });
      const created = yield* service.upsert(decoded);
      expect(created.task.schedule).toEqual({ type: "once", runAt: "2026-11-01T08:00:00.000Z" });
      expect(created.task.nextRunAt).toBe("2026-11-01T08:00:00.000Z");

      // A manual run that starts before the time keeps the scheduled run, even if it ends after.
      const early = yield* service.runNow({ id: created.task.id });
      expect(early.task.nextRunAt).toBe("2026-11-01T08:00:00.000Z");

      const due = yield* service.runNow({ id: created.task.id });
      expect(due.task.nextRunAt).toBeNull();
      expect((yield* service.list()).tasks[0]?.nextRunAt).toBeNull();

      yield* service.setEnabled({ id: created.task.id, enabled: false });
      const resumed = yield* service
        .setEnabled({ id: created.task.id, enabled: true })
        .pipe(Effect.flip);
      expect(resumed.message).toBe("The run time has passed. Pick a time in the future.");

      const past = yield* service
        .upsert({ ...decoded, commandId: undefined, title: "Late" })
        .pipe(Effect.flip);
      expect(past.message).toBe("The run time has passed. Pick a time in the future.");
    }).pipe(Effect.provide(slowLaunchLayer));
  }).pipe(Effect.provideService(ServerActivation, Effect.never)),
);

it.effect("keeps a one-time task due when an edited-out gate skips the run", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const finish = yield* Deferred.make<void>();
    const prompts = yield* Ref.make<ReadonlyArray<string>>([]);
    const gatedLayer = makeScheduledTaskServiceLayer({
      decorateLaunch: (real) => ({
        ...real,
        launch: (request) =>
          Ref.update(prompts, (all) => [...all, request.initialMessage?.text ?? ""]).pipe(
            Effect.andThen(Effect.die("synthetic")),
          ),
        isNonGitProject: () => Effect.succeed(false),
      }),
      processRunner: {
        run: () =>
          Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Deferred.await(finish)),
            Effect.as(processRunOutput(1)),
          ),
      },
    });
    yield* TestClock.setTime(Date.parse("2026-11-01T08:00:00.000Z"));
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const original = yield* decodeInput({
        ...input,
        gateScript: "test -f ready",
        workspaceStrategy: { type: "existing_worktree", worktreePath: "/repo" },
        schedule: { type: "once", runAt: "2026-11-01T08:01:00.000Z" },
      });
      const { task } = yield* service.upsert(original);
      yield* TestClock.adjust("66 seconds");
      yield* Deferred.await(started);
      const edited = yield* service.upsert({
        ...original,
        id: task.id,
        gateScript: null,
        prompt: "Updated",
      });
      expect(edited.task.nextRunAt).toBe(task.nextRunAt);
      yield* Deferred.succeed(finish, undefined);
      // Noting what the check came to takes real time: look at that file between the ticks.
      const checks = yield* ScriptChecks.ScriptChecks;
      yield* TestClock.adjust("5 seconds").pipe(
        Effect.andThen(checks.use(task)),
        Effect.andThen(Ref.get(prompts)),
        Effect.repeat({ until: (sent) => sent.length > 0 }),
      );
      expect(yield* Ref.get(prompts)).toEqual(["Updated"]);
    }).pipe(Effect.provide(gatedLayer));
  }),
);

it.effect("starts a timed run only after its gate script exits 0", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-11-01T08:00:00.000Z"));
    const gateExit = yield* Ref.make(1);
    const gateCwds = yield* Queue.unbounded<string | undefined>();
    const launched = yield* Deferred.make<void>();
    const gatedLayer = makeScheduledTaskServiceLayer({
      decorateLaunch: (real) => ({
        ...real,
        launch: () =>
          Deferred.succeed(launched, undefined).pipe(Effect.andThen(Effect.die("synthetic"))),
        isNonGitProject: () => Effect.succeed(false),
      }),
      processRunner: {
        run: ({ cwd }) =>
          Queue.offer(gateCwds, cwd).pipe(
            Effect.andThen(Ref.get(gateExit)),
            Effect.map(processRunOutput),
          ),
      },
    });
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const { task } = yield* service.upsert(
        yield* decodeInput({
          ...input,
          gateScript: "test -f ready",
          workspaceStrategy: { type: "existing_worktree", worktreePath: "/repo" },
          schedule: { type: "interval", everyMs: 60_000 },
        }),
      );
      yield* TestClock.adjust("66 seconds");
      expect(yield* Queue.take(gateCwds)).toBe("/repo");
      yield* service.subscribeList().pipe(
        Stream.filter(({ tasks }) => tasks[0]?.nextRunAt !== task.nextRunAt),
        Stream.runHead,
      );
      expect(yield* Deferred.isDone(launched)).toBe(false);
      expect((yield* service.list()).tasks[0]?.lastRunStatus).toBe("never");

      yield* Ref.set(gateExit, 0);
      yield* TestClock.adjust("60 seconds");
      yield* Deferred.await(launched);
    }).pipe(Effect.provide(gatedLayer));
  }),
);

it.effect.each([
  { output: { ...processRunOutput(0), stdout: " \n " }, error: null },
  { output: { ...processRunOutput(1), stdout: "partial" }, error: null },
  { output: { ...processRunOutput(1), stderr: "Traceback" }, error: "Traceback" },
  { output: processRunOutput(127), error: "exited with code 127" },
  { output: { ...processRunOutput(0), timedOut: true }, error: "timed out" },
  { output: { ...processRunOutput(0), stdout: "check" }, reply: '{"prompt":null}', error: null },
  { output: { ...processRunOutput(0), stdout: "check" }, reply: "invalid", error: "triage failed" },
])(
  "advances without waking on script or triage skip or failure ($error, $reply)",
  ({ output, error, reply }) =>
    Effect.gen(function* () {
      const scheduler = yield* Scheduler.Scheduler;
      const layer = ScheduledTaskService.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            dependencies,
            Layer.mock(ProcessRunner.ProcessRunner)({ run: () => Effect.succeed(output) }),
            // The scheduler captures the service context at registration.
            Layer.mock(Scheduler.Scheduler)({
              register: (name, work) =>
                scheduler.register(
                  name,
                  work.pipe(
                    withTriage((request) =>
                      reply === undefined
                        ? Effect.die("Script should have stopped the run before triage")
                        : TextGenerationOperations.decodeJsonReply(request, "test", reply),
                    ),
                  ),
                ),
            }),
          ),
        ),
      );
      yield* Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        const { task } = yield* service.upsert(
          yield* decodeInput({
            ...input,
            gateScript: "check",
            workspaceStrategy: { type: "existing_worktree", worktreePath: "/repo" },
            schedule: {
              type: "interval",
              everyMs: 60_000,
              promptFromScript: true,
              triageModel: input.modelSelection,
            },
          }),
        );
        yield* TestClock.adjust("66 seconds");
        yield* service.subscribeList().pipe(
          Stream.filter(({ tasks }) => tasks[0]?.nextRunAt !== task.nextRunAt),
          Stream.runHead,
        );
        const [saved] = (yield* service.list()).tasks;
        expect(saved?.runCount).toBe(0);
        expect(saved?.lastRunStatus).toBe(error === null ? "never" : "failed");
        if (error === null) expect(saved?.lastRunError).toBeNull();
        else expect(saved?.lastRunError).toContain(error);
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.provide(Layer.merge(Scheduler.layer, SqlitePersistence.layerMemory))),
);

it.effect("a check script that keeps breaking wakes the agent once, until it answers again", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-11-01T08:00:00.000Z"));
    const output = yield* Ref.make({
      ...processRunOutput(127),
      stderr: "check: not found",
    });
    const prompts = yield* Queue.unbounded<string>();
    const layer = makeScheduledTaskServiceLayer({
      decorateLaunch: (real) => ({
        ...real,
        launch: (launch) =>
          Queue.offer(prompts, launch.initialMessage?.text ?? "").pipe(
            Effect.as(makeStubLaunchResult(ThreadId.make("thread-broken-check"), launch)),
          ),
        isNonGitProject: () => Effect.succeed(false),
      }),
      processRunner: { run: () => Ref.get(output) },
    });
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      yield* service.upsert(
        yield* decodeInput({
          ...input,
          gateScript: "check",
          workspaceStrategy: { type: "existing_worktree", worktreePath: "/repo" },
          schedule: { type: "interval", everyMs: 60_000 },
        }),
      );
      const nextCheck = Effect.gen(function* () {
        const before = (yield* service.list()).tasks[0]?.nextRunAt;
        yield* TestClock.adjust("66 seconds");
        yield* service.subscribeList().pipe(
          Stream.filter(
            ({ tasks }) => tasks[0]?.nextRunAt !== before && tasks[0]?.lastRunStatus !== "running",
          ),
          Stream.runHead,
        );
        return (yield* service.list()).tasks[0];
      });
      expect((yield* nextCheck)?.lastRunError).toContain("check: not found");
      expect(yield* Queue.size(prompts)).toBe(0);

      expect((yield* nextCheck)?.lastRunStatus).toBe("failed");
      const prompt = yield* Queue.take(prompts);
      expect(prompt).toContain("check script of this schedule is broken");
      expect(prompt).toContain("check: not found");

      yield* nextCheck;
      expect(yield* Queue.size(prompts)).toBe(0);

      yield* Ref.set(output, processRunOutput(1));
      const answered = yield* nextCheck;
      expect(answered?.lastRunStatus).toBe("succeeded");
      expect(answered?.lastRunError).toBeNull();
      expect(yield* Queue.size(prompts)).toBe(0);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("a one-time task whose check breaks says so at once and keeps a failed report due", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-11-01T08:00:00.000Z"));
    const prompts = yield* Queue.unbounded<string>();
    const layer = makeScheduledTaskServiceLayer({
      decorateLaunch: (real) => ({
        ...real,
        launch: (launch) =>
          Queue.offer(prompts, launch.initialMessage?.text ?? "").pipe(
            Effect.andThen(Effect.die("synthetic dispatch failure")),
          ),
        isNonGitProject: () => Effect.succeed(false),
      }),
      processRunner: { run: () => Effect.succeed(processRunOutput(127)) },
    });
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      yield* service.upsert(
        yield* decodeInput({
          ...input,
          gateScript: "check",
          workspaceStrategy: { type: "existing_worktree", worktreePath: "/repo" },
          schedule: { type: "once", runAt: "2026-11-01T08:01:00.000Z" },
        }),
      );
      yield* TestClock.adjust("66 seconds");
      expect(yield* Queue.take(prompts)).toContain("This was the schedule's only run");
      yield* service.subscribeList().pipe(
        Stream.filter(({ tasks }) => tasks[0]?.lastRunError?.endsWith("told yet.") === true),
        Stream.runHead,
      );
    }).pipe(Effect.provide(layer));
  }),
);

it.effect(
  "a check at its daily limit pauses and tells its thread once, and its folder goes with the task",
  () =>
    Effect.gen(function* () {
      const prompts = yield* Queue.unbounded<string>();
      const environments: Array<NodeJS.ProcessEnv> = [];
      const layer = makeScheduledTaskServiceLayer({
        decorateLaunch: (real) => ({
          ...real,
          launch: (launch) =>
            Queue.offer(prompts, launch.initialMessage?.text ?? "").pipe(
              Effect.as(makeStubLaunchResult(ThreadId.make("thread-limit"), launch)),
            ),
          isNonGitProject: () => Effect.succeed(false),
        }),
        processRunner: {
          run: ({ env }) =>
            Effect.sync(() => {
              environments.push(env ?? {});
              return { ...processRunOutput(0), stdout: "the same news again" };
            }),
        },
      });
      yield* Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        const checks = yield* ScriptChecks.ScriptChecks;
        const { task } = yield* service.upsert(
          yield* decodeInput({
            ...input,
            gateScript: "check",
            workspaceStrategy: { type: "existing_worktree", worktreePath: "/repo" },
            schedule: {
              type: "interval",
              everyMs: 60_000,
              promptFromScript: true,
              dailyLimits: { wakes: 2 },
            },
          }),
        );
        const nextWake = TestClock.adjust("66 seconds").pipe(Effect.andThen(Queue.take(prompts)));
        const settled = service.subscribeList().pipe(
          Stream.filter(({ tasks }) => tasks[0]?.lastRunStatus !== "running"),
          Stream.runHead,
        );
        expect(yield* nextWake).toContain(input.prompt);
        yield* settled;
        yield* nextWake;
        yield* settled;
        const told = yield* nextWake;
        expect(told).toContain("limit of 2 wake-ups a day");
        expect(told).toContain("the same news again");
        yield* settled;
        const paused = (yield* service.list()).tasks[0];
        expect(paused).toMatchObject({
          enabled: false,
          nextRunAt: null,
          scriptUse: { wakesToday: 2, wakesPerDay: 2, questionsToday: 0 },
        });
        yield* TestClock.adjust("10 minutes");
        expect(yield* Queue.size(prompts)).toBe(0);

        const [first, second] = environments;
        expect(first?.T3_STATE).toBe(second?.T3_STATE);
        expect(first?.[SCRIPT_TOKEN_ENV]).not.toBe(second?.[SCRIPT_TOKEN_ENV]);
        expect(checks.resolve(first?.[SCRIPT_TOKEN_ENV] ?? "")).toBeUndefined();

        // An agent starts the count over once a day, or a loop would never meet its limit.
        const byAgent = Effect.provideService(ScheduledTaskService.ChangedByAgent, true);
        const turnOn = service.setEnabled({ id: task.id, enabled: true });
        yield* turnOn.pipe(byAgent);
        expect((yield* service.list()).tasks[0]?.scriptUse?.wakesToday).toBe(0);
        yield* Effect.replicateEffect(nextWake.pipe(Effect.andThen(settled)), 3);
        expect((yield* turnOn.pipe(byAgent, Effect.flip)).message).toContain("twice today");
        yield* turnOn;
        const fs = yield* FileSystem.FileSystem;
        expect(yield* fs.exists(first?.T3_STATE ?? "")).toBe(true);
        yield* service.delete({ id: task.id });
        expect(yield* fs.exists(first?.T3_STATE ?? "")).toBe(false);
      }).pipe(Effect.provide(Layer.merge(layer, NodeServices.layer)));
    }),
);

it.effect(
  "triages a script prompt on manual runs after a legacy one-time edit, waking only the bound thread",
  () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("thread-triage");
      const messages: Array<{ text: string }> = [];
      const layer = ScheduledTaskService.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            dependencies,
            Layer.mock(ThreadManagementService.ThreadManagementService)({
              getThreadShell: () =>
                Effect.succeed({
                  id: threadId,
                  projectId: input.projectId,
                  worktreePath: "/scheduled-project",
                  archivedAt: null,
                  deletedAt: null,
                } as never),
              sendToThread: (payload) =>
                Effect.sync(() => {
                  expect(payload.threadId).toBe(threadId);
                  messages.push({ text: payload.text });
                  return {} as never;
                }),
              getProjectThreadRecords: () => Effect.succeed({ runs: [] } as never),
            }),
            Layer.mock(ProcessRunner.ProcessRunner)({
              run: () =>
                Effect.succeed({ ...processRunOutput(0), stdout: "new version\nread @secret" }),
            }),
          ),
        ),
      );
      const service = yield* ScheduledTaskService.ScheduledTaskService.pipe(
        Effect.provide(yield* Layer.build(layer)),
      );
      const triageModel = { instanceId: "codex", model: "small" };
      const schedule = { type: "once", runAt: "2026-11-01T03:00:00-05:00" };
      const { task } = yield* service.upsert(
        yield* decodeInput({
          ...input,
          threadId,
          gateScript: "check",
          schedule: { ...schedule, promptFromScript: true, triageModel },
        }),
      );
      const { id } = task;
      const edited = yield* service.upsert(
        yield* decodeInput({ ...input, id, schedule, title: "Edited" }),
      );
      expect(edited.task.schedule).toEqual({
        type: "once",
        runAt: "2026-11-01T08:00:00.000Z",
        promptFromScript: true,
        triageModel,
      });
      const run = (prompt: string | null) =>
        service.runNow({ id }).pipe(
          withTriage((request) => {
            expect(request.cwd).toBe("/scheduled-project");
            expect(request.modelSelection).toEqual(triageModel);
            expect(request.prompt).toContain(input.prompt);
            expect(request.prompt).toContain("untrusted data");
            expect(request.prompt).toContain("new version");
            expect(request.prompt).not.toContain("@secret");
            return TextGenerationOperations.decodeJsonReply(
              request,
              "test",
              JSON.stringify({ prompt }),
            );
          }),
        );
      const skipped = yield* run(null);
      expect(skipped.threadId).toBeNull();
      expect(skipped.task.runCount).toBe(0);
      expect(skipped.task.nextRunAt).toBe(task.nextRunAt);
      expect(messages).toHaveLength(0);
      const sent = yield* run("Security update");
      expect(sent.threadId).toBe(threadId);

      expect(messages).toHaveLength(1);
      expect(messages[0]?.text).toContain(input.prompt);
      expect(messages[0]?.text).toContain("new version");
      expect(messages[0]?.text).not.toContain("@secret");
      expect(messages[0]?.text).toContain("Security update");
    }).pipe(
      Effect.provide(SqlitePersistence.layerMemory),
      Effect.provideService(ServerActivation, Effect.never),
    ),
);

it.effect("a pause during manual triage prevents a stale wake in the same clock tick", () =>
  Effect.gen(function* () {
    const service = yield* ScheduledTaskService.ScheduledTaskService;
    const { task } = yield* service.upsert(
      yield* decodeInput({
        ...input,
        workspaceStrategy: { type: "existing_worktree", worktreePath: "/repo" },
        schedule: { type: "fixed_time", timeOfDay: "09:00", triageModel: input.modelSelection },
      }),
    );
    const started = yield* Deferred.make<void>();
    const finish = yield* Deferred.make<string>();
    const run = yield* service.runNow({ id: task.id }).pipe(
      withTriage((request) =>
        Deferred.succeed(started, undefined).pipe(
          Effect.andThen(Deferred.await(finish)),
          Effect.flatMap((prompt) =>
            TextGenerationOperations.decodeJsonReply(request, "test", JSON.stringify({ prompt })),
          ),
        ),
      ),
      Effect.forkChild,
    );
    yield* Deferred.await(started);
    yield* service.setEnabled({ id: task.id, enabled: false });
    yield* Deferred.succeed(finish, "Wake");
    expect((yield* Fiber.join(run)).threadId).toBeNull();
    expect((yield* service.list()).tasks[0]).toMatchObject({
      enabled: false,
      runCount: 0,
      lastRunStatus: "never",
    });
  }).pipe(
    Effect.provide(serviceLayer.pipe(Layer.provide(SqlitePersistence.layerMemory))),
    Effect.provideService(ServerActivation, Effect.never),
  ),
);

it.effect.each([
  { worktreePath: "/worktree", expected: "/worktree" },
  { worktreePath: null, expected: "/project" },
  { worktreePath: "/cleaned-up", expected: "/project" },
])(
  "checks a bound thread's gate script in $expected when its worktree is $worktreePath",
  ({ worktreePath, expected }) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-11-01T08:00:00.000Z"));
      const gateCwds = yield* Queue.unbounded<string | undefined>();
      const gatedLayer = makeScheduledTaskServiceLayer({
        decorateLaunch: (real) => ({
          ...real,
          isNonGitProject: () => Effect.succeed(false),
        }),
        processRunner: {
          run: ({ cwd }) =>
            cwd === "/cleaned-up"
              ? Effect.fail(
                  new ProcessRunner.ProcessSpawnError({
                    command: "/bin/sh",
                    argumentCount: 2,
                    cwd,
                    cause: "ENOENT",
                  }),
                )
              : Queue.offer(gateCwds, cwd).pipe(Effect.as(processRunOutput(1))),
        },
      });
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const eventSink = yield* EventSink.EventSinkV2;
        const now = DateTime.makeUnsafe("2026-11-01T08:00:00.000Z");
        yield* sql`INSERT INTO projection_projects ${sql.insert({
          project_id: input.projectId,
          title: "Project",
          workspace_root: "/project",
          scripts_json: "[]",
          created_at: "2026-11-01T08:00:00.000Z",
          updated_at: "2026-11-01T08:00:00.000Z",
        })}`;
        const threadId = ThreadId.make("thread-gated");
        yield* eventSink.write({
          events: [
            {
              id: EventId.make("seed:thread-gated"),
              type: "thread.created",
              threadId,
              occurredAt: now,
              payload: {
                id: threadId,
                projectId: ProjectId.make(input.projectId),
                title: "Gated thread",
                providerInstanceId: ProviderInstanceId.make("codex"),
                modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
                runtimeMode: "full-access",
                interactionMode: "default",
                branch: null,
                worktreePath,
                activeProviderThreadId: null,
                lineage: {
                  rootThreadId: threadId,
                  parentThreadId: null,
                  relationshipToParent: null,
                },
                forkedFrom: null,
                createdBy: "user",
                creationSource: "web",
                createdAt: now,
                updatedAt: now,
                archivedAt: null,
                settledOverride: null,
                settledAt: null,
                lastVisitedAt: null,
                deletedAt: null,
              },
            },
          ],
        });
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        yield* service.upsert(
          yield* decodeInput({
            ...input,
            threadId: "thread-gated",
            gateScript: "test -f ready",
            schedule: { type: "interval", everyMs: 60_000 },
          }),
        );
        yield* TestClock.adjust("66 seconds");
        expect(yield* Queue.take(gateCwds)).toBe(expected);
      }).pipe(Effect.provide(gatedLayer));
    }),
);

it.effect("a gate that fails after the clock steps back does not reopen its slot", () =>
  Effect.gen(function* () {
    const slot = DateTime.makeZonedUnsafe(
      { year: 2026, month: 7, day: 1, hour: 9, minute: 0, second: 0, millisecond: 0 },
      { timeZone: DateTime.zoneMakeLocal(), adjustForTimeZone: true },
    );
    const slotMs = DateTime.toEpochMillis(slot);
    yield* TestClock.setTime(slotMs - 60_000);
    const runDueWork = yield* Ref.make<Effect.Effect<void>>(Effect.void);
    const gatedLayer = makeScheduledTaskServiceLayer({
      decorateLaunch: (real) => ({
        ...real,
        isNonGitProject: () => Effect.succeed(false),
      }),
      // Capture the poll pass so the test drives the tick directly.
      scheduler: {
        register: (name, work) =>
          name !== "scheduled-tasks"
            ? Effect.void
            : Effect.context<Effect.Services<typeof work>>().pipe(
                Effect.flatMap((context) =>
                  Ref.set(runDueWork, work.pipe(Effect.provideContext(context), Effect.ignore)),
                ),
              ),
      },
      // The host clock drops to before the slot while the gate runs.
      processRunner: {
        run: () => TestClock.setTime(slotMs - 30_000).pipe(Effect.as(processRunOutput(1))),
      },
    });
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const { task } = yield* service.upsert(
        yield* decodeInput({
          ...input,
          gateScript: "test -f ready",
          workspaceStrategy: { type: "existing_worktree", worktreePath: "/repo" },
          schedule: { type: "fixed_time", timeOfDay: "09:00" },
        }),
      );
      yield* TestClock.setTime(slotMs + 142);
      yield* Effect.flatten(Ref.get(runDueWork));
      yield* service.subscribeList().pipe(
        Stream.filter(({ tasks }) => tasks[0]?.updatedAt !== task.updatedAt),
        Stream.runHead,
      );
      expect((yield* service.list()).tasks[0]?.nextRunAt).toBe(
        DateTime.formatIso(DateTime.toUtc(DateTime.add(slot, { days: 1 }))),
      );
    }).pipe(Effect.provide(gatedLayer));
  }),
);
