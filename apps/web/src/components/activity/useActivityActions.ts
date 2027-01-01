import {
  type ActivityAction,
  type ActivityItem,
  type ActivityPlace,
  chatChange,
  mentionChange,
} from "@t3tools/client-runtime/activity";
import { changeActivityItem, undoActivityItem } from "@t3tools/client-runtime/activity-changes";
import * as ThreadUndo from "@t3tools/client-runtime/state/thread-undo";
import type { ActivityChange } from "@t3tools/contracts/activityChange";
import type { ContextMenuItem } from "@t3tools/contracts/ipc";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { msg, useMessages } from "gt-react";

import { showThreadUndoNotice } from "../../hooks/showThreadUndoNotice";
import { changeGroupMention } from "../../lib/agentGroups";
import { changeChatNotification } from "../../lib/chatNotifications";
import { topicProjectCommands } from "../../lib/topicProjects";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { requestCustomSnooze } from "../customSnoozeDialogStore";
import { pickSnoozePreset, resolveSnoozePresets } from "../Sidebar.snooze";
import type { WayBack } from "./useOpenedActivity";

export type ActivityMenuId = "settle" | "unsettle" | "wake" | "snooze" | `snooze:${string}`;

/** What the user can do with a message, as the menu of a thread has it. */
export interface ActivityMenu {
  readonly items: ReadonlyArray<ContextMenuItem<ActivityMenuId>>;
  readonly run: (id: ActivityMenuId) => Promise<void>;
  /** What the key that settles a thread does with it. Null when it only goes on to the next. */
  readonly key: "settle" | "unsettle" | null;
  readonly runKey: () => void;
}

/**
 * Snoozes, settles and brings back messages of Activity. Their chats are left alone, and so is what
 * a question asks: it goes on waiting for its answer. `leave` goes on to the next one when the open
 * one is about to go, and gives the way back.
 */
export function useActivityActions(
  timestampFormat: TimestampFormat,
  leave: (item: ActivityItem) => WayBack | null,
) {
  const m = useMessages();
  const change = useOrchestrationCommand(topicProjectCommands.changeActivity);
  const changeMention = useOrchestrationCommand(changeGroupMention);
  const changeChat = useOrchestrationCommand(changeChatNotification);

  const act = async (item: ActivityItem, place: Place, action: ActivityAction) => {
    const { targets, group, chat } = item;
    const { environmentId, threadId } = place.chatRef;
    if (targets === null) return;
    const send = async (next: ActivityChange) => {
      if (chat !== undefined) {
        return changeChat({ environmentId, input: chatChange(next, chat) });
      }
      if (group === undefined) {
        return change({ environmentId, input: { slug: place.slug ?? "", change: next } });
      }
      const result = await changeMention({
        environmentId,
        input: { threadId, change: mentionChange(next, group.postId) },
      });
      // The row shows a newer mention by now, which the user has not seen yet.
      return result._tag === "Success" && !result.value.changed
        ? { _tag: "Refused" as const, message: m(msg("There is a newer message from this group")) }
        : result;
    };
    const claim = ThreadUndo.begin("activity", item.id);
    const isLeaving = action.type === "settle" || action.type === "snooze";
    // Before its machine answers, so that the next one is there at once.
    const wayBack = isLeaving ? leave(item) : null;
    const result = await changeActivityItem(appAtomRegistry, item, targets, action, send);
    if (result._tag !== "Success" || !isLeaving) {
      if (result._tag !== "Success") wayBack?.stay();
      claim.finish();
      return;
    }
    showThreadUndoNotice({
      action: action.type === "settle" ? "SettledNotification" : "SnoozedNotification",
      claim,
      undo: async () => {
        const putBack = wayBack?.undo();
        const undone = await undoActivityItem(appAtomRegistry, item, action, send);
        if (undone._tag !== "Success") putBack?.();
        return undone;
      },
      failureTitle:
        action.type === "settle" ? msg("Failed to undo settle") : msg("Failed to undo snooze"),
    });
  };

  const menuOf = (
    item: ActivityItem,
    project: Place,
    /** It was settled while the user had it open, as by their reply. The key then only goes on. */
    isDone = false,
  ): ActivityMenu | null => {
    if (item.targets === null) return null;
    const { environmentId } = project.chatRef;
    const presets = resolveSnoozePresets(new Date(), timestampFormat, environmentId, m);
    const snooze: ContextMenuItem<ActivityMenuId> = {
      id: "snooze",
      label: m(msg({ context: "verb, snooze the thread" })`Snooze`),
      icon: "clock",
      children: [
        ...presets.map((preset) => ({
          id: `snooze:${preset.id}` as const,
          label: preset.label,
          detail: preset.whenLabel,
        })),
        { id: "snooze:custom", label: m(msg("Custom…")), separatorBefore: presets.length > 0 },
      ],
    };
    const key = isDone ? null : item.state === "settled" ? "unsettle" : "settle";
    return {
      key,
      runKey: () => {
        if (key === null) leave(item);
        else void act(item, project, { type: key });
      },
      items: [
        item.state === "settled"
          ? {
              id: "unsettle",
              label: m(msg({ context: "verb, un-settle the thread" })`Un-settle`),
              icon: "circle-check",
            }
          : {
              id: "settle",
              label: m(msg({ context: "verb, settle the thread" })`Settle`),
              icon: "circle-check",
            },
        item.state === "snoozed"
          ? {
              id: "wake",
              label: m(msg({ context: "verb, wake a snoozed thread" })`Wake`),
              icon: "clock",
            }
          : snooze,
      ],
      run: async (id) => {
        if (id === "settle" || id === "unsettle" || id === "wake") {
          return act(item, project, { type: id });
        }
        const choice =
          id === "snooze:custom"
            ? await requestCustomSnooze()
            : pickSnoozePreset(
                presets,
                id.slice("snooze:".length),
                timestampFormat,
                environmentId,
                m,
              );
        if (choice) await act(item, project, { type: "snooze", until: choice.snoozedUntil });
      },
    };
  };
  return { act, menuOf };
}

/** Where a message is from. Only a project has a slug. */
type Place = ActivityPlace & { readonly slug?: string };
