import type {
  PreviewStreamControl,
  PreviewStreamInput,
} from "@t3tools/client-runtime/preview/server-browser-stream";
import { msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { Button } from "../../ui/Button.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { useTheme } from "../../ui/theme.ts";

export interface UserHold {
  readonly site: string;
  readonly reason: string;
}

/** apps/mobile's UserHoldRow: which site it is, what to do there, and the two ways out. */
export function UserHoldRow(props: {
  readonly hold: UserHold;
  readonly control: PreviewStreamControl | null;
  readonly onInput: (input: PreviewStreamInput) => void;
}) {
  const m = useMessages();
  const theme = useTheme();
  const waiting = props.control === null;
  return (
    <View layout={{ gap: 8, paddingLeft: 16, paddingRight: 16, paddingTop: 8, paddingBottom: 12 }}>
      <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Icon name="lock.fill" size={13} color={theme.foreground} />
        <Text
          fontSize={16}
          fontWeight="semibold"
          color={theme.foreground}
          numberOfLines={0}
          layout={{ flex: 1 }}
        >
          {props.hold.site}
        </Text>
      </View>
      <Text fontSize={14} color={theme.foreground} numberOfLines={0}>
        {props.hold.reason}
      </Text>
      <Text fontSize={12} color={theme.muted} numberOfLines={0}>
        {m(msg("Only you see this page. With Done, the agent gets this tab, signed in as you."))}
      </Text>
      {props.control?.controller === "another-viewer" ? (
        <Button
          label={m(msg("Use it here"))}
          tone="secondary"
          fullWidth
          onPress={() => props.onInput({ type: "takeControl" })}
        />
      ) : (
        <View layout={{ flexDirection: "row", gap: 8 }}>
          <View layout={{ flex: 1 }}>
            <Button
              label={m(msg("Cancel"))}
              tone="secondary"
              fullWidth
              disabled={waiting}
              onPress={() => props.onInput({ type: "cancelHold" })}
            />
          </View>
          <View layout={{ flex: 1 }}>
            <Button
              label={m(msg("Done"))}
              tone="primary"
              fullWidth
              disabled={waiting}
              onPress={() => props.onInput({ type: "handBack" })}
            />
          </View>
        </View>
      )}
    </View>
  );
}
