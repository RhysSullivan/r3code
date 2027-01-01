import { managedRuntimeModeNotice } from "@t3tools/client-runtime/thread-notices";
import type { ManagedPolicySummary } from "@t3tools/contracts/managedPolicy";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { useMessages } from "gt-react-native";
import { View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import {
  updateComposerDraftSettings,
  useComposerDraftSettings,
} from "../../state/use-composer-drafts";
import { runtimeModeChoicesForSupportedModes } from "./thread-settings-options";

/**
 * Shown while a thread's mode is above its environment's managed ceiling, where the server
 * refuses every turn. Switching sets the draft's mode, which the next send applies first.
 */
export function ManagedRuntimeModeNotice(props: {
  readonly threadKey: string;
  readonly threadRuntimeMode: RuntimeMode;
  readonly supportedRuntimeModes: ReadonlyArray<RuntimeMode> | undefined;
  readonly policy: ManagedPolicySummary | undefined;
}) {
  const messages = useMessages();
  const draftSettings = useComposerDraftSettings(props.threadKey);
  const notice = managedRuntimeModeNotice(
    {
      policy: props.policy,
      runtimeMode: draftSettings.runtimeMode ?? props.threadRuntimeMode,
      choices: runtimeModeChoicesForSupportedModes(props.supportedRuntimeModes),
    },
    messages,
  );
  if (notice === null) return null;
  const { fix, text } = notice;
  return (
    <View className="gap-2 px-4 pb-3">
      <AppText textRole="footnote" className="text-foreground-muted">
        {text}
      </AppText>
      {fix === null ? null : (
        <Button
          label={fix.label}
          onPress={() => updateComposerDraftSettings(props.threadKey, { runtimeMode: fix.mode })}
        />
      )}
    </View>
  );
}
