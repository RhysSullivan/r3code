import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { Responsibility } from "@t3tools/contracts/responsibility";
import { useEffect, useState } from "react";

import { followProjectResponsibilities } from "./topicProjectsApi";

/**
 * Every entry with its words and history, or null until they arrive. Read again whenever the
 * machines' lists change. Null instead of a slug reads nothing.
 */
export function useProjectResponsibilities(environmentId: EnvironmentId, slug: string | null) {
  const [entries, setEntries] = useState<ReadonlyArray<Responsibility> | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the details from the machine each time its pushed list changes
  useEffect(
    () =>
      slug === null ? undefined : followProjectResponsibilities(environmentId, slug, setEntries),
    [environmentId, slug],
  );
  return entries;
}
