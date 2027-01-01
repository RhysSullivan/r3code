import { managedRuntimeModeNotice } from "@t3tools/client-runtime/thread-notices";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { setComposerRuntimeMode } from "../../state/threads.ts";
import { Button } from "../../ui/Button.tsx";
import { useTheme } from "../../ui/theme.ts";
import { RUNTIME_MODE_CHOICES, type useThreadPicks } from "../modelPicker/ModelPicker.tsx";

/** apps/mobile's ManagedRuntimeModeNotice. Switching sets the composer's mode for the next send. */
export function ManagedRuntimeModeNotice(props: {
  readonly threadRef: ScopedThreadRef;
  readonly picks: ReturnType<typeof useThreadPicks>;
}) {
  const theme = useTheme();
  const m = useMessages();
  const { config, current, runtimeMode } = props.picks;
  const supported = current?.supportedRuntimeModes ?? [];
  const notice = managedRuntimeModeNotice(
    {
      policy: config?.managedPolicy,
      runtimeMode,
      choices:
        supported.length === 0
          ? RUNTIME_MODE_CHOICES
          : RUNTIME_MODE_CHOICES.filter((choice) => supported.includes(choice.mode)),
    },
    m,
  );
  if (notice === null) return null;
  const { fix, text } = notice;
  return (
    <View layout={{ gap: 8, paddingLeft: 16, paddingRight: 16, paddingBottom: 6 }}>
      <Text fontSize={13} lineHeight={18} color={theme.muted}>
        {text}
      </Text>
      {fix === null ? null : (
        <Button
          label={fix.label}
          onPress={() => setComposerRuntimeMode(props.threadRef, fix.mode)}
        />
      )}
    </View>
  );
}
