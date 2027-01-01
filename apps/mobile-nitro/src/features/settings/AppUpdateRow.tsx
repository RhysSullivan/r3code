import type { AppUpdateCheckState } from "@t3tools/client-runtime/app-updates";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import { msg } from "gt-i18n";
import { useEffect, useRef, useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { GroupedRow } from "../../ui/Grouped.tsx";
import { alert } from "../../ui/uikit.ts";
import { isAppUpdateCheckAvailable, runAppUpdateCheck } from "../updates/appUpdates.ts";
import { nativeUpdates } from "../updates/nativeUpdates.ts";

/** What came over the air, and a check for something newer, which installs right away. */
export function AppUpdateRow() {
  const m = useMessages();
  const [state, setState] = useState<AppUpdateCheckState>("idle");
  const inFlight = useRef(false);
  // "Up to date" is a confirmation that fades.
  useEffect(() => {
    if (state !== "current") return;
    const timer = setTimeout(() => setState("idle"), 3000);
    return () => clearTimeout(timer);
  }, [state]);
  if (!isAppUpdateCheckAvailable()) return null;

  const since = nativeUpdates()?.runningSince();
  const commit = nativeUpdates()?.runningCommit();
  const installed =
    since === undefined
      ? m(msg("As installed"))
      : m(
          msg`Update from ${{ date: formatDate(since) }}${{ commit: commit ? ` (${commit.slice(0, 9)})` : "" }}`,
        );
  const status =
    state === "checking"
      ? m(msg("Checking…"))
      : state === "downloading"
        ? m(msg("Downloading…"))
        : state === "ready"
          ? m(msg("Update ready"))
          : state === "restarting"
            ? m(msg("Restarting…"))
            : state === "current"
              ? m(msg("Up to date"))
              : undefined;

  async function check() {
    if (inFlight.current) return;
    inFlight.current = true;
    // Failures arrive through onFailure; the settled result only matters for unlocking.
    await settlePromise(() =>
      runAppUpdateCheck({
        applyMode: "immediate",
        onFailure: (message) => alert(m(msg("Update failed")), message),
        onStateChange: setState,
      }),
    );
    inFlight.current = false;
  }

  return (
    <GroupedRow
      icon="arrow.clockwise"
      title={m(msg("Check for updates"))}
      subtitle={installed}
      {...(status === undefined ? {} : { detail: status })}
      disabled={state === "checking" || state === "downloading" || state === "restarting"}
      onPress={() => void check()}
    />
  );
}

function formatDate(date: string): string {
  return new Date(date).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}
