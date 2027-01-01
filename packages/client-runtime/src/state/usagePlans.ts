import { mSource, msg } from "gt-i18n";
import type { UsagePlanReport } from "@t3tools/contracts/providerUsageLimits";
import {
  collectLimitAccounts,
  collectLimitPools,
  type LimitPool,
  type LimitPresentations,
} from "@t3tools/shared/usageLimits";

const HOUR = 3600000;
type Account = UsagePlanReport["accounts"][number];
type Row = { readonly title: string; readonly value: string; readonly detail: string };

function dateLabel(iso: string | number, timeZone?: string) {
  const time = typeof iso === "number" ? iso : Date.parse(iso);
  if (!Number.isFinite(time)) return mSource(msg("Unknown"));
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone,
  }).format(time);
}

function quota(used: number, showUsed: boolean) {
  const pct = showUsed ? used : 100 - used;
  const text = pct > 0 && pct < 1 ? "<1" : pct > 99 && pct < 100 ? ">99" : Math.round(pct);
  return `${text}% ${showUsed ? "used" : "left"}`;
}

function pace(
  used: number,
  hourly: number | undefined,
  at: string,
  reset: string | undefined,
  now: number,
  zone?: string,
) {
  if (used >= 100) return mSource(msg("Used up"));
  if (hourly === undefined) return mSource(msg("Pace unavailable"));
  if (hourly === 0) return mSource(msg("No recent use"));
  const empty = Date.parse(at) + ((100 - used) / hourly) * HOUR;
  if (!Number.isFinite(empty) || empty > 8640000000000000) return mSource(msg("Pace unavailable"));
  if (reset && empty >= Date.parse(reset)) return mSource(msg("Lasts to reset"));
  return empty <= now
    ? mSource(msg("Due for a new reading"))
    : mSource(msg`Empty around ${{ time: dateLabel(empty, zone) }}`);
}

function accountRow(a: Account, showUsed: boolean, now: number, zone?: string): Row {
  const title = [a.number ? `#${a.number}` : "New account", a.tier].filter(Boolean).join(" · ");
  const checked = a.readAt ? `Checked ${dateLabel(a.readAt, zone)}` : "No reading";
  const status = {
    signedOut: "Signed out",
    paused: "Paused",
    empty: "Limit reached",
    partial: "Some models paused",
    unknown: "Status unknown",
    ready: "",
  }[a.status];
  const retry =
    a.retryAt && Date.parse(a.retryAt) > now && a.retryAt !== a.resetAt
      ? `Retry ${dateLabel(a.retryAt, zone)}`
      : "";
  const inactive = a.status === "signedOut" || (a.endsAt && Date.parse(a.endsAt) <= now);
  const old = a.readAt && now - Date.parse(a.readAt) > HOUR;
  if (
    inactive ||
    !a.readAt ||
    a.used === undefined ||
    old ||
    (a.resetAt && Date.parse(a.resetAt) <= now)
  ) {
    return {
      title,
      value: inactive ? status || "Ended" : "Unavailable",
      detail: [inactive ? "" : status, retry, checked].filter(Boolean).join(" · "),
    };
  }
  const extra = (label: string, used: number | undefined, reset: string | undefined) => {
    if (used === undefined) return "";
    if (reset && Date.parse(reset) <= now) return `${label} unavailable`;
    return (
      `${label} ${quota(used, showUsed)}` +
      (reset && reset !== a.resetAt ? ` until ${dateLabel(reset, zone)}` : "")
    );
  };
  const detail = [
    status === "Limit reached" && a.used >= 100 ? "" : status,
    retry,
    a.resetAt ? `Resets ${dateLabel(a.resetAt, zone)}` : "Reset unknown",
    pace(a.used, a.hourly, a.readAt, a.resetAt, now, zone),
    a.used >= 100 ? "" : extra("5h", a.shortUsed, a.shortResetAt),
    a.used >= 100 ? "" : extra("Fable", a.fableUsed, a.fableResetAt),
    a.endsAt ? `Ends ${dateLabel(a.endsAt, zone)}` : "",
    a.provider === "codex"
      ? a.credits !== undefined && a.creditsAt && now - Date.parse(a.creditsAt) < 8 * HOUR
        ? `${Math.floor(a.credits).toLocaleString("en-US")} credits at ${dateLabel(a.creditsAt, zone)}`
        : "Credits unavailable"
      : "",
    checked,
  ]
    .filter(Boolean)
    .join(" · ");
  return { title, value: quota(a.used, showUsed), detail };
}

