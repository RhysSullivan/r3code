import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  referenceLabel,
  replyReferences,
  type ReplyReference,
} from "@t3tools/client-runtime/message-reply";
import { requestThreadMessageJump } from "@t3tools/client-runtime/thread-message-jump";
import { use } from "react";
import { TimelineRowCtx } from "./timelineRowContext";

export function ReplyReferences({
  messageId,
  quotes = [],
  right = false,
}: {
  messageId: string;
  quotes?: readonly ReplyReference[];
  right?: boolean;
}) {
  const ctx = use(TimelineRowCtx);
  const thread = ctx.threadRef;
  if (!thread || ctx.turnItemSource) return null;
  const links = ctx.replyOrigins?.get(messageId);
  if (!links && !quotes.length) return null;
  const references = replyReferences(thread, quotes, links);
  return references.map((ref) => {
    const { target, author, preview } = ref;
    const content = (
      <>
        <span
          aria-hidden
          className={
            right
              ? "order-last me-2 mt-2 h-3 w-4 shrink-0 rounded-tr-lg border-t-2 border-r-2 border-muted-foreground/50"
              : "ms-2 mt-2 h-3 w-4 shrink-0 rounded-tl-lg border-t-2 border-l-2 border-muted-foreground/50"
          }
        />
        <span className="shrink-0 font-medium text-foreground/80">{author}</span>
        <span className="truncate" dir="auto">
          {preview}
        </span>
      </>
    );
    const layout =
      "flex w-fit min-w-0 items-center gap-1.5 text-xs text-muted-foreground " +
      (right ? "max-w-[80%]" : "mb-1 max-w-full");
    return target ? (
      <button
        key={ref.key}
        type="button"
        aria-label={referenceLabel(ref)}
        className={
          layout +
          " min-h-7 cursor-pointer rounded-sm hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        }
        onClick={() => {
          requestThreadMessageJump(scopedThreadKey(target), target.messageId);
          if (scopedThreadKey(target) !== scopedThreadKey(thread))
            ctx.onOpenThread(target.threadId, target.environmentId);
        }}
      >
        {content}
      </button>
    ) : (
      <span key={ref.key} className={layout}>
        {content}
      </span>
    );
  });
}
