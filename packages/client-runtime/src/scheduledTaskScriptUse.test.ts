import { describe, expect, it } from "@effect/vitest";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import { mSource } from "gt-i18n";

import {
  describeScheduledTaskError,
  describeScriptUse,
  shownScheduledRunStatus,
} from "./scheduledTaskScriptUse.ts";

// Without a zone, so that the texts are the same wherever the test runs.
const clock = { now: Date.parse("2026-12-31T06:00:00"), hour12: true };

const watch = {
  lastRunAt: "2026-12-29T23:18:00",
  lastRunStatus: "failed",
  lastRunError: "connection refused",
  scriptUse: {
    lastCheckedAt: "2026-12-31T05:17:00",
    lastWokeAt: null,
    wakesToday: 0,
    wakesPerDay: 48,
    questionsToday: 0,
    questionsPerDay: 200,
    lastCheckResult: "nothing_new",
  },
} satisfies Partial<ScheduledTask>;

describe("a schedule's last check and last run", () => {
  it("says that a check found nothing after the run that failed", () => {
    expect(describeScriptUse(watch.scriptUse, clock, mSource)).toContain(
      "Last check 5:17 AM: nothing new · ",
    );
    expect(describeScheduledTaskError(watch, clock, mSource)).toBe(
      "Last run failed on December 29: connection refused.",
    );
    expect(shownScheduledRunStatus(watch)).toBe("never");
  });

  it("keeps the failure while its news still waits for a run, and says when that is", () => {
    const waiting = {
      ...watch,
      lastRunAt: "2026-12-31T05:00:00",
      scriptUse: { ...watch.scriptUse, retryAt: "2026-12-31T06:20:00" },
    };
    expect(shownScheduledRunStatus(waiting)).toBe("failed");
    expect(describeScheduledTaskError(waiting, clock, mSource)).toBe(
      "Last run failed at 5:00 AM: connection refused. Next try 6:20 AM.",
    );
  });

  it("does not call a check that could not answer a failed run", () => {
    const lastCheckError = "Gate script exited with code 2.";
    const broken = {
      ...watch,
      lastRunError: `${lastCheckError} An agent was told to fix it.`,
      scriptUse: { ...watch.scriptUse, lastCheckResult: "failed" as const, lastCheckError },
    };
    expect(describeScriptUse(broken.scriptUse, clock, mSource)).toContain(
      "Last check 5:17 AM: failed · ",
    );
    expect(describeScheduledTaskError(broken, clock, mSource)).toBe(broken.lastRunError);
    expect(shownScheduledRunStatus(broken)).toBe("failed");
  });
});
