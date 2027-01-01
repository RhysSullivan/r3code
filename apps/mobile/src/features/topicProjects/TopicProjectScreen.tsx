import { useState, type ComponentProps, type ReactNode } from "react";
import { ScrollView, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ScreenContent } from "../../components/ui/ScreenContent";
import { useBarOverlap } from "../../components/ui/useBarInset";
import { ComposerPopoverHost } from "../threads/ComposerPopoverHost";
import { TopicProjectComposer } from "./TopicProjectComposer";

const MENU_GAP = 12;

/** A scrolling page of the project sheet, with a composer kept above the keyboard under it. */
export function TopicProjectScreen(props: {
  readonly header: ReactNode;
  readonly children: ReactNode;
  readonly composer?: Pick<ComponentProps<typeof TopicProjectComposer>, "target" | "name">;
}) {
  const insets = useSafeAreaInsets();
  const barOverlap = useBarOverlap();
  const popoverHeight = useSharedValue(0);
  const [scrollHeight, setScrollHeight] = useState(0);
  return (
    <KeyboardAvoidingView
      automaticOffset
      behavior="padding"
      collapsable={false}
      className="flex-1 bg-sheet"
    >
      {props.header}
      <ScreenContent>
        <View className="flex-1">
          <ComposerPopoverHost hidden={props.composer === undefined} popoverHeight={popoverHeight}>
            <ScrollView
              nestedScrollEnabled
              className="flex-1"
              contentInsetAdjustmentBehavior="automatic"
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode="interactive"
              contentContainerClassName="gap-6 px-5 pt-3"
              contentContainerStyle={{
                paddingBottom: props.composer ? 24 : Math.max(insets.bottom, 18) + 18,
              }}
              onLayout={(event) => setScrollHeight(Math.round(event.nativeEvent.layout.height))}
            >
              {props.children}
            </ScrollView>
            {props.composer ? (
              <TopicProjectComposer
                {...props.composer}
                menuMaxHeight={Math.max(0, scrollHeight - barOverlap - MENU_GAP)}
              />
            ) : null}
          </ComposerPopoverHost>
        </View>
      </ScreenContent>
    </KeyboardAvoidingView>
  );
}
