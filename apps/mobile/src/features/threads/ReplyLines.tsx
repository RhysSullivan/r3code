import { Keyboard, Pressable, View } from "react-native";
import {
  referenceLabel,
  replyReferences,
  type AnswerLink,
  type ReplyReference,
} from "@t3tools/client-runtime/message-reply";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { requestThreadMessageJump } from "@t3tools/client-runtime/thread-message-jump";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { AppText as Text } from "../../components/ui/AppText";
import { useOpenLinkedThread } from "./useOpenLinkedThread";

export function ReplyLines({
  thread,
  messageId,
  quotes = [],
  right = false,
}: {
  readonly thread: ScopedThreadRef & {
    readonly origins: ReadonlyMap<string, readonly AnswerLink[]>;
  };
  readonly messageId: string;
  readonly quotes?: readonly ReplyReference[];
  readonly right?: boolean;
}) {
  const origins = thread.origins.get(messageId);
  if (!quotes.length && !origins) return null;
  const references = replyReferences(thread, quotes, origins);
  return references.map((ref) => (
    <ReplyLine key={ref.key} reference={ref} right={right} thread={thread} />
  ));
}

function ReplyLine({
  reference,
  right,
  thread,
}: {
  readonly reference: ReplyReference;
  readonly right: boolean;
  readonly thread: ScopedThreadRef;
}) {
  const open = useOpenLinkedThread();
  const { target, author, preview } = reference;
  const bend = (
    <View
      className={
        right
          ? "mt-3 h-3 w-4 rounded-tr-lg border-r-2 border-t-2 border-foreground-muted/50"
          : "mt-3 h-3 w-4 rounded-tl-lg border-l-2 border-t-2 border-foreground-muted/50"
      }
    />
  );
  return (
    <Pressable
      accessibilityLabel={referenceLabel(reference)}
      accessibilityRole={target ? "button" : "text"}
      disabled={!target}
      onPress={() => {
        if (!target) return;
        Keyboard.dismiss();
        requestThreadMessageJump(scopedThreadKey(target), target.messageId);
        if (scopedThreadKey(target) !== scopedThreadKey(thread)) open(target);
      }}
      className="mb-1 min-h-8 flex-row items-center gap-1.5 px-2 active:opacity-70"
      style={{ maxWidth: right ? "85%" : "100%", alignSelf: right ? "flex-end" : "flex-start" }}
    >
      {!right ? bend : null}
      <Text className="font-t3-medium text-xs text-foreground">{author}</Text>
      <Text className="min-w-0 shrink text-xs text-foreground-muted" numberOfLines={1}>
        {preview}
      </Text>
      {right ? bend : null}
    </Pressable>
  );
}
