import { chatGptSharingNotice } from "@t3tools/client-runtime/thread-notices";
import type { ServerProvider } from "@t3tools/contracts/server";
import { CHATGPT_USAGE_URL } from "@t3tools/shared/usageLimits";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { openUrl } from "../../platform/native.ts";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert } from "../../ui/uikit.ts";
import { ProviderIcon } from "./ProviderIcon.tsx";

/** Above the model's options: this Codex account runs on the user's ChatGPT plan. */
export function ChatGptSharingStatus(props: { readonly provider: ServerProvider | null }) {
  const theme = useTheme();
  const notice = chatGptSharingNotice(props.provider, useMessages());
  if (notice === null) return null;
  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 12,
        paddingLeft: 12,
        paddingRight: 12,
        paddingTop: 4,
        paddingBottom: 4,
      }}
    >
      <Pressable
        accessibilityTitle={notice.accessibilityLabel}
        onPress={() => alert(notice.title, notice.detail)}
        layout={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44 }}
      >
        <ProviderIcon driver="codex" iconUrl={null} size={14} />
        <Text fontSize={12} color={theme.muted}>
          {notice.label}
        </Text>
      </Pressable>
      <Pressable
        onPress={() => openUrl(CHATGPT_USAGE_URL)}
        layout={{ minHeight: 44, justifyContent: "center" }}
      >
        <Text fontSize={12} fontWeight="medium" color={theme.primaryText}>
          {notice.manageLabel}
        </Text>
      </Pressable>
    </View>
  );
}
