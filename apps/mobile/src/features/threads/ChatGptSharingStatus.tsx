import { chatGptSharingNotice } from "@t3tools/client-runtime/thread-notices";
import * as Dialog from "../../components/ui/Dialog";
import type { ServerProvider } from "@t3tools/contracts/server";
import { CHATGPT_USAGE_URL } from "@t3tools/shared/usageLimits";
import { useMessages } from "gt-react-native";
import { Pressable, View } from "react-native";
import { openExternalLink } from "../../lib/openExternalUrl";
import { AppText as Text } from "../../components/ui/AppText";
import { ProviderIcon } from "../../components/ProviderIcon";

export function ChatGptSharingStatus({ provider }: { provider: ServerProvider | null }) {
  const notice = chatGptSharingNotice(provider, useMessages());
  if (notice === null) return null;
  return (
    <View className="flex-row items-center justify-between gap-3 px-3 py-1">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={notice.accessibilityLabel}
        className="min-h-11 flex-row items-center gap-2"
        onPress={() => Dialog.alert(notice.title, notice.detail)}
      >
        <ProviderIcon provider="codex" size={14} />
        <Text className="text-xs text-foreground-muted">{notice.label}</Text>
      </Pressable>
      <Pressable
        accessibilityRole="link"
        className="min-h-11 justify-center"
        onPress={() => void openExternalLink(CHATGPT_USAGE_URL)}
      >
        <Text className="text-xs font-t3-medium text-primary-text">{notice.manageLabel}</Text>
      </Pressable>
    </View>
  );
}
