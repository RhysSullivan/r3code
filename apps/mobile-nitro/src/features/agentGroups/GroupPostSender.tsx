import { useAtomValue } from "@effect/atom-react";
import { isAgentGroupPost } from "@t3tools/contracts/agentGroups";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg } from "gt-i18n";
import { Text } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { environmentThreadShells } from "../../state/threads.ts";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { rem } from "../../ui/typography.ts";

/** In a group chat, what agents write is the conversation: it shows in full, on the left. */
export const isGroupConversationPost = (messageId: string, attribution: string | null): boolean =>
  attribution === "agent" && isAgentGroupPost(messageId);

const LAYOUT = { paddingLeft: 4, paddingTop: 2, paddingBottom: 2, maxWidth: "100%" } as const;

/** Who wrote a post in a group chat. A tap opens that agent's own chat. */
export function GroupPostSender(props: {
  readonly senderRef: ScopedThreadRef;
  readonly onOpen: (threadRef: ScopedThreadRef) => void;
}) {
  const theme = useTheme();
  const m = useMessages();
  const title = useAtomValue(
    environmentThreadShells.quietThreadShellAtom(props.senderRef),
    (shell) => shell?.title.trim(),
  );
  return (
    <Pressable onPress={() => props.onOpen(props.senderRef)} layout={LAYOUT}>
      <Text
        fontSize={rem(0.875)}
        fontWeight="medium"
        color={theme.muted}
        numberOfLines={1}
        iosRenderer="label"
      >
        {title || m(msg("Agent"))}
      </Text>
    </Pressable>
  );
}
