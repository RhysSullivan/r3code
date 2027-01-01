import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { ReactNode } from "react";

import { useRelativeTimeState } from "../../hooks/useRelativeTimeState";
import { textDirection } from "../../textDirection";

/** One chat of a project: its title and when it last changed. */
export function TopicProjectChatRow(props: {
  readonly thread: EnvironmentThreadShell;
  readonly onOpen: () => void;
  readonly action?: ReactNode;
}) {
  const { thread } = props;
  const updated = useRelativeTimeState(thread.updatedAt);
  return (
    <li className="group/chat flex min-w-0 items-center gap-1 rounded-lg pe-2 hover:bg-accent/50">
      <button
        type="button"
        onClick={props.onOpen}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-lg px-2 py-2 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring in-data-topic-project-panel:py-1.5 in-data-topic-project-panel:text-xs"
      >
        <span className="min-w-0 flex-1 truncate" dir={textDirection(thread.title)}>
          {thread.title}
        </span>
        {updated.status === "relative" ? (
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
            {updated.label}
          </span>
        ) : null}
      </button>
      {props.action === undefined ? null : (
        <span className="shrink-0 opacity-0 group-hover/chat:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
          {props.action}
        </span>
      )}
    </li>
  );
}
