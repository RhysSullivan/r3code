import type {
  PreviewStreamControl,
  PreviewStreamInput,
} from "@t3tools/client-runtime/preview/server-browser-stream";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";

export interface UserHold {
  readonly site: string;
  readonly reason: string;
}

/** Above a page only the user sees: which site it is, what to do there, and the two ways out. */
export function UserHoldRow(props: {
  readonly hold: UserHold;
  readonly control: PreviewStreamControl | null;
  readonly onInput: (input: PreviewStreamInput) => void;
}) {
  const gt = useGT();
  const waiting = props.control === null;
  return (
    <View className="gap-2 border-b border-secondary-border px-4 py-3">
      <View className="flex-row items-center gap-1.5">
        <SymbolView name="lock" size={13} tintColorClassName="accent-foreground" />
        <AppText className="min-w-0 flex-1 font-semibold text-base">{props.hold.site}</AppText>
      </View>
      <AppText className="text-sm">{props.hold.reason}</AppText>
      <AppText className="text-xs text-foreground-muted">
        {gt`Only you see this page. With Done, the agent gets this tab, signed in as you.`}
      </AppText>
      {props.control?.controller === "another-viewer" ? (
        <Button
          label={gt`Use it here`}
          tone="secondary"
          fullWidth
          onPress={() => props.onInput({ type: "takeControl" })}
        />
      ) : (
        <View className="flex-row gap-2">
          <View className="flex-1">
            <Button
              label={gt`Cancel`}
              tone="secondary"
              fullWidth
              disabled={waiting}
              onPress={() => props.onInput({ type: "cancelHold" })}
            />
          </View>
          <View className="flex-1">
            <Button
              label={gt`Done`}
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
