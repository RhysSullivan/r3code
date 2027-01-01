import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { UsagePlanReport } from "@t3tools/contracts/providerUsageLimits";
import { UsageLimitSourceId } from "@t3tools/contracts/usageLimitSourceId";
import type { LimitPresentations } from "@t3tools/shared/usageLimits";
import { expect, it } from "vite-plus/test";
import { usagePlans } from "./usagePlans.ts";

const generatedAt = "2026-11-01T08:00:00.000Z";
const now = Date.parse(generatedAt);
const report: UsagePlanReport = {
  generatedAt,
  accounts: [
    {
      provider: "codex",
      status: "ready",
      number: 3,
      tier: "Pro Max",
      used: 80,
      hourly: 10,
      readAt: generatedAt,
      resetAt: "2026-11-01T11:00:00.000Z",
    },
    { provider: "claude", status: "signedOut", number: 4, used: 0, readAt: generatedAt },
    { provider: "claude", status: "ready", number: 5, readAt: generatedAt },
  ],
  pace: [],
  prepaid: {
    readAt: generatedAt,
    since: generatedAt,
    spent: 4.12,
    left: 35.88,
    hourly: 2,
    active: true,
  },
};
function sample(r?: UsagePlanReport): LimitPresentations {
  return new Map([
    [
      EnvironmentId.make("one"),
      {
        entry: { target: { label: "One" } },
        serverConfig: {
          providers: ["claudeAgent", "codex", "opencode"].map((driver) => ({
            instanceId: ProviderInstanceId.make(driver),
            driver: ProviderDriverKind.make(driver),
            enabled: true,
            installed: true,
            version: null,
            status: "ready",
            auth: { status: "authenticated" },
            checkedAt: generatedAt,
            models: [],
            slashCommands: [],
            skills: [],
          })),
          usageLimitSources: r
            ? [
                {
                  kind: "plans",
                  id: UsageLimitSourceId.make("local-plans"),
                  label: "Plans",
                  accounts: [],
                  report: r,
                  checkedAt: r.generatedAt,
                },
              ]
            : [],
        },
      },
    ],
  ]);
}
it("uses local reset and exhaustion times across a daylight saving transition", () => {
  const rows = usagePlans(sample(report), now, false, "America/Los_Angeles").sections.flatMap(
    (s) => s.rows,
  );
  expect(rows[1]?.detail).toContain("$4.12 spent");
  expect(rows[2]?.detail).toContain("Empty around Nov 1, 2:00 AM");
  expect(rows[2]?.detail).toContain("Resets Nov 1, 3:00 AM");
  expect(rows.map((r) => r.value)).toEqual([
    "20% left",
    "≈$35.88 left",
    "20% left",
    "Signed out",
    "Unavailable",
  ]);
  const utc = usagePlans(sample(report), now, true, "UTC").sections[1]?.rows[0];
  expect(utc?.detail).toContain("11:00 AM");
  expect(utc?.value).toBe("80% used");
});
it("keeps stale, missing and empty plans out of totals", () => {
  expect(usagePlans(sample(), now, false).sections).toEqual([]);
  expect(JSON.stringify(usagePlans(sample(report), now + 7200000, false).sections)).not.toMatch(
    /%|35.88/,
  );
  expect(
    usagePlans(sample({ generatedAt, accounts: [], pace: [] }), now, false).sections[1]?.rows[0]
      ?.title,
  ).toBe("Limits unavailable");
});

it("uses watch forecasts only while the measured week is current", () => {
  const r: UsagePlanReport = {
    ...report,
    summaries: [{ provider: "codex", used: 80, gapAt: "2026-11-01T10:00:00.000Z" }],
  };
  const overview = usagePlans(sample(r), now, false, "UTC").sections[0]?.rows[0];
  expect(overview?.detail).toContain("May run short Nov 1, 10:00 AM");
  expect(
    usagePlans(
      sample({ ...r, accounts: r.accounts.map((a) => ({ ...a, resetAt: generatedAt })) }),
      now,
      false,
    ).sections[0]?.rows.some((row) => row.detail.includes("May run short")),
  ).toBe(false);
});
