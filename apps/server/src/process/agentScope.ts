// oxlint-disable effecttsgo/node-builtin-import -- unit names and RAM size come from the host.
import * as NodeCrypto from "node:crypto";

import {
  AGENT_LAUNCH_UNIT_VARIABLE,
  type AgentControlGroups,
  type AgentMemoryKill,
  type AgentMemoryLimits,
  type AgentProcess,
  AgentScope,
  agentScopeCommand,
  type AgentScopeRegistration,
  type AgentScopeShape,
  type AgentSystemdScope,
} from "@t3tools/shared/AgentScope";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveCommandPath } from "@t3tools/shared/shell";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FiberMap from "effect/FiberMap";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as MacProcessEnvironment from "./macProcessEnvironment.ts";
import * as ProviderProcesses from "./providerProcesses.ts";
import { type WindowsKillJob, windowsKillJob } from "./windowsJob.ts";

const AGENT_SLICE = "app-t3code-agents.slice";
// Owns every agent slice and competes with the server's unit or scope under app.slice.
const AGENTS_PARENT_SLICE = "app-t3code.slice";
// The usual weights, set because systemd keeps earlier ones: the server's own is higher. Lower ones
// would slow the server too, as an agent that gets no CPU can hold a kernel lock the server waits
// for. TasksMax keeps agents below logind's 33% per-user task limit, leaving forks for the server.
const AGENTS_PARENT_PROPERTIES = ["CPUWeight=100", "IOWeight=100", "TasksMax=25%"];

/**
 * Where systemd puts a slice of this user's manager, for when the manager itself cannot say.
 * `a-b.slice` lies inside `a.slice`.
 */
export function userSliceControlGroup(slice: string, uid: number): string {
  const names = slice.replace(/\.slice$/, "").split("-");
  const parents = names.map((_, index) => `${names.slice(0, index + 1).join("-")}.slice`);
  return ["", "user.slice", `user-${uid}.slice`, `user@${uid}.service`, ...parents].join("/");
}

export function ownedAgentSlice(stateDir: string): string {
  const hash = NodeCrypto.createHash("sha256").update(stateDir).digest("hex").slice(0, 12);
  return `app-t3code-agents-${hash}.slice`;
}

const GiB = 1024 ** 3;

const SESSION_LIMIT_VARIABLE = "T3CODE_AGENT_SESSION_MEMORY_GB";
const SHARED_LIMIT_VARIABLE = "T3CODE_AGENTS_MEMORY_GB";

/** A size in GiB from the environment; undefined when it is unset or not a positive number. */
function memoryOverride(environment: NodeJS.ProcessEnv, name: string): number | undefined {
  const gib = Number(environment[name]?.trim() || Number.NaN);
  return Number.isFinite(gib) && gib > 0 ? Math.max(1, Math.floor(gib * GiB)) : undefined;
}

/**
 * All agents together leave a third of RAM to the server and to whatever else the host runs.
 * One session gets a third of RAM, so a runaway process cannot take the others' share, but on
 * small hosts at least the 16 GiB a large build needs.
 */
function agentMemoryLimits(totalBytes: number, environment: NodeJS.ProcessEnv): AgentMemoryLimits {
  const shared =
    memoryOverride(environment, SHARED_LIMIT_VARIABLE) ?? Math.floor((totalBytes * 2) / 3);
  const session =
    memoryOverride(environment, SESSION_LIMIT_VARIABLE) ??
    Math.max(Math.floor(totalBytes / 3), 16 * GiB);
  return { shared, session: Math.min(session, shared) };
}

export interface ScopeState {
  readonly loadState: string;
  readonly activeState: string;
  readonly result: string;
  readonly oomPolicy: string;
  readonly oomKills: number | undefined;
  readonly populated: boolean | undefined;
  readonly controlGroup: string;
}

/** Pipes can close before systemd records oom-kill; stopping, empty or OOM-counted scopes remain pending. */
function classifyScope(state: ScopeState): "oom-killed" | "gone" | "running" | "stopping" {
  if (state.result === "oom-kill") return "oom-killed";
  if (
    state.loadState !== "loaded" ||
    state.activeState === "inactive" ||
    state.activeState === "failed"
  ) {
    return "gone";
  }
  // A continuing scope records no OOM result, so there is none to wait for.
  if (state.oomPolicy === "continue") {
    return state.activeState === "deactivating" || state.populated === false ? "gone" : "running";
  }
  if (
    state.activeState === "deactivating" ||
    (state.oomKills ?? 0) > 0 ||
    state.populated === false
  ) {
    return "stopping";
  }
  return "running";
}

function parseKeyValues(text: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const line of text.split("\n")) {
    const index = line.indexOf("=");
    if (index > 0) values.set(line.slice(0, index), line.slice(index + 1).trim());
  }
  return values;
}

function parseCgroupCounter(text: string, key: string): number | undefined {
  const match = new RegExp(`^${key} (\\d+)$`, "m").exec(text);
  return match === null ? undefined : Number(match[1]);
}

// systemd's default 90 s stop timeout would outlast our leftover-agent wait.
// Delegation lets rootless containers (Podman, kind) manage their own cgroups.
const SCOPE_OPTIONS = ["--property=TimeoutStopSec=10s", "--property=Delegate=yes"];
// An emptied OOMPolicy=continue scope unloads as a success and takes memory.events with it.
// This sleeper keeps it loaded until stop() has read the count. System directories come
// first so a hung mount in the inherited PATH cannot stall the launch.
const HOLD_SCRIPT = [
  "PATH=/usr/bin:/bin${PATH:+:$PATH} setsid sleep 2147483647 </dev/null >/dev/null 2>&1 &",
  'exec "$@"',
].join("\n");
// SD_MESSAGE_UNIT_OOMD_KILL, which the user manager logs for a unit systemd-oomd killed.
const OOMD_KILL_MESSAGE_ID = "d989611b15e44c9dbf31e3c81256e4ed";
// The desktop app and the service launcher SIGKILL the server 5 s after asking it to quit.
const SHUTDOWN_STOP_GRACE = "2 seconds";
const LEFTOVER_AGENTS_GRACE = "2 seconds";
// Past TimeoutStopSec, when systemd has killed whatever ignored the stop.
const STOPPED_UNIT_RETENTION = "15 seconds";
const STOP_RETRY_INTERVAL = "5 seconds";
const STOP_RETRY_ATTEMPTS = 5;
const PROBE_TIMEOUT = "30 seconds";
// One process answers for many threads here. With the 100 that every thread's own agent has, it
// falls behind on a busy machine: after a restart, hundreds of threads can wait minutes for it.
const SHARED_AGENT_CPU_WEIGHT = 2000;
const SPARE_GROUP_WAIT = "20 seconds";
const PROBE_ATTEMPTS = 4;
const MANAGER_HANGS = /timed out|not connected|disconnected|reset by peer|broken pipe/i;
const OOM_POLICY_VERSION = 253;
const STOPPING_POLL_INTERVAL = "100 millis";
const STOPPING_POLL_ATTEMPTS = 20;
const CLEAR_FAILED_INTERVAL = "1 second";
const CLEAR_FAILED_ATTEMPTS = 120;
const MAX_TRACKED_THREADS = 500;
// A killed process with much memory stays listed for a moment, and the agent can be the victim.
const MEMORY_KILL_SETTLE = "1 second";
// Something that restarts and is killed again must not flood the agent.
const MEMORY_KILL_INTERVAL = "1 minute";
// systemd-run creates the scope only after the launch has a PID.
const SCOPE_START_POLL = { schedule: Schedule.spaced("250 millis"), times: 120 } as const;
// The kernel rounds a limit down to its page size, 64 KiB at most.
const MAX_PAGE_BYTES = 64 * 1024;

