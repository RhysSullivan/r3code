import {
  describeScheduledTaskError,
  describeScriptUse,
} from "@t3tools/client-runtime/scheduled-task-script-use";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import { useMessages } from "gt-react";

import { useClientSettings } from "../../hooks/useSettings";
import { useNowMinute } from "../../hooks/useNowMinute";
import { scheduledRelativeLabel } from "./scheduledTasksSettings.logic";

// Use the label's minute tick because the compiler caches render-time Date.now() on the timestamp.
export function ScheduledRelativeLabel(props: { value: string | null }) {
  const messages = useMessages();
  const nowMinute = useNowMinute();
  return scheduledRelativeLabel(props.value, Date.parse(`${nowMinute}:00.000Z`), messages);
}

/** When a task's check last looked, and when and why its last run failed. */
export function ScheduledTaskState({ task }: { task: ScheduledTask }) {
  const messages = useMessages();
  const nowMinute = useNowMinute();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const clock = {
    now: Date.parse(`${nowMinute}:00.000Z`),
    hour12: timestampFormat === "locale" ? undefined : timestampFormat === "12-hour",
  };
  const error = describeScheduledTaskError(task, clock, messages);
  return (
    <>
      {task.scriptUse === undefined ? null : (
        <span className="text-muted-foreground tabular-nums">
          {describeScriptUse(task.scriptUse, clock, messages)}
        </span>
      )}
      {error === null ? null : <span className="text-destructive">{error}</span>}
    </>
  );
}
