import { useEffect } from "react";
import { appAtomRegistry } from "../../state/registry.ts";
import { useAtomValue } from "@effect/atom-react";
import { messagesToKeep, rememberActivityReplies } from "@t3tools/client-runtime/activity";

import { activityListAtom } from "../../state/activity.ts";
import { useKeepMessagesReady } from "./useKeepMessagesReady.ts";

/**
 * For as long as the workspace is open, whichever page of it shows: keeps what the notifications
 * lead to on the device. Returns whether one of them is new.
 */
export function useActivityNews(): boolean {
  const activity = useAtomValue(activityListAtom(false));
  const { items, projects, hasNews } = activity;
  useEffect(
    () => rememberActivityReplies(appAtomRegistry, activity, projects),
    [activity, projects],
  );
  useKeepMessagesReady("activity", messagesToKeep(items, projects));
  return hasNews;
}