const unitName = (name: string, suffix: string) =>
  `t3code-${name}-${NodeCrypto.randomUUID().slice(0, 8)}.${suffix}`;

const agentOfUnit = (unit: string) => /^t3code-(.+)-[0-9a-f]{8}\.scope$/.exec(unit)?.[1];

// A job is created only once the agent runs, so a unit that is never held costs nothing.
function makeWindows(): AgentScopeShape {
  const jobs = new Map<string, WindowsKillJob>();
  return {
    ...AgentScope.defaultValue(),
    wrap: ({ command, args, name }) =>
      Effect.sync(() => ({ command, args, unit: unitName(name, "job") })),
    hold: (unit, pid) =>
      Effect.sync(() => {
        const existing = jobs.get(unit);
        if (existing) {
          existing.add(pid);
          return;
        }
        const job = windowsKillJob(pid);
        if (job !== undefined) jobs.set(unit, job);
      }),
    windowsJobPids: (unit) => jobs.get(unit)?.pids() ?? [],
    stop: (unit, options) => {
      const stopJob = Effect.sync(() => {
        const job = jobs.get(unit);
        jobs.delete(unit);
        job?.stop();
      });
      return options?.stopDelay === undefined ? stopJob : Effect.delay(stopJob, options.stopDelay);
    },
  };
}

// macOS has no scope or job to hold a process tree. A launch is marked with this variable
// instead: its descendants inherit it, and keep it once launchd adopts them.
const MAC_UNIT_VARIABLE = "T3CODE_AGENT_SCOPE_UNIT";
// One pass serves every agent that ended meanwhile, after their jobs had time to end themselves.
const MAC_REAP_DELAY = "2 seconds";
const MAC_TERMINATE_GRACE = "2 seconds";
const MAC_READ_CHUNK = 64;

/**
 * Whether an executable is an app the user sees, as opposed to a job. A runtime in a framework's
 * helper bundle is a job: `Python3.framework/…/Python.app/Contents/MacOS/Python`, also under
 * `Xcode.app`.
 */
export function isMacApp(executable: string): boolean {
  return /\.app\/Contents\/MacOS\/[^/]+$/i.test(executable) && !/\.framework\//i.test(executable);
}

type MacProcessTable = ReadonlyMap<number, { readonly ppid: number; readonly startedAt: number }>;

/** Parses the C-locale, UTC output of `ps -o pid=,ppid=,lstart=`. */
function parseMacProcessTable(table: string): MacProcessTable {
  const rows = new Map<number, { readonly ppid: number; readonly startedAt: number }>();
  for (const line of table.split("\n")) {
    const [pid, ppid, ...started] = line.trim().split(/\s+/);
    const startedAt = Date.parse(`${started.join(" ")} GMT`);
    if (!Number.isNaN(startedAt)) rows.set(Number(pid), { ppid: Number(ppid), startedAt });
  }
  return rows;
}

/** A process and its ancestors, up to the one launchd runs. */
function macLineage(table: MacProcessTable, pid: number): ReadonlyArray<number> {
  const lineage = [pid];
  for (;;) {
    const parent = table.get(lineage.at(-1)!)?.ppid;
    if (parent === undefined || parent === 1 || !table.has(parent) || lineage.includes(parent))
      return lineage;
    lineage.push(parent);
  }
}

/**
 * The processes of every tree whose root launchd runs and that started since `since`. What an
 * ended agent left is among them: launchd adopts it, and it is younger than the agent.
 */
export function macTreesStartedSince(table: MacProcessTable, since: number): ReadonlyArray<number> {
  return [...table.keys()].filter((pid) => {
    const root = table.get(macLineage(table, pid).at(-1)!)!;
    return root.ppid === 1 && root.startedAt >= since;
  });
}

/**
 * The marked processes to stop, with the children they started. An app the agent opened stays,
 * with everything under it, even when a job launched it and still waits for it. So does a process
 * whose executable, or an ancestor's, cannot be read.
 */
export function selectMacJobs(
  table: MacProcessTable,
  marked: ReadonlyArray<number>,
  executables: ReadonlyMap<number, string>,
): ReadonlyArray<number> {
  const isJob = (pid: number) => {
    const executable = executables.get(pid);
    return executable !== undefined && !isMacApp(executable);
  };
  const jobs = new Set(marked.filter((pid) => macLineage(table, pid).every(isJob)));
  // SIP hides the environment of Apple's own tools, such as a `/bin/sleep` a job waits on.
  const children = Map.groupBy(table, ([, row]) => row.ppid);
  for (const parent of jobs) {
    for (const [pid] of children.get(parent) ?? []) if (isJob(pid)) jobs.add(pid);
  }
  return [...jobs];
}

