import { msg } from "gt-i18n";

import { useMessages } from "../../i18n/messages.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { impactHaptic, shareText } from "../../ui/uikit.ts";

const LAYOUT = { width: 30, height: 30, alignItems: "center", justifyContent: "center" } as const;

/** apps/mobile's AssistantShareButton: a response as plain text, through the system's share sheet. */
export function ShareResponseButton(props: { readonly text: string }) {
  const theme = useTheme();
  const m = useMessages();
  if (props.text.trim().length === 0) return null;
  return (
    <Pressable
      onPress={() => {
        impactHaptic();
        shareText(props.text);
      }}
      accessibilityTitle={m(msg("Share response"))}
      layout={LAYOUT}
    >
      <Icon name="square.and.arrow.up" size={13} color={theme.iconSubtle} />
    </Pressable>
  );
}
