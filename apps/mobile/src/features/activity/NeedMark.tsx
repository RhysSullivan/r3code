import { useAtomValue } from "@effect/atom-react";
import { needDescription, needLabel, needOfMessage } from "@t3tools/client-runtime/activity-title";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { NotificationNeed } from "@t3tools/contracts/notificationNeed";
import { useMessages } from "gt-react-native";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { environmentThreadShells } from "../../state/threads";

/** The one mark on whatever waits for the user, which says what it wants. */
export function NeedMark(props: { readonly need: NotificationNeed }) {
  const m = useMessages();
  return (
    <View
      accessible
      accessibilityLabel={needDescription(props.need, m)}
      className="shrink-0 self-start rounded-md bg-warning px-1.5"
    >
      <Text className="font-t3-medium text-sm text-warning-foreground">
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
    <View className="mb-1.5 flex-row">
      <NeedMark need={need} />
    </View>
  );
}