const makeMac = Effect.gen(function* () {
  const clock = yield* Clock.Clock;
  const runner = yield* ProcessRunner.ProcessRunner;
  const layerScope = yield* Effect.scope;
  const roots = new Map<number, AgentProcess>();
  /** When each running unit was launched, then when each ended unit was, until the next pass. */
  const launched = new Map<string, number>();
  const ended = new Map<string, number>();
  let passScheduled = false;

  // Each read is a synchronous sysctl, so a long list is read in parts between other work.
  const readLaunches = (pids: ReadonlyArray<number>) =>
    Effect.forEach(Arr.chunksOf(pids, MAC_READ_CHUNK), (chunk) =>
      MacProcessEnvironment.readMacProcessLaunches(chunk, MAC_UNIT_VARIABLE).pipe(
        Effect.tap(() => Effect.yieldNow),
      ),
    ).pipe(Effect.map((parts) => new Map(parts.flatMap((part) => [...part]))));

  const signal = (pids: ReadonlyArray<number>, name: NodeJS.Signals) => {
    for (const pid of pids) {
      try {
        process.kill(pid, name);
      } catch {}
    }
  };

  const listProcesses = runner
    .run({
      command: "/bin/ps",
      args: ["-x", "-o", "pid=,ppid=,lstart="],
      env: { LC_ALL: "C", TZ: "UTC0" },
      timeout: "5 seconds",
    })
    .pipe(
      Effect.map((listed) => (listed.code === 0 ? parseMacProcessTable(listed.stdout) : undefined)),
      Effect.orElseSucceed(() => undefined),
    );

  const reap = Effect.fn("agentScope.reapMacJobs")(function* (
    units: ReadonlyMap<string, number>,
    grace = true,
  ) {
    if (units.size === 0) return;
    const table = yield* listProcesses;
    if (table === undefined) return;
    // `lstart` has whole seconds.
    const since = Math.min(...units.values()) - 1000;
    const candidates = macTreesStartedSince(table, since).filter((pid) => pid !== process.pid);
    const launches = yield* readLaunches(candidates);
    const marked = candidates.filter((pid) => units.has(launches.get(pid)?.value ?? ""));
    if (marked.length === 0) return;
    const jobs = selectMacJobs(
      table,
      marked,
      new Map([...launches].map(([pid, launch]) => [pid, launch.executable])),
    );
    if (jobs.length === 0) return;

    yield* Effect.logInfo("Stopping processes an agent left running", {
      units: [...units.keys()],
      pids: jobs,
    });
    signal(jobs, "SIGTERM");
    if (!grace) return;
    yield* Effect.sleep(MAC_TERMINATE_GRACE);
    // A pid may be another process by now: only one that started before the pass is the same.
    const remaining = yield* listProcesses;
    signal(
      jobs.filter((pid) => remaining?.get(pid)?.startedAt === table.get(pid)?.startedAt),
      "SIGKILL",
    );
  });

  const takeEnded = () => {
    passScheduled = false;
    const units = new Map(ended);
    ended.clear();
    return units;
  };
  // Agents the server closes while it shuts down have no later pass. Shutdown does not wait
  // for their jobs to end.
  yield* Effect.addFinalizer(() => reap(takeEnded(), false));

  return {
    ...AgentScope.defaultValue(),
    processes: {
      roots,
      register(pid, agent, threadId) {
        const entry = { agent, threadId, registeredAt: clock.currentTimeMillisUnsafe() };
        roots.set(pid, entry);
        return () => {
          if (roots.get(pid) === entry) roots.delete(pid);
        };
      },
    },
    wrap: ({ command, args, name }) =>
      Effect.sync(() => {
        // Only the ACP runtime launches with `env`; nothing else would carry the marker.
        if (name !== "acp") return { command, args };
        const unit = `t3code-${name}-${NodeCrypto.randomUUID()}.launch`;
        launched.set(unit, clock.currentTimeMillisUnsafe());
        return { command, args, unit, env: { [MAC_UNIT_VARIABLE]: unit } };
      }),
    // Returns at once: closing a session never waits for the process table.
    stop: Effect.fn("AgentScope.stop")(function* (unit) {
      const launchedAt = launched.get(unit);
      if (launchedAt === undefined) return;
      launched.delete(unit);
      ended.set(unit, launchedAt);
      if (passScheduled) return;
      passScheduled = true;
      yield* Effect.sleep(MAC_REAP_DELAY).pipe(
        Effect.andThen(Effect.uninterruptible(Effect.suspend(() => reap(takeEnded())))),
        Effect.forkIn(layerScope),
      );
    }),
  } satisfies AgentScopeShape;
});

