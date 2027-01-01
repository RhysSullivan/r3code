import { needDescription, needLabel, needOfMessage } from "@t3tools/client-runtime/activity-title";
import type { NotificationNeed } from "@t3tools/contracts/notificationNeed";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useMessages } from "gt-react";

import { cn } from "../../lib/utils";
import { useQuietThreadShellSelector } from "../../state/entities";

/** The one mark on whatever waits for the user, which says what it wants. */
export function NeedMark(props: { readonly need: NotificationNeed; readonly className?: string }) {
  const m = useMessages();
  return (
    <span
      role="img"
      aria-label={needDescription(props.need, m)}
      className={cn(
        "inline-flex h-4 shrink-0 items-center rounded-sm bg-warning-surface px-1.5 text-xs font-medium text-warning-foreground",
        props.className,
      )}
    >
      {needLabel(props.need, m)}
    </span>
  );
}

/** The same above a message in its chat, for as long as it waits. */
export function MessageNeedMark(props: {
  readonly threadRef: ScopedThreadRef | null;
  readonly messageId: string;
}) {
  const need = useQuietThreadShellSelector(props.threadRef, (shell) =>
    needOfMessage(shell?.source.userNotification, props.messageId),
  );
  return need === undefined ? null : <NeedMark need={need} className="mb-1.5" />;
}
