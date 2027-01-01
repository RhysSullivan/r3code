import { modelFan, modelFanIndex } from "@t3tools/client-runtime/model-fan";
import { radialModels } from "@t3tools/client-runtime/radial-models";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerConfig } from "@t3tools/contracts/server";
import { resolveModelPreferences } from "@t3tools/shared/serverSettings";
import { useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";
import { useRef, useState, type ReactNode } from "react";
import { View, useWindowDimensions } from "react-native";
import { usePanGesture, GestureDetector } from "react-native-gesture-handler";
import Animated, { FadeIn, ReduceMotion } from "react-native-reanimated";
import { ProviderIcon } from "../../components/ProviderIcon";
import { AppText as Text } from "../../components/ui/AppText";
import { OverlayPortal } from "../../components/ui/OverlayPortal";
import type { ModelOption } from "../../lib/modelOptions";
import { mobilePreferencesAtom } from "../../state/preferences";

type Fan = ReturnType<typeof modelFan> & { readonly choices: readonly ModelOption[] };
type Touch = { readonly absoluteX: number; readonly absoluteY: number };

export function ComposerModelFan(props: {
  readonly children: ReactNode;
  readonly disabled: boolean;
  readonly config: ServerConfig | null;
  readonly current: ModelSelection;
  readonly models: readonly ModelOption[];
  readonly onPick: (model: ModelOption) => void;
}) {
  const gt = useGT();
  const { width } = useWindowDimensions();
  const preferences = useAtomValue(mobilePreferencesAtom);
  const gesture = useRef<Fan | null>(null);
  const last = useRef(-1);
  const [shown, setShown] = useState<{ fan: Fan; index: number } | null>(null);
  const start = ({ absoluteX: x, absoluteY: y }: Touch) => {
    const config = props.config;
    if (!config || props.disabled) return;
    const { favorites } = resolveModelPreferences(config.settings, {
      favorites: AsyncResult.isSuccess(preferences) ? (preferences.value.modelFavorites ?? []) : [],
    });
    const choices = radialModels(
      props.models.filter((o) => !o.isUnavailable && !o.isHidden),
      config.providers,
      favorites,
      config.settings.defaultModelSelection,
      props.current,
    );
    if (!choices.length) return;
    const fan = { ...modelFan({ x, y }, width, choices.length), choices };
    gesture.current = fan;
    last.current = -1;
    setShown({ fan, index: -1 });
    void Haptics.selectionAsync();
  };
  const move = ({ absoluteX: x, absoluteY: y }: Touch) => {
    const fan = gesture.current;
    if (!fan) return;
    const index = modelFanIndex(fan, { x, y });
    if (index === last.current) return;
    last.current = index;
    setShown({ fan, index });
    if (index >= 0) void Haptics.selectionAsync();
  };
  const finish = ({ absoluteX: x, absoluteY: y }: Touch, success: boolean) => {
    const fan = gesture.current;
    if (!fan) return;
    gesture.current = null;
    setShown(null);
    if (!success || props.disabled) return;
    const pick = fan.choices[modelFanIndex(fan, { x, y })];
    const fresh = props.models.find((o) => o.key === pick?.key && !o.isUnavailable && !o.isHidden);
    if (
      fresh &&
      (fresh.selection.instanceId !== props.current.instanceId ||
        fresh.selection.model !== props.current.model)
    )
      props.onPick(fresh);
  };
  const pan = usePanGesture({
    enabled: !props.disabled && props.models.length > 1,
    maxPointers: 1,
    activateAfterLongPress: 260,
    runOnJS: true,
    onActivate: start,
    onUpdate: move,
    onFinalize: (event) => finish(event, !event.canceled),
  });
  const active = shown?.fan.choices[shown.index];
  return (
    <>
      <GestureDetector gesture={pan}>
        <View collapsable={false} className="min-w-0 shrink">
          {props.children}
        </View>
      </GestureDetector>
      {shown && (
        <OverlayPortal>
          <Animated.View
            pointerEvents="none"
            className="absolute inset-0 bg-black/20"
            entering={FadeIn.duration(110).reduceMotion(ReduceMotion.System)}
          >
            {shown.fan.origin.y >= 270 && (
              <View
                className="absolute items-center rounded-xl bg-sheet px-3 py-2 shadow-md"
                style={{
                  top: shown.fan.origin.y - 246,
                  left: Math.max(8, Math.min(width - 224, shown.fan.origin.x - 108)),
                  width: 216,
                }}
              >
                <Text className="text-sm text-foreground font-t3-medium" numberOfLines={1}>
                  {active?.label ?? gt`Release to cancel`}
                </Text>
                {active && (
                  <Text className="text-xs text-foreground-muted" numberOfLines={1}>
                    {active.providerLabel}
                  </Text>
                )}
              </View>
            )}
            {shown.fan.targets.map((point, i) => {
              const option = shown.fan.choices[i];
              if (!option) return null;
              const selected = shown.index === i;
              return (
                <View
                  key={option.key}
                  className={
                    selected
                      ? "absolute items-center justify-center gap-1 rounded-2xl border border-foreground bg-sheet shadow-lg"
                      : "absolute items-center justify-center gap-1 rounded-2xl border border-border bg-sheet shadow-md"
                  }
                  style={{
                    width: point.width,
                    left: point.x - point.width / 2,
                    top: point.y - 33 - (selected ? 5 : 0),
                    height: 66,
                  }}
                >
                  <ProviderIcon
                    provider={option.providerDriver}
                    iconUrl={option.providerIconUrl}
                    size={23}
                  />
                  <Text
                    className="text-xs text-foreground font-t3-medium px-1"
                    adjustsFontSizeToFit
                    minimumFontScale={0.75}
                    numberOfLines={1}
                  >
                    {option.shortName ?? option.label}
                  </Text>
                </View>
              );
            })}
          </Animated.View>
        </OverlayPortal>
      )}
    </>
  );
}