export const make = Effect.gen(function* () {
  const platform = yield* HostProcess.Platform;
  if (platform === "win32") return makeWindows();
  if (platform === "darwin") return yield* makeMac;
  if (platform !== "linux") return AgentScope.defaultValue();

  const runner = yield* ProcessRunner.ProcessRunner;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const hostEnvironment = yield* HostProcess.Environment;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const { hasOtherLiveOwner } = yield* ProviderProcesses.ProviderProcesses;
  const totalMemoryBytes = yield* HostProcess.TotalMemoryBytes;
  const ownedSlice = ownedAgentSlice(stateDir);
  const layerScope = yield* Effect.scope;

  const resolve = (command: string, env: NodeJS.ProcessEnv) =>
    resolveCommandPath(command, { env }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.provideService(HostProcess.Platform, platform),
    );

  // systemd-run does not search the caller's cwd, so anchor a relative path to it. Keep ".."
  // as spelled: collapsing it would skip a symlinked parent directory.
  const anchor = (resolved: string) =>
    path.isAbsolute(resolved) ? resolved : `${process.cwd()}${path.sep}${resolved}`;

  // Termux and similar hosts have no /bin/sh, only an `sh` on PATH. Launcher
  // scripts put it in a shebang, which needs an absolute path.
  const shell = (yield* fileSystem.exists("/bin/sh").pipe(Effect.orElseSucceed(() => false)))
    ? "/bin/sh"
    : anchor((yield* resolve("sh", hostEnvironment)) ?? "/bin/sh");

  const run = (command: string, args: ReadonlyArray<string>) =>
    runner.run({ command, args, timeout: "5 seconds" }).pipe(Effect.option);

  const memoryLimits = () => agentMemoryLimits(totalMemoryBytes(), hostEnvironment);
  for (const name of [SESSION_LIMIT_VARIABLE, SHARED_LIMIT_VARIABLE]) {
    if (hostEnvironment[name]?.trim() && memoryOverride(hostEnvironment, name) === undefined) {
      yield* Effect.logWarning("Ignoring an agent memory limit that is not a positive number", {
        name,
      });
    }
  }

  const readCgroupFile = (controlGroup: string, file: string) =>
    fileSystem
      .readFileString(path.join("/sys/fs/cgroup", controlGroup, file))
      .pipe(Effect.orElseSucceed(() => ""));

  let sliceControlGroup: string | undefined;
  /** Undefined until the first agent starts the slice. */
  const findSliceControlGroup = Effect.fn("agentScope.findSliceControlGroup")(function* (
    systemctl: string,
  ) {
    if (sliceControlGroup === undefined) {
      const shown = yield* run(systemctl, [
        "--user",
        "show",
        AGENT_SLICE,
        "--property=ControlGroup",
      ]);
      const controlGroup =
        shown._tag === "Some" ? parseKeyValues(shown.value.stdout).get("ControlGroup") : undefined;
      if (controlGroup) sliceControlGroup = controlGroup;
    }
    return sliceControlGroup;
  });

  /** Without the manager, and with every group inside. Fails for a group that is gone. */
  const killControlGroup = (group: string) =>
    fileSystem.writeFileString(path.join(group, "cgroup.kill"), "1").pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
  const ownedSliceGroup = userSliceControlGroup(ownedSlice, process.getuid?.() ?? 0);

  // Old agents keep their scopes when the server is killed, and the restarted
  // server resumes their sessions. Stop them first, so two copies of one
  // session never work in the same worktree.
  const stopLeftoverAgents = Effect.fn("agentScope.stopLeftoverAgents")(function* (
    systemctl: string,
  ) {
    if (hasOtherLiveOwner) return;
    const shown = yield* run(systemctl, [
      "--user",
      "show",
      ownedSlice,
      "--property=ActiveState,ControlGroup",
    ]);
    const answered = shown._tag === "Some" && shown.value.code === 0;
    const values = parseKeyValues(answered ? shown.value.stdout : "");
    const state = values.get("ActiveState");
    // One that the last server's stop has not finished yet still has agents in it.
    if (answered && state !== "active" && state !== "deactivating") return;
    const controlGroup = values.get("ControlGroup") || ownedSliceGroup;
    const populated = readCgroupFile(controlGroup, "cgroup.events").pipe(
      Effect.map((events) => parseCgroupCounter(events, "populated")),
    );
    const before = yield* populated;
    if (before === 0 || (before === undefined && !answered)) return;
    yield* Effect.logWarning("Stopping agents left by a previous server", { slice: ownedSlice });
    // Uninterruptible: a write still under way once new agents run there would kill those.
    const kill = Effect.uninterruptible(
      killControlGroup(path.join("/sys/fs/cgroup", controlGroup)),
    );
    // Their server already asked them to stop. One slow process among hundreds would otherwise
    // hold up every start by the ten seconds that a scope allows.
    const lateKill = yield* kill.pipe(Effect.delay(LEFTOVER_AGENTS_GRACE), Effect.forkChild);
    const stopped = answered
      ? yield* runner
          .run({ command: systemctl, args: ["--user", "stop", ownedSlice], timeout: "30 seconds" })
          .pipe(Effect.option)
      : undefined;
    yield* Fiber.interrupt(lateKill);
    // The manager may hang, or say that it stopped them when it did not.
    let left = yield* populated;
    if (left === 1 && (yield* kill)) {
      const emptied = yield* populated.pipe(
        Effect.repeat({ until: (still) => still !== 1, schedule: Schedule.spaced("100 millis") }),
        Effect.timeoutOption("10 seconds"),
      );
      left = emptied._tag === "Some" ? 0 : 1;
    }
    // Without cgroup v2 only the manager can tell.
    const stopFailed = stopped?._tag !== "Some" || stopped.value.code !== 0;
    if (left === 1 || (left === undefined && stopFailed)) {
      yield* Effect.logWarning("Could not stop agents left by a previous server", {
        slice: ownedSlice,
        stderr: stopped?._tag === "Some" ? stopped.value.stderr.trim() : undefined,
      });
    }
  });

  const findSystemd = Effect.fn("agentScope.findSystemd")(function* () {
    const runtimeDir = hostEnvironment.XDG_RUNTIME_DIR;
    if (runtimeDir === undefined || runtimeDir.length === 0) {
      yield* Effect.logInfo("Agent scopes are off: XDG_RUNTIME_DIR is not set");
      return undefined;
    }
    const systemdRun = yield* resolve("systemd-run", hostEnvironment);
    const systemctl = yield* resolve("systemctl", hostEnvironment);
    const busctl = (yield* resolve("busctl", hostEnvironment)) ?? undefined;
    if (systemdRun === null || systemctl === null) {
      yield* Effect.logInfo("Agent scopes are off: systemd-run or systemctl not found");
      return undefined;
    }
    return { systemdRun, systemctl, busctl, runtimeDir };
  });

  const setUpScopes = Effect.fn("agentScope.setUpScopes")(function* ({
    systemdRun,
    systemctl,
    busctl,
    runtimeDir,
  }: {
    readonly systemdRun: string;
    readonly systemctl: string;
    readonly busctl: string | undefined;
    readonly runtimeDir: string;
  }) {
    // On a full host the manager can hang for minutes. Agents wait for it here: without scopes they
    // would run on what is set aside for the server, and stay there until its next start.
    const probe = (options: ReadonlyArray<string>) =>
      runner
        .run({
          command: systemdRun,
          args: [
            "--user",
            "--scope",
            "--quiet",
            "--collect",
            `--slice=${AGENT_SLICE}`,
            ...options,
            "--",
            "true",
          ],
          timeout: PROBE_TIMEOUT,
        })
        .pipe(
          Effect.option,
          Effect.map((result) =>
            result._tag === "None" || MANAGER_HANGS.test(result.value.stderr)
              ? "hangs"
              : result.value.code === 0,
          ),
          Effect.repeat({
            while: (answer) => answer === "hangs",
            schedule: Schedule.spaced(STOP_RETRY_INTERVAL),
            times: PROBE_ATTEMPTS,
          }),
        );
    // Scopes take OOMPolicy from systemd 253; older managers still get scopes.
    const probed = yield* probe([...SCOPE_OPTIONS, "--property=OOMPolicy=stop"]);
    // A manager that hangs is there, and its version says the rest.
    const supportsOomPolicy =
      probed === "hangs"
        ? yield* run(systemctl, ["--version"]).pipe(
            Effect.map(
              (shown) =>
                shown._tag === "Some" &&
                Number(/^systemd (\d+)/.exec(shown.value.stdout)?.[1]) >= OOM_POLICY_VERSION,
            ),
          )
        : probed;
    if (probed === false && (yield* probe(SCOPE_OPTIONS)) === false) {
      yield* Effect.logInfo("Agent scopes are off: no systemd user manager");
      return undefined;
    }
    const setProperties = Effect.fn("agentScope.setProperties")(function* (
      slice: string,
      properties: ReadonlyArray<string>,
    ) {
      const result = yield* run(systemctl, [
        "--user",
        "set-property",
        "--runtime",
        slice,
        ...properties,
      ]);
      if (result._tag === "Some" && result.value.code === 0) return true;
      yield* Effect.logWarning("Could not set resource limits on an agents slice", {
        slice,
        properties,
        stderr: result._tag === "Some" ? result.value.stderr.trim() : undefined,
      });
      return false;
    });
    // Each launch re-checks the shared limit: VMs and containers can resize RAM live, and another
    // T3 server on this host sets the same slice. A failed update is retried by the next launch.
    // MemoryHigh stays off: once swap is full it stalls every agent and never reaches the kill.
    let applied: number | undefined;
    const memoryLimitsLock = yield* Semaphore.make(1);
    const applyMemoryLimits = memoryLimitsLock.withPermits(1)(
      Effect.gen(function* () {
        const { shared } = memoryLimits();
        if (applied === shared) {
          const controlGroup = yield* findSliceControlGroup(systemctl);
          const current =
            controlGroup && (yield* readCgroupFile(controlGroup, "memory.max")).trim();
          if (!current || Math.abs(shared - Number(current)) < MAX_PAGE_BYTES) return;
        }
        const succeeded = yield* setProperties(AGENT_SLICE, [
          "MemoryHigh=infinity",
          `MemoryMax=${shared}`,
        ]);
        if (!succeeded) return;
        if (applied !== undefined) {
          yield* Effect.logInfo("Updated the agents' shared memory limit", {
            slice: AGENT_SLICE,
            previous: applied,
            shared,
          });
        }
        applied = shared;
      }),
    );
    yield* Effect.all(
      [applyMemoryLimits, setProperties(AGENTS_PARENT_SLICE, AGENTS_PARENT_PROPERTIES)],
      { concurrency: 2, discard: true },
    );
    // Held open by a sleeper, and in our own slice, so the next server clears it out as well.
    const spareUnit = `t3spare-${NodeCrypto.randomUUID().slice(0, 8)}.scope`;
    if (busctl !== undefined) {
      yield* runner
        .run({
          command: systemdRun,
          args: [
            "--user",
            "--scope",
            "--quiet",
            "--collect",
            `--slice=${ownedSlice}`,
            `--unit=${spareUnit}`,
            ...SCOPE_OPTIONS,
            ...(supportsOomPolicy ? ["--property=OOMPolicy=continue"] : []),
            "--",
            "sleep",
            "infinity",
          ],
          timeout: Duration.infinity,
        })
        .pipe(
          Effect.exit,
          Effect.andThen(
            Effect.logWarning("The spare group for agents is gone; setting it up again", {
              unit: spareUnit,
            }),
          ),
          Effect.repeat(Schedule.spaced("10 seconds")),
          Effect.forkIn(layerScope),
        );
    }
    const spareGroup = Effect.gen(function* () {
      if (busctl === undefined) return undefined;
      const slice = yield* findSliceControlGroup(systemctl);
      return slice === undefined
        ? undefined
        : path.join("/sys/fs/cgroup", slice, ownedSlice, spareUnit);
    });
    // Ready before the first launch, which may need it at once.
    if (busctl !== undefined) {
      yield* spareGroup.pipe(
        Effect.flatMap((group) =>
          group === undefined
            ? Effect.succeed(false)
            : fileSystem.exists(group).pipe(Effect.orElseSucceed(() => false)),
        ),
        Effect.repeat({ until: (ready) => ready, schedule: Schedule.spaced("250 millis") }),
        Effect.timeoutOption(SPARE_GROUP_WAIT),
      );
    }
    yield* Effect.logInfo("Agent scopes are on", {
      slice: AGENT_SLICE,
      memoryLimits: memoryLimits(),
      oomPolicy: supportsOomPolicy,
    });
    return {
      systemdRun,
      systemctl,
      busctl,
      runtimeDir,
      supportsOomPolicy,
      applyMemoryLimits,
      spareGroup,
    };
  });

  const found = yield* findSystemd();
  // Layer acquisition is the startup barrier: recovery must not terminalize or
  // continue old runs while a previous server's providers can still execute.
  if (found !== undefined) yield* stopLeftoverAgents(found.systemctl);
  // Only launches and readings need the rest, so they wait for it instead of startup.
  // The layer owns the fiber: an interrupted waiter leaves it running for the others.
  const systemd =
    found === undefined
      ? Effect.undefined
      : Fiber.join(yield* setUpScopes(found).pipe(Effect.forkIn(layerScope)));

  // By unit, not by slice: another server sharing this home has its agents in the slice too.
  const launchedUnits = new Set<string>();
  let ownSpareGroup: string | undefined;
  const stopLaunchedAgents = Effect.fn("agentScope.stopLaunchedAgents")(function* (
    systemctl: string,
  ) {
    if (launchedUnits.size === 0) return;
    // First, as the manager may hang, which knows nothing of the agents in there.
    const killedSpare = ownSpareGroup !== undefined && (yield* killControlGroup(ownSpareGroup));
    yield* stopLaunchedUnits(systemctl, killedSpare);
  });
  const stopLaunchedUnits = Effect.fn("agentScope.stopLaunchedUnits")(function* (
    systemctl: string,
    killedSpare: boolean,
  ) {
    const units = [...launchedUnits];
    const stopped = yield* runner
      .run({
        command: systemctl,
        args: ["--user", "stop", ...units],
        timeout: SHUTDOWN_STOP_GRACE,
      })
      .pipe(Effect.option);
    if (stopped._tag === "Some" && stopped.value.code === 0) return;
    const slice =
      ownSpareGroup === undefined
        ? path.join("/sys/fs/cgroup", ownedSliceGroup)
        : path.dirname(ownSpareGroup);
    const killed = yield* Effect.forEach(
      units,
      (unit) => killControlGroup(path.join(slice, unit)),
      {
        concurrency: "unbounded",
      },
    );
    if (killedSpare || killed.includes(true)) return;
    yield* run(systemctl, ["--user", "kill", "--signal=SIGKILL", ...units]);
  });
  if (found !== undefined) {
    // Its own fiber: a finalizer is uninterruptible, so timeouts could not end a wait in it, and
    // making it interruptible would cancel it at once when a signal interrupted the server.
    yield* Effect.addFinalizer(() =>
      stopLaunchedAgents(found.systemctl).pipe(Effect.forkDetach, Effect.flatMap(Fiber.await)),
    );
  }

  // `shared` scopes serve other threads too: tracked only for OOM diagnosis on old systemd.
  interface TrackedScope {
    readonly unit: string;
    readonly shared: boolean;
    oomKilled: boolean;
    /** The agent itself, as opposed to its tools and the holder. */
    pid?: number;
    /** Kills counted while the agent was still alive, so a tool's. */
    toolOomKills: number;
    forceKilled: boolean;
    /** stop() has decided whether the agent's exit was an OOM kill. */
    diagnosed: boolean;
  }
  const scopeByThread = new Map<string, TrackedScope>();
  const findByUnit = (unit: string) =>
    [...scopeByThread].find(([, tracked]) => tracked.unit === unit);

  const readScope = Effect.fn("agentScope.readScope")(function* (systemctl: string, unit: string) {
    const shown = yield* run(systemctl, [
      "--user",
      "show",
      unit,
      "--property=LoadState,ActiveState,Result,OOMPolicy,ControlGroup",
    ]);
    if (shown._tag === "None" || shown.value.code !== 0) return undefined;
    const values = parseKeyValues(shown.value.stdout);
    const controlGroup = values.get("ControlGroup") ?? "";
    const memoryEvents = controlGroup ? yield* readCgroupFile(controlGroup, "memory.events") : "";
    const cgroupEvents = controlGroup ? yield* readCgroupFile(controlGroup, "cgroup.events") : "";
    const populated = parseCgroupCounter(cgroupEvents, "populated");
    return {
      loadState: values.get("LoadState") ?? "",
      activeState: values.get("ActiveState") ?? "",
      result: values.get("Result") ?? "",
      oomPolicy: values.get("OOMPolicy") ?? "",
      oomKills: parseCgroupCounter(memoryEvents, "oom_kill"),
      populated: populated === undefined ? undefined : populated === 1,
      controlGroup,
    } satisfies ScopeState;
  });

  const clearFailed = Effect.fn("agentScope.clearFailed")(function* (
    systemctl: string,
    unit: string,
  ) {
    for (let attempt = 0; attempt < CLEAR_FAILED_ATTEMPTS; attempt++) {
      const state = yield* readScope(systemctl, unit);
      if (state === undefined) return;
      if (state.activeState === "failed") {
        yield* run(systemctl, ["--user", "reset-failed", unit]);
        return;
      }
      if (state.activeState !== "deactivating") return;
      yield* Effect.sleep(CLEAR_FAILED_INTERVAL);
    }
  });

  const forget = (systemctl: string, unit: string) =>
    clearFailed(systemctl, unit).pipe(Effect.forkIn(layerScope), Effect.asVoid);

  const evictOldest = Effect.fn("agentScope.evictOldest")(function* (systemctl: string) {
    const oldest = scopeByThread.entries().next();
    if (oldest.done === true) return;
    const [threadId, tracked] = oldest.value;
    const state = yield* readScope(systemctl, tracked.unit);
    if (scopeByThread.get(threadId) !== tracked) return;
    scopeByThread.delete(threadId);
    const status = state === undefined ? "running" : classifyScope(state);
    if (status === "running" || status === "stopping") {
      scopeByThread.set(threadId, tracked);
      return;
    }
    yield* forget(systemctl, tracked.unit);
  });

  const track = Effect.fn("agentScope.track")(function* (
    systemctl: string,
    threadId: string,
    unit: string | undefined,
    shared = false,
  ) {
    const previous = scopeByThread.get(threadId);
    scopeByThread.delete(threadId);
    if (unit !== undefined) {
      scopeByThread.set(threadId, {
        unit,
        shared,
        oomKilled: false,
        toolOomKills: 0,
        forceKilled: false,
        diagnosed: false,
      });
    }
    if (previous !== undefined) yield* forget(systemctl, previous.unit);
    if (scopeByThread.size > MAX_TRACKED_THREADS) yield* evictOldest(systemctl);
  });

  /**
   * systemd-oomd kills a whole scope, and a continuing one then unloads as after anyone's
   * SIGKILL. Only the journal tells them apart, once the last process has exited.
   */
  const oomdKilled = Effect.fn("agentScope.oomdKilled")(function* (unit: string) {
    for (let attempt = 0; attempt < STOPPING_POLL_ATTEMPTS; attempt++) {
      const logged = yield* run("journalctl", [
        "--user",
        `--user-unit=${unit}`,
        "--quiet",
        "--output=cat",
        "--lines=1",
        `MESSAGE_ID=${OOMD_KILL_MESSAGE_ID}`,
      ]);
      if (logged._tag === "None" || logged.value.code !== 0) return false;
      if (logged.value.stdout.trim().length > 0) return true;
      yield* Effect.sleep(STOPPING_POLL_INTERVAL);
    }
    return false;
  });

  /** Whether a continuing scope's agent still runs; undefined when that cannot be told. */
  const agentAlive = Effect.fn("agentScope.agentAlive")(function* (
    tracked: TrackedScope,
    state: ScopeState,
  ) {
    if (state.oomPolicy !== "continue" || tracked.pid === undefined) return undefined;
    const procs = yield* readCgroupFile(state.controlGroup, "cgroup.procs");
    const alive = procs.split("\n").includes(String(tracked.pid));
    if (alive) tracked.toolOomKills = state.oomKills ?? tracked.toolOomKills;
    return alive;
  });

  const markOomKilled = (threadId: string, tracked: TrackedScope) => {
    tracked.oomKilled = true;
    return Effect.logWarning("Agent scope was killed: out of memory", {
      threadId,
      unit: tracked.unit,
    });
  };

  const oomKilled: AgentScopeShape["oomKilled"] = Effect.fn("agentScope.oomKilled")(
    function* (threadId) {
      const tracked = scopeByThread.get(threadId);
      if (tracked === undefined) return false;
      if (tracked.oomKilled) return true;
      const scope = yield* systemd;
      if (scope === undefined) return false;
      for (let attempt = 0; attempt < STOPPING_POLL_ATTEMPTS; attempt++) {
        const state = yield* readScope(scope.systemctl, tracked.unit);
        const status = state === undefined ? undefined : classifyScope(state);
        const alive =
          state !== undefined && status === "running"
            ? yield* agentAlive(tracked, state)
            : undefined;
        // stop() may have diagnosed the exit during the reads above.
        if (tracked.oomKilled) return true;
        if (status === undefined) return false;
        // The agent is gone but stop() has yet to see its exit.
        const undiagnosed =
          scope.supportsOomPolicy && !tracked.diagnosed && (alive === false || status === "gone");
        if (status === "running" && !undiagnosed) return false;
        if (undiagnosed || status === "stopping") {
          yield* Effect.sleep(STOPPING_POLL_INTERVAL);
          continue;
        }
        yield* forget(scope.systemctl, tracked.unit);
        if (status === "gone") return false;
        yield* markOomKilled(threadId, tracked);
        return true;
      }
      return false;
    },
  );

  /** Ends what a launch left in the spare group, which it shares with others. */
  const killInSpareGroup = Effect.fn("agentScope.killInSpareGroup")(function* (
    spareGroup: Effect.Effect<string | undefined>,
    unit: string,
  ) {
    const group = yield* spareGroup;
    if (group === undefined) return false;
    const read = (file: string) =>
      fileSystem.readFileString(file).pipe(Effect.orElseSucceed(() => ""));
    const marker = `\0${AGENT_LAUNCH_UNIT_VARIABLE}=${unit}\0`;
    let killed = false;
    for (const line of (yield* read(path.join(group, "cgroup.procs"))).split("\n")) {
      const pid = Number(line);
      if (!(pid > 1) || !`\0${yield* read(`/proc/${pid}/environ`)}`.includes(marker)) continue;
      yield* Effect.sync(() => {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // It ended by itself meanwhile.
        }
      });
      killed = true;
    }
    return killed;
  });

  /** Succeeds with false when systemctl failed, so the scope may still be loaded. */
  const stopExited = Effect.fn("agentScope.stopExited")(function* (
    scope: { readonly systemctl: string; readonly supportsOomPolicy: boolean },
    unit: string,
    options: Parameters<AgentScopeShape["stop"]>[1],
  ) {
    const state = yield* readScope(scope.systemctl, unit);
    if (state === undefined) return false;
    const owner = findByUnit(unit);
    if (owner !== undefined && scope.supportsOomPolicy && !owner[1].diagnosed) {
      const [threadId, tracked] = owner;
      if (options?.sigkill === true && !tracked.forceKilled) {
        // memory.events names no victim: a kill counted since the agent was last seen
        // alive is taken for the agent's own.
        const kernelKilled =
          (yield* agentAlive(tracked, state)) === false &&
          (state.oomKills ?? 0) > tracked.toolOomKills;
        if (kernelKilled || (yield* oomdKilled(unit))) yield* markOomKilled(threadId, tracked);
      }
      tracked.diagnosed = true;
    }
    if (
      state.loadState !== "loaded" ||
      state.activeState !== "active" ||
      state.result === "oom-kill" ||
      state.populated === false
    )
      return true;
    // The kernel counts OOM kills before signaling the victim. Let OOMPolicy
    // record the result before a manual stop can overwrite it; an unreadable
    // counter cannot rule out that race. Older managers need us to stop it, and
    // a continuing scope records no OOM result: a tool's past kill stays counted.
    if (
      scope.supportsOomPolicy &&
      state.oomPolicy !== "continue" &&
      (state.oomKills === undefined || state.oomKills > 0)
    )
      return true;
    if (options?.stopDelay !== undefined) yield* Effect.sleep(options.stopDelay);
    const stopped = yield* run(scope.systemctl, ["--user", "stop", "--no-block", unit]);
    // systemctl exits 5 for a unit that has unloaded since the read above.
    return stopped._tag === "Some" && (stopped.value.code === 0 || stopped.value.code === 5);
  });

  const stop: AgentScopeShape["stop"] = Effect.fn("AgentScope.stop")(function* (unit, options) {
    if (!unit.startsWith("t3code-") || !unit.endsWith(".scope")) return;
    // Nothing announces that a cgroup file is gone, so the watch would stay open.
    yield* FiberMap.remove(memoryWatches, unit);
    const scope = yield* systemd;
    if (scope === undefined) return;
    yield* killInSpareGroup(scope.spareGroup, unit).pipe(
      Effect.delay(options?.stopDelay ?? 0),
      Effect.forkIn(layerScope),
    );
    const forgetLaunched = Effect.sync(() => launchedUnits.delete(unit)).pipe(
      Effect.delay(STOPPED_UNIT_RETENTION),
      Effect.forkIn(layerScope),
    );
    if (yield* stopExited(scope, unit, options)) {
      yield* forgetLaunched;
      return;
    }
    yield* Effect.logWarning("Could not stop an exited agent's scope; retrying", { unit });
    // Nothing else ends the holder before the next server start.
    yield* Effect.gen(function* () {
      for (let attempt = 0; attempt < STOP_RETRY_ATTEMPTS; attempt++) {
        yield* Effect.sleep(STOP_RETRY_INTERVAL);
        if (yield* stopExited(scope, unit, options)) {
          yield* forgetLaunched;
          return;
        }
      }
      yield* Effect.logWarning("Gave up stopping an exited agent's scope", { unit });
    }).pipe(Effect.forkIn(layerScope));
  });

  const kill: AgentScopeShape["kill"] = Effect.fn("AgentScope.kill")(function* (threadId) {
    const tracked = scopeByThread.get(threadId);
    if (tracked === undefined || tracked.shared) return false;
    const scope = yield* systemd;
    if (scope === undefined) return false;
    // A late answer moves only the agent into its scope, so it can have processes in both.
    const killedInSpareGroup = yield* killInSpareGroup(scope.spareGroup, tracked.unit);
    const spareGroup = yield* scope.spareGroup;
    // Its own scope lies beside the spare group, so this needs no answer from the manager.
    const killedInScope =
      spareGroup !== undefined &&
      (yield* killControlGroup(path.join(path.dirname(spareGroup), tracked.unit)));
    if (killedInSpareGroup || killedInScope) {
      tracked.forceKilled = true;
      return true;
    }
    const shown = yield* run(scope.systemctl, [
      "--user",
      "show",
      tracked.unit,
      "--property=ActiveState,ControlGroup",
    ]);
    if (shown._tag === "None" || shown.value.code !== 0) return false;
    const values = parseKeyValues(shown.value.stdout);
    if (values.get("ActiveState") !== "active") return false;
    tracked.forceKilled = true;
    const controlGroup = values.get("ControlGroup") ?? "";
    // cgroup.kill (Linux 5.14+) kills the whole tree at once; systemd's kill is the fallback.
    const killedByCgroup =
      controlGroup.length > 0 &&
      (yield* fileSystem
        .writeFileString(path.join("/sys/fs/cgroup", controlGroup, "cgroup.kill"), "1")
        .pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        ));
    if (killedByCgroup) return true;
    const killed = yield* run(scope.systemctl, [
      "--user",
      "kill",
      "--signal=SIGKILL",
      tracked.unit,
    ]);
    return killed._tag === "Some" && killed.value.code === 0;
  });

  const controlGroups: AgentScopeShape["controlGroups"] = Effect.gen(function* () {
    const scope = yield* systemd;
    if (scope === undefined) return undefined;
    const slice = yield* findSliceControlGroup(scope.systemctl);
    if (slice === undefined) return undefined;
    const ownedControlGroup = path.join(slice, ownedSlice);
    const entries = yield* fileSystem
      .readDirectory(path.join("/sys/fs/cgroup", ownedControlGroup))
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
    const threadByUnit = new Map(
      [...scopeByThread].flatMap(([threadId, tracked]) =>
        tracked.shared ? [] : [[tracked.unit, threadId] as const],
      ),
    );
    return {
      slice,
      scopes: entries.flatMap((unit) => {
        const agent = agentOfUnit(unit);
        return agent === undefined
          ? []
          : [{ path: path.join(ownedControlGroup, unit), threadId: threadByUnit.get(unit), agent }];
      }),
    } satisfies AgentControlGroups;
  });

  const memoryKills = yield* PubSub.sliding<AgentMemoryKill>(64);
  const memoryWatches = yield* FiberMap.make<string>();
  /** Reports what the kernel kills in a scope for lack of memory while its agent lives on. */
  const watchMemoryKills = Effect.fn("agentScope.watchMemoryKills")(
    function* (unit: string, pid: number) {
      const scope = yield* systemd;
      if (scope === undefined) return;
      const controlGroup = yield* Effect.gen(function* () {
        const slice = yield* findSliceControlGroup(scope.systemctl);
        if (slice === undefined) return undefined;
        const found = path.join(slice, ownedSlice, unit);
        return (yield* readCgroupFile(found, "memory.events")) === "" ? undefined : found;
      }).pipe(Effect.repeat({ ...SCOPE_START_POLL, until: (found) => found !== undefined }));
      if (controlGroup === undefined) return;
      let seenKills = 0;
      let seenLimitHits = 0;
      const check = Effect.gen(function* () {
        yield* Effect.sleep(MEMORY_KILL_SETTLE);
        const events = yield* readCgroupFile(controlGroup, "memory.events");
        const kills = parseCgroupCounter(events, "oom_kill") ?? 0;
        const limitHits = parseCgroupCounter(events, "oom") ?? 0;
        if (kills <= seenKills) return;
        const ownLimit = limitHits > seenLimitHits;
        seenKills = kills;
        seenLimitHits = limitHits;
        // An exiting process has no command line left. The agent's own death is told by oomKilled.
        const procs = yield* readCgroupFile(controlGroup, "cgroup.procs");
        const commandLine = yield* fileSystem
          .readFileString(`/proc/${pid}/cmdline`)
          .pipe(Effect.orElseSucceed(() => ""));
        if (!procs.split("\n").includes(String(pid)) || commandLine === "") return;
        const owner = findByUnit(unit);
        if (owner !== undefined) owner[1].toolOomKills = kills;
        const kill: AgentMemoryKill = {
          threadId: owner?.[0],
          agent: agentOfUnit(unit) ?? "",
          limit: ownLimit ? "session" : "shared",
          limits: memoryLimits(),
        };
        yield* PubSub.publish(memoryKills, kill);
        if (owner !== undefined) yield* Effect.sleep(MEMORY_KILL_INTERVAL);
      });
      yield* fileSystem.watch(path.join("/sys/fs/cgroup", controlGroup, "memory.events")).pipe(
        // At its limit a scope reports many events a second; only the latest count matters.
        Stream.buffer({ capacity: 1, strategy: "sliding" }),
        Stream.runForEach(() => check),
      );
    },
    (effect, unit) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logDebug("Could not watch an agent scope for memory kills", { unit, cause }),
        ),
      ),
  );

  const clear: AgentScopeShape["clear"] = Effect.fn("agentScope.clear")(function* (threadId) {
    if (!scopeByThread.has(threadId)) return;
    const scope = yield* systemd;
    if (scope !== undefined) yield* track(scope.systemctl, threadId, undefined);
  });

  return {
    wrap: Effect.fn("AgentScope.wrap")(function* ({
      command,
      args,
      name,
      threadId,
      env,
      survivesRestart,
      shared,
    }) {
      const resolved = yield* resolve(command, env ?? hostEnvironment);
      if (resolved === null) return { command, args };
      const scope = yield* systemd;
      if (scope === undefined) return agentScopeCommand({ command: resolved, args, shell });
      yield* scope.applyMemoryLimits;
      const unit = unitName(name, "scope");
      if (survivesRestart !== true) launchedUnits.add(unit);
      // An agent outlives a tool's OOM kill. Terminals and preview browsers have no agent to spare.
      const continuing = scope.supportsOomPolicy && (shared === true || threadId !== undefined);
      // A continuing shared scope cannot attribute a tool's OOM to one thread.
      // Clear the launch thread's previous scope instead.
      const owned = threadId !== undefined && !(continuing && shared === true);
      if (threadId !== undefined)
        yield* track(scope.systemctl, threadId, owned ? unit : undefined, shared === true);
      const spareGroup = yield* scope.spareGroup;
      ownSpareGroup = spareGroup;
      const oomPolicy = continuing ? "continue" : "stop";
      const registration: AgentScopeRegistration | undefined =
        scope.busctl === undefined
          ? undefined
          : {
              busctl: scope.busctl,
              // The next server clears that group out, and a terminal should outlive this one.
              spareGroup: survivesRestart === true ? undefined : spareGroup,
              properties: [
                "TimeoutStopUSec t 10000000",
                "Delegate b true",
                shared === true
                  ? `CPUWeight t ${SHARED_AGENT_CPU_WEIGHT}`
                  : `MemoryMax t ${memoryLimits().session}`,
                ...(scope.supportsOomPolicy ? [`OOMPolicy s ${oomPolicy}`] : []),
                ...(owned ? [] : ["CollectMode s inactive-or-failed"]),
              ],
            };
      const systemdScope: AgentSystemdScope = {
        registration,
        systemdRun: scope.systemdRun,
        runtimeDir: scope.runtimeDir,
        slice: survivesRestart === true ? AGENT_SLICE : ownedSlice,
        unit,
        // Without an owning thread nothing reads the result, so let systemd
        // unload the unit even when it fails.
        options: [
          ...SCOPE_OPTIONS,
          // Several threads' work adds up in a shared scope, so only the slice limits it.
          ...(shared === true
            ? [`--property=CPUWeight=${SHARED_AGENT_CPU_WEIGHT}`]
            : [`--property=MemoryMax=${memoryLimits().session}`]),
          ...(scope.supportsOomPolicy ? [`--property=OOMPolicy=${oomPolicy}`] : []),
          ...(owned ? [] : ["--collect"]),
        ],
      };
      return {
        ...agentScopeCommand({
          ...(owned && continuing
            ? { command: shell, args: ["-c", HOLD_SCRIPT, "t3-agent", anchor(resolved), ...args] }
            : { command: anchor(resolved), args }),
          scope: systemdScope,
          shell,
        }),
        unit,
      };
    }),
    oomKilled,
    stop,
    hold: Effect.fn("AgentScope.hold")(function* (unit, pid) {
      const owner = findByUnit(unit);
      if (owner !== undefined) owner[1].pid = pid;
      yield* FiberMap.run(memoryWatches, unit, watchMemoryKills(unit, pid));
    }),
    kill,
    memoryLimits: systemd.pipe(
      Effect.map((scope) => (scope === undefined ? undefined : memoryLimits())),
    ),
    memoryKills: Stream.fromPubSub(memoryKills),
    controlGroups,
    clear,
  } satisfies AgentScopeShape;
});

export const layer = Layer.effect(AgentScope, make).pipe(
  Layer.provide(ProcessRunner.layer),
  Layer.provideMerge(ProviderProcesses.layer),
);
