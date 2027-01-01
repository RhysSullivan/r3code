import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { requestThreadMessageJump } from "@t3tools/client-runtime/thread-message-jump";
import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import {
  assistantCitationLabel,
  withAssistantCitationComment,
} from "@t3tools/shared/assistantCitations";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AssistantCitationSheet } from "../../components/AssistantCitationSheet";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { closeReply, keepReply } from "../../state/open-reply";
import { isReplyDraftKey } from "../../state/reply-draft-key";
import { changeComposerCitation } from "../../state/use-composer-drafts";
import { useOpenLinkedThread } from "./useOpenLinkedThread";

/** What the draft replies to: the first line in the text box. The draft itself holds the quote. */
export function ComposerReply(props: {
  readonly draftKey: string;
  readonly citation: AssistantCitation;
  readonly locked: boolean;
}) {
  const { draftKey, citation, locked } = props;
  const gt = useGT();
  const openLinkedThread = useOpenLinkedThread();
  const [isOpened, setIsOpened] = useState(false);
  const remove = () => {
    setIsOpened(false);
    if (isReplyDraftKey(draftKey)) closeReply(draftKey);
    else changeComposerCitation(draftKey, null);
  };
  return (
    <View className="flex-row items-center">
      <Pressable
        accessibilityRole="button"
        accessibilityHint={gt`Go to message`}
        onPress={() => {
          // Who looks up what they reply to means to reply to it.
          keepReply();
          requestThreadMessageJump(scopedThreadKey(citation), citation.messageId);
          openLinkedThread(citation);
        }}
        onLongPress={() => setIsOpened(true)}
        className="min-h-[44px] min-w-0 flex-1 flex-row items-center active:opacity-70"
      >
        <View className="me-1 w-[44px] items-center">
          <SymbolView
            name="arrowshape.turn.up.left"
            size={16}
            tintColorClassName="accent-foreground-muted"
            type="monochrome"
          />
        </View>
        <Text numberOfLines={1} className="min-w-0 flex-1 text-sm text-foreground-muted">
          <Text className="font-t3-medium text-sm text-foreground">
            {gt({
              context: "banner title; the message being replied to follows",
            })`Replying to`}
          </Text>
          {`  ${assistantCitationLabel(citation)}`}
        </Text>
      </Pressable>
      {locked ? null : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Cancel reply`}
          onPress={remove}
          className="size-[44px] items-center justify-center active:opacity-70"
        >
          <SymbolView
            name="xmark.circle.fill"
            size={22}
            tintColorClassName="accent-foreground-muted"
          />
        </Pressable>
      )}
      {isOpened ? (
        <AssistantCitationSheet
          citation={citation}
          onClose={() => setIsOpened(false)}
          {...(locked
            ? {}
            : {
                onRemove: remove,
                onCommentChange: (comment: string) =>
                  void changeComposerCitation(
                    draftKey,
                    withAssistantCitationComment(citation, comment),
                  ),
              })}
        />
      ) : null}
    </View>
  );
}
