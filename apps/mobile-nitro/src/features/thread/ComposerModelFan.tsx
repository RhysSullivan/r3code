import { useAtomValue } from "@effect/atom-react";
import { modelFan, modelFanIndex } from "@t3tools/client-runtime/model-fan";
import { radialModels } from "@t3tools/client-runtime/radial-models";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { resolveModelPreferences } from "@t3tools/shared/serverSettings";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { type ReactNode, type RefObject, useRef, useState } from "react";
import { AnimationCurve, Text, View, type ViewProps, type ViewRef } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { isQueuedRunEditSaving } from "../../state/threadRun.ts";
import { HoldSlide } from "../../ui/HoldSlide.tsx";
import { useTheme } from "../../ui/theme.ts";
import { pickThreadModel, type useThreadPicks } from "../modelPicker/ModelPicker.tsx";
import type { ModelOption } from "../modelPicker/modelOptions.ts";
import { ProviderIcon } from "../modelPicker/ProviderIcon.tsx";

const CHOICE_HEIGHT = 66;
const LABEL_WIDTH = 216;
/** Closer to the top than this, the label above the choices has no room. */
const LABEL_MIN_ORIGIN = 270;

interface ShownFan {
  readonly fan: ReturnType<typeof modelFan>;
  readonly choices: ReadonlyArray<ModelOption>;
  /** The choice under the finger, or -1. */
  readonly index: number;
  /** The chat's column in the window: the fan stays in it, also beside a list. */
  readonly column: { readonly x: number; readonly y: number; readonly width: number };
}

interface ComposerModelFanState {
  readonly shown: Atom.Writable<ShownFan | null>;
  /** Spans the column at the composer's bottom edge, to measure and draw from. */
  readonly column: RefObject<ViewRef | null>;
}

export function useComposerModelFan(): ComposerModelFanState {
  const [shown] = useState(() => Atom.make<ShownFan | null>(null));
  const column = useRef<ViewRef | null>(null);
  return { shown, column };
}

/** Holding the model chip fans out up to four favorites; letting go over one picks it. */
export function ComposerModelFan(props: {
  readonly fan: ComposerModelFanState;
  readonly threadRef: ScopedThreadRef;
  readonly picks: ReturnType<typeof useThreadPicks>;
  readonly enabled: boolean;
  readonly layout: ViewProps["layout"];
  readonly children: ReactNode;
}) {
  const { picks, threadRef } = props;
  const { shown, column } = props.fan;
  // Kept in the registry until the finger lifts, whichever part of the composer draws meanwhile.
  useAtomValue(shown, (fan) => fan !== null);
  const offered = picks.options.filter((option) => !option.isHidden);
  const start = (x: number, y: number) => {
    const frame = column.current?.getFrameInWindow();
    const { config, selection } = picks;
    if (frame === undefined || config === null || selection === null) return false;
    const choices = radialModels(
      offered.map((option) => ({ ...option, slug: option.selection.model })),
      config.providers,
      resolveModelPreferences(config.settings).favorites,
      config.settings.defaultModelSelection,
      selection,
    );
    if (choices.length === 0) return false;
    appAtomRegistry.set(shown, {
      fan: modelFan({ x: x - frame.x, y }, frame.width, choices.length),
      choices,
      index: -1,
      column: { x: frame.x, y: frame.y, width: frame.width },
    });
    return true;
  };
  const move = (x: number, y: number) => {
    const current = appAtomRegistry.get(shown);
    if (current === null) return false;
    const index = modelFanIndex(current.fan, { x: x - current.column.x, y });
    if (index === current.index) return false;
    appAtomRegistry.set(shown, { ...current, index });
    return index >= 0;
  };
  const end = (x: number, y: number, cancelled: boolean) => {
    const current = appAtomRegistry.get(shown);
    if (current === null) return;
    appAtomRegistry.set(shown, null);
    if (cancelled || !props.enabled || isQueuedRunEditSaving(threadRef)) return;
    const pick = current.choices[modelFanIndex(current.fan, { x: x - current.column.x, y })];
    const fresh = offered.find((option) => option.key === pick?.key);
    if (fresh !== undefined && fresh.key !== picks.current?.key) {
      pickThreadModel(threadRef, fresh, picks.stored, picks.selection);
    }
  };
  return (
    <HoldSlide
      enabled={props.enabled && picks.options.length > 1}
      onStart={start}
      onMove={move}
      onEnd={end}
      layout={props.layout}
    >
      {props.children}
    </HoldSlide>
  );
}

