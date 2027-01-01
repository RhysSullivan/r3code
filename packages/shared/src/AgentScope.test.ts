// oxlint-disable effecttsgo/node-builtin-import -- runs the generated launch command with spawnSync to check its real quoting
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

import {
  AGENT_OOM_SCORE_ADJ,
  AgentScope,
  agentScopeCommand,
  agentScopeLauncherScript,
  createScopeStopper,
} from "./AgentScope.ts";
import * as HostProcess from "./HostProcess.ts";

/**
 * The kernel lets no unprivileged process go below the score its container was started with, so
 * where that is higher than ours, such as 800 on a rented test machine, the agent keeps it.
 */
function reachableOomScore(): number {
  const inherited = Number(NodeFS.readFileSync("/proc/self/oom_score_adj", "utf8"));
  if (inherited <= AGENT_OOM_SCORE_ADJ) return AGENT_OOM_SCORE_ADJ;
  const lowered = NodeChildProcess.spawnSync("/bin/sh", [
    "-c",
    `echo ${AGENT_OOM_SCORE_ADJ} >/proc/self/oom_score_adj`,
  ]);
  return lowered.status === 0 ? AGENT_OOM_SCORE_ADJ : inherited;
}

describe.skipIf(HostProcess.Platform.defaultValue() !== "linux")("agentScopeCommand", () => {
  it("raises the OOM score and execs the command with its arguments in the same process", () => {
    const expectedScore = reachableOomScore();
    const launch = agentScopeCommand({
      command: "/bin/sh",
      args: [
        "-c",
        'printf "%s\\n" "$$" "$(cat /proc/self/oom_score_adj)" "$@"',
        "agent",
        "a b",
        "$HOME",
      ],
    });
    const child = NodeChildProcess.spawnSync(launch.command, [...launch.args], {
      encoding: "utf8",
    });
    const [pid, score, ...args] = child.stdout.trimEnd().split("\n");
    expect(Number(pid)).toBe(child.pid);
    expect(Number(score)).toBe(expectedScore);
    expect(args).toEqual(["a b", "$HOME"]);

    const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-agent-launcher-"));
    try {
      const launcher = NodePath.join(directory, "launch's");
      NodeFS.writeFileSync(launcher, agentScopeLauncherScript(launch), { mode: 0o700 });
      const launched = NodeChildProcess.spawnSync(launcher, ["--flag", "it's"], {
        encoding: "utf8",
      });
      const [launchedPid, launchedScore, ...launchedArgs] = launched.stdout.trimEnd().split("\n");
      expect(Number(launchedPid)).toBe(launched.pid);
      expect(Number(launchedScore)).toBe(expectedScore);
      expect(launchedArgs).toEqual(["a b", "$HOME", "--flag", "it's"]);
    } finally {
      NodeFS.rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe.skipIf(HostProcess.Platform.defaultValue() !== "linux")("registered launch", () => {
  // regression: on a full host the service manager hung, and every agent failed before it started
  it("starts in the spare group, in the same process, when the service manager fails", () => {
    const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-agent-register-"));
    try {
      const busctl = NodePath.join(directory, "busctl");
      NodeFS.writeFileSync(busctl, "#!/bin/sh\nexit 1\n", { mode: 0o700 });
      const spareGroup = NodePath.join(directory, "spare group");
      NodeFS.mkdirSync(spareGroup);
      const launch = agentScopeCommand({
        command: "/bin/sh",
        args: ["-c", 'cat; echo "$$ $T3CODE_AGENT_LAUNCH_UNIT $1"', "agent", "a b"],
        scope: {
          systemdRun: "/nonexistent",
          slice: "app-t3code-agents.slice",
          unit: "t3code-test-0.scope",
          runtimeDir: "/run/user/1",
          options: [],
          registration: { busctl, spareGroup, properties: ["Delegate b true"] },
        },
      });
      const child = NodeChildProcess.spawnSync(launch.command, [...launch.args], {
        encoding: "utf8",
        input: "prompt\n",
      });
      expect(child.stdout).toBe(`prompt\n${child.pid} t3code-test-0.scope a b\n`);
      const moved = NodeFS.readFileSync(NodePath.join(spareGroup, "cgroup.procs"), "utf8");
      expect(moved.trim()).toBe(String(child.pid));
    } finally {
      NodeFS.rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe("createScopeStopper", () => {
  it.effect("finishes one stop despite interruption and keeps T3's own SIGKILL out of it", () =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const calls: Array<boolean | undefined> = [];
      const scope = {
        ...AgentScope.defaultValue(),
        stop: (_unit: string, options?: { readonly sigkill?: boolean | undefined }) =>
          Effect.gen(function* () {
            yield* Deferred.succeed(entered, undefined);
            yield* Deferred.await(release);
            calls.push(options?.sigkill);
          }),
      };

      const exited = createScopeStopper(scope, "t3code-a.scope");
      const onExit = exited.stop(true);
      exited.beginTeardown();
      const observer = yield* Effect.forkChild(onExit);
      yield* Deferred.await(entered);
      const closing = yield* Effect.forkChild(Fiber.interrupt(observer));
      yield* Deferred.succeed(release, undefined);
      yield* exited.stop();
      yield* Fiber.join(closing);
      expect(calls).toEqual([true]);

      const closed = createScopeStopper(scope, "t3code-b.scope");
      closed.beginTeardown();
      yield* closed.stop(true);
      expect(calls).toEqual([true, false]);
    }),
  );
});
