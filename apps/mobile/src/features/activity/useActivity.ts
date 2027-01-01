import { useEffect } from "react";
import { appAtomRegistry } from "../../state/atom-registry";
import { useAtomValue } from "@effect/atom-react";
import { messagesToKeep, rememberActivityReplies } from "@t3tools/client-runtime/activity";

import { activityListAtom } from "./activityApi";
import { useKeepMessagesReady } from "./useKeepMessagesReady";

/**
 * For as long as the workspace is open, whichever page of it shows: keeps what the notifications
 * lead to on the device. Returns whether one of them is new.
 */
export function useActivityNews(): boolean {
  const activity = useAtomValue(activityListAtom(false));
  const { items, projects, hasNews } = activity;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- deliver newly identified replies to open chat timelines
  useEffect(
    () => rememberActivityReplies(appAtomRegistry, activity, projects),
    [activity, projects],
  );
  useKeepMessagesReady("activity", messagesToKeep(items, projects));
  return hasNews;
}