/** Drawn as the composer's last child, over it and the conversation. Touches stay with the chip. */
export function ComposerModelFanOverlay(props: {
  readonly fan: ComposerModelFanState;
  /** The composer's own insets in the column. */
  readonly outer: { readonly left: number; readonly right: number; readonly bottom: number };
}) {
  const { outer } = props;
  const shown = useAtomValue(props.fan.shown);
  return (
    <View
      ref={props.fan.column}
      isUserInteractionEnabled={false}
      layout={{
        position: "absolute",
        left: -outer.left,
        right: -outer.right,
        bottom: 0,
        height: 0,
      }}
    >
      {shown === null ? null : <Fan {...shown} below={outer.bottom} />}
    </View>
  );
}

const fadeIn = (view: ViewRef | null) => {
  if (view === null) return;
  view.opacity = 0;
  const fade = view.animate(0.11, AnimationCurve.EaseOut, () => {
    view.opacity = 1;
  });
  fade.startAnimation();
  return () => fade.stopAnimation(true);
};

function Fan(props: ShownFan & { readonly below: number }) {
  const theme = useTheme();
  const m = useMessages();
  const { choices, column, fan, index } = props;
  const active = choices[index];
  return (
    <View
      ref={fadeIn}
      layout={{
        position: "absolute",
        left: 0,
        right: 0,
        top: -column.y,
        height: column.y + props.below,
      }}
      style={{ background: "rgba(0,0,0,0.2)" }}
    >
      {fan.origin.y < LABEL_MIN_ORIGIN ? null : (
        <View
          layout={{
            position: "absolute",
            top: fan.origin.y - 246,
            left: Math.max(
              8,
              Math.min(column.width - LABEL_WIDTH - 8, fan.origin.x - LABEL_WIDTH / 2),
            ),
            width: LABEL_WIDTH,
            alignItems: "center",
            paddingLeft: 12,
            paddingRight: 12,
            paddingTop: 8,
            paddingBottom: 8,
          }}
          style={{
            background: theme.sheetSolid,
            cornerRadius: 12,
            boxShadow: [{ offsetX: 0, offsetY: 4, blurRadius: 8, color: "rgba(0,0,0,0.12)" }],
          }}
        >
          <Text
            fontSize={14}
            lineHeight={20}
            fontWeight="medium"
            color={theme.foreground}
            numberOfLines={1}
          >
            {active?.label ?? m(msg("Release to cancel"))}
          </Text>
          {active === undefined ? null : (
            <Text fontSize={12} lineHeight={16} color={theme.muted} numberOfLines={1}>
              {active.providerLabel}
            </Text>
          )}
        </View>
      )}
      {fan.targets.map((point, at) => {
        const option = choices[at];
        if (option === undefined) return null;
        const selected = at === index;
        return (
          <View
            key={option.key}
            layout={{
              position: "absolute",
              width: point.width,
              height: CHOICE_HEIGHT,
              left: point.x - point.width / 2,
              top: point.y - CHOICE_HEIGHT / 2 - (selected ? 5 : 0),
              alignItems: "center",
              justifyContent: "center",
              gap: 4,
              paddingLeft: 4,
              paddingRight: 4,
              borderWidth: 1,
            }}
            style={{
              background: theme.sheetSolid,
              cornerRadius: 16,
              borderColor: selected ? theme.foreground : theme.border,
              boxShadow: [
                {
                  offsetX: 0,
                  offsetY: selected ? 8 : 4,
                  blurRadius: selected ? 16 : 8,
                  color: "rgba(0,0,0,0.12)",
                },
              ],
            }}
          >
            <ProviderIcon driver={option.driver} iconUrl={option.providerIconUrl} size={23} />
            <Text
              fontSize={12}
              fontWeight="medium"
              color={theme.foreground}
              numberOfLines={1}
              iosRenderer="core-text"
              ellipsizeMode="tail"
            >
              {option.shortName}
            </Text>
          </View>
        );
      })}
    </View>
  );
}
