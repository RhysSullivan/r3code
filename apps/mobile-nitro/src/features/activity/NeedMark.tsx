import { useAtomValue } from "@effect/atom-react";
import { needLabel, needOfMessage } from "@t3tools/client-runtime/activity-title";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { NotificationNeed } from "@t3tools/contracts/notificationNeed";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { environmentThreadShells } from "../../state/threads.ts";
import { useTheme } from "../../ui/theme.ts";
import { rem, useTextRoles } from "../../ui/typography.ts";

const MARK_LAYOUT = {
  flexShrink: 0,
  alignSelf: "flex-start",
  paddingLeft: rem(0.375),
  paddingRight: rem(0.375),
} as const;
const IN_CHAT_LAYOUT = { flexDirection: "row", marginBottom: rem(0.375) } as const;

/** The one mark on whatever waits for the user, which says what it wants. */
export function NeedMark(props: { readonly need: NotificationNeed }) {
  const m = useMessages();
  const theme = useTheme();
  const textSize = useTextRoles();
  return (
    <View
      layout={MARK_LAYOUT}
      style={{ background: theme.warningBackground, cornerRadius: rem(0.375) }}
    >
      <Text
        fontSize={textSize("footnote")}
        fontWeight="medium"
        color={theme.warningForeground}
        numberOfLines={1}
        iosRenderer="core-text"
      >
        {needLabel(props.need, m)}
      </Text>
    </View>
  );
}

/** The same above a message in its chat, for as long as it waits. */
export function MessageNeedMark(props: {
  readonly threadRef: ScopedThreadRef;
  readonly messageId: string;
}) {
  const need = useAtomValue(
    environmentThreadShells.quietThreadShellAtom(props.threadRef),
    (shell) => needOfMessage(shell?.source.userNotification, props.messageId),
  );
  return need === undefined ? null : (
    <View layout={IN_CHAT_LAYOUT}>
      <NeedMark need={need} />
    </View>
  );
}
