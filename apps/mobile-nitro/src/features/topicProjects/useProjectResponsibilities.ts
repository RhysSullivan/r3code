import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { Responsibility } from "@t3tools/contracts/responsibility";
import { useEffect, useState } from "react";

import { followProjectResponsibilities } from "../../state/topicProjects.ts";

/**
 * Every entry with its words and history, or null until they arrive. Read again whenever the
 * machines' lists change. Null instead of a slug reads nothing.
 */
export function useProjectResponsibilities(environmentId: EnvironmentId, slug: string | null) {
  const [entries, setEntries] = useState<ReadonlyArray<Responsibility> | null>(null);
  useEffect(
    () =>
      slug === null ? undefined : followProjectResponsibilities(environmentId, slug, setEntries),
    [environmentId, slug],
  );
  return entries;
}