function balanceRow(report: UsagePlanReport, now: number, zone?: string): Row {
  const b = report.prepaid;
  if (!b || now - Date.parse(b.readAt) > HOUR)
    return {
      title: mSource(msg("OpenCode prepaid")),
      value: "Unavailable",
      detail: b
        ? mSource(msg`Last read ${{ time: dateLabel(b.readAt, zone) }}`)
        : mSource(msg("No balance reading")),
    };
  const until =
    b.hourly > 0 && b.left > 0
      ? `About ${Math.ceil(b.left / b.hourly)}h at the 3h rate`
      : mSource(msg("Pace unavailable"));
  return {
    title: mSource(msg("OpenCode prepaid")),
    value: `≈$${b.left.toFixed(2)} left`,
    detail: mSource(
      msg`≈$${{ amount: b.spent.toFixed(2) }} spent since ${{ since: dateLabel(b.since, zone) }} · ${{ pace: b.active ? until : "Go plan active" }} · Checked ${{ checked: dateLabel(b.readAt, zone) }}`,
    ),
  };
}

export function usagePlans(
  presentations: LimitPresentations,
  now: number,
  showUsed: boolean,
  zone?: string,
) {
  const configs = [...presentations.values()].flatMap(({ serverConfig }) =>
    serverConfig ? [serverConfig] : [],
  );
  const report = configs
    .flatMap(
      (c) =>
        c.usageLimitSources?.flatMap((s) => (s.kind === "plans" && s.report ? [s.report] : [])) ??
        [],
    )
    .sort((a, b) => Date.parse(b.generatedAt) - Date.parse(a.generatedAt))[0];
  const sections: { title: string; rows: Row[] }[] = [];
  const visible = (driver: string) =>
    configs.some((c) => c.providers.some((p) => p.driver === driver && p.enabled));
  const warnings: string[] = [];
  const live = collectLimitAccounts(presentations).flatMap((account) => {
    const at = account.limits.checkedAt;
    const windows = account.limits.windows.filter(
      (w) => now - Date.parse(at) <= HOUR && (!w.resetsAt || Date.parse(w.resetsAt) > now),
    );
    if (windows.length !== account.limits.windows.length)
      warnings.push(
        `${account.displayName ?? account.driver} · Some limits unavailable · Last read ${dateLabel(at, zone)}`,
      );
    return windows.length ? [{ ...account, limits: { ...account.limits, windows } }] : [];
  });
  if (!report) {
    const missing = ["codex", "claudeAgent"].filter(
      (driver) => visible(driver) && !live.some((a) => a.driver === driver),
    );
    if (missing.length)
      warnings.push(
        missing.map((d) => (d === "codex" ? "Codex" : "Claude")).join(" and ") +
          " · No plan reading on the selected environments.",
      );
  }
  if (report) {
    const stale = now - Date.parse(report.generatedAt) > HOUR;
    const overview: Row[] = [];
    for (const provider of ["codex", "claude"] as const) {
      if (!visible(provider === "claude" ? "claudeAgent" : provider)) continue;
      const accounts = report.accounts.filter((a) => a.provider === provider);
      const name = provider === "codex" ? "Codex" : "Claude";
      const title =
        provider === "codex" ? "Codex · GPT-6.3 Astra" : "Claude · Opus, Sonnet & Fable";
      const current = accounts.filter(
        (a) => a.status !== "signedOut" && !(a.endsAt && Date.parse(a.endsAt) <= now),
      );
      const readable = current.filter(
        (a) =>
          a.used !== undefined &&
          a.readAt &&
          now - Date.parse(a.readAt) <= HOUR &&
          a.resetAt &&
          Date.parse(a.resetAt) > now,
      );
      if (!stale && readable.length > 0) {
        const next = readable
          .filter((a) => a.used)
          .map((a) => a.resetAt!)
          .sort()[0];
        const summary =
          readable.length === current.filter((a) => a.used !== undefined).length
            ? report.summaries?.find((s) => s.provider === provider)
            : undefined;
        const forecast = summary
          ? summary.gapAt
            ? Date.parse(summary.gapAt) <= now
              ? "May run short now"
              : "May run short " + dateLabel(summary.gapAt, zone)
            : "No gap expected in 8 days"
          : "";
        const left = summary
          ? quota(summary.used, showUsed)
          : readable.length === 1
            ? quota(readable[0]!.used!, showUsed)
            : "See accounts";
        const known = readable.length < current.length ? " · Partial reading" : "";
        overview.push({
          title: name + " · Weekly",
          value: left,
          detail: [(next ? "Next reset " + dateLabel(next, zone) : "No use yet") + known, forecast]
            .filter(Boolean)
            .join(" · "),
        });
      }
      const rows =
        stale || !accounts.length
          ? [
              {
                title: mSource(msg("Limits unavailable")),
                value: "",
                detail: mSource(msg`Report from ${{ time: dateLabel(report.generatedAt, zone) }}`),
              },
            ]
          : accounts.map((a) => accountRow(a, showUsed, now, zone));
      sections.push({ title, rows });
    }
    if (visible("opencode")) overview.push(balanceRow(report, now, zone));
    for (const account of live) {
      const w = account.limits.windows.find(
        (w) => w.id === "gemini-weekly" || w.id === "totalPercentUsed" || w.id === "go_weekly",
      );
      if (!w) continue;
      const hourly = report.pace.find(
        (p) =>
          p.window === w.id && p.resetAt === w.resetsAt && now - Date.parse(p.readAt) < 3 * HOUR,
      )?.hourly;
      const at = account.limits.checkedAt;
      const elapsed =
        w.windowDurationMins && w.resetsAt
          ? w.windowDurationMins / 60 - (Date.parse(w.resetsAt) - Date.parse(at)) / HOUR
          : 0;
      const cycle = hourly === undefined && elapsed > 0 && w.usedPercent > 0 && w.usedPercent < 100;
      const estimate =
        pace(w.usedPercent, cycle ? w.usedPercent / elapsed : hourly, at, w.resetsAt, now, zone) +
        (cycle ? " (cycle pace)" : "");
      const title =
        w.id === "gemini-weekly"
          ? "Gemini · Antigravity"
          : w.id === "totalPercentUsed"
            ? "Grok Build · Grok 4.7"
            : "OpenCode Go · DeepSeek Flash Fast";
      const where =
        live.filter((a) => a.driver === account.driver).length > 1
          ? account.environments.map((e) => e.label).join(", ") + " · "
          : "";
      overview.push({
        title,
        value: quota(w.usedPercent, showUsed),
        detail:
          where +
          (w.resetsAt ? "Resets " + dateLabel(w.resetsAt, zone) : "Reset unknown") +
          " · " +
          estimate +
          " · Checked " +
          dateLabel(account.limits.checkedAt, zone),
      });
    }
    if (overview.length) sections.unshift({ title: mSource(msg("Current plans")), rows: overview });
  }
  function details(pool: LimitPool) {
    const lines: string[] = [];
    for (const account of pool.accounts) {
      const at = account.limits.checkedAt;
      const names = account.environments.map((e) => e.label).join(", ");
      const prefix = pool.accounts.length > 1 && names ? names + " · " : "";
      lines.push(prefix + "Checked " + dateLabel(at, zone));
      for (const w of account.limits.windows) {
        if (w.id !== "go_monthly" || !w.resetsAt) continue;
        const rate = report?.pace.find(
          (p) =>
            p.window === w.id && p.resetAt === w.resetsAt && now - Date.parse(p.readAt) < 3 * HOUR,
        );
        lines.push(
          [
            w.label,
            quota(w.usedPercent, showUsed),
            "Resets " + dateLabel(w.resetsAt, zone),
            pace(w.usedPercent, rate?.hourly, at, w.resetsAt, now, zone),
          ].join(" · "),
        );
      }
    }
    return lines.join("\n");
  }
  return { sections, details, warnings, pools: collectLimitPools(live, now) };
}
