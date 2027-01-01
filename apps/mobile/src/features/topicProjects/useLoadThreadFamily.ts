import { useAtomMount, useAtomValue } from "@effect/atom-react";
import { threadFamilyRead, type ThreadFamilyRead } from "@t3tools/client-runtime/state/threads";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { threadFamilies } from "../../state/threads";

/**
 * Loads the finished threads under `ref`, which the thread list leaves out, for as long as the
 * caller is mounted, and says how far that is.
 */
export function useLoadThreadFamily({
  environmentId,
  threadId,
}: ScopedThreadRef): ThreadFamilyRead {
  useAtomMount(threadFamilies.mountAtom(environmentId, threadId, "project-details"));
  return useAtomValue(threadFamilies.familyAtom(environmentId, threadId), threadFamilyRead);
}
