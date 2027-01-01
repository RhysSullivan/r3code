import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { READ_ALOUD_SPEEDS } from "@t3tools/contracts/readAloud";
import { msg } from "gt-i18n";
import { AnimationCurve, Text, View, type ViewRef } from "nitro-ui-renderer";
import { memo, useEffect, useRef, useSyncExternalStore } from "react";

import { useFormattingLocale, useMessages } from "../../i18n/messages.ts";
import { preferencesAtom, savePreferences } from "../../state/preferences.ts";
import { ActivityIndicator } from "../../ui/ActivityIndicator.tsx";
import { TABULAR_FONT } from "../../ui/fonts.ts";
import { Icon } from "../../ui/Icon.tsx";
import { MenuOverlay } from "../../ui/MenuButton.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { ComposerSurface } from "../thread/Composer.tsx";
import { readAloudController, readAloudId } from "./playback.ts";
import { getReadAloudAway, scrollToReadAloud, subscribeReadAloudAway } from "./readAloudFollow.ts";
import { alertReadAloudError } from "./readAloudText.ts";

const BAR_HEIGHT = 44;
const BUTTON_LAYOUT = {
  width: BAR_HEIGHT,
  height: BAR_HEIGHT,
  alignItems: "center",
  justifyContent: "center",
} as const;
const LABEL_LAYOUT = { flexShrink: 1, minWidth: 0 } as const;

// The same meter as web's player: newest level on the right, bars resting at a fifth.
const WAVEFORM_BAR_COUNT = 24;
const WAVEFORM_HEIGHT = 16;
const WAVEFORM_REST_SCALE = 0.2;
const WAVEFORM_SECONDS = 0.1;
const WAVEFORM_BARS = Array.from({ length: WAVEFORM_BAR_COUNT }, (_, index) => index);

/** Whether read aloud is at work in this chat. */
export function useReadsAloudHere(threadRef: ScopedThreadRef): boolean {
  return useSyncExternalStore(readAloudController.subscribe, () => {
    const { id, status } = readAloudController.getSnapshot();
    return (
      id?.startsWith(readAloudId(threadRef, "")) === true && status !== "idle" && status !== "error"
    );
  });
}

/**
 * Stops reading once another chat `shows`, or this one closes. Screens opened over it, such as a
 * file, keep it reading.
 */
export function useStopReadAloudOnLeave(threadRef: ScopedThreadRef, shows: boolean): void {
  const prefix = readAloudId(threadRef, "");
  useEffect(() => {
    if (shows) readAloudController.stopMatching((id) => !id.startsWith(prefix));
  }, [shows, prefix]);
  useEffect(() => () => readAloudController.stopMatching((id) => id.startsWith(prefix)), [prefix]);
}

/**
 * Controls for the reply read aloud in this chat, above its composer while it is read: its
 * loudness, speed, pause and stop, and a way back to the word read once it is scrolled away.
 */
export function ReadAloudBar(props: { readonly threadRef: ScopedThreadRef }) {
  return useReadsAloudHere(props.threadRef) ? <ReadAloudControls /> : null;
}

function ReadAloudControls() {
  const theme = useTheme();
  const m = useMessages();
  const speedFormat = new Intl.NumberFormat(useFormattingLocale());
  const { id, status } = useSyncExternalStore(
    readAloudController.subscribe,
    readAloudController.getSnapshot,
  );
  const away = useSyncExternalStore(subscribeReadAloudAway, getReadAloudAway);
  const settings = useAtomValue(preferencesAtom, (preferences) => preferences.readAloud);
  if (id === null) return null;

  const reportError = () => alertReadAloudError(id, m(msg("Could not read aloud")));
  const speedLabel = (speed: number) => m(msg`${{ speed: speedFormat.format(speed) }}×`);
  const changeSpeed = (speed: number) => {
    if (speed === settings.speed) return;
    void savePreferences({ readAloud: { ...settings, speed } }).catch(() => {});
    void readAloudController.setSpeed(speed)?.then(reportError);
  };

  return (
    <ComposerSurface radius={BAR_HEIGHT / 2}>
      <View layout={{ height: BAR_HEIGHT, flexDirection: "row", alignItems: "center" }}>
        {status === "loading" ? (
          <View layout={BUTTON_LAYOUT}>
            <ActivityIndicator />
          </View>
        ) : (
          <BarButton
            title={status === "playing" ? m(msg("Pause reading")) : m(msg("Resume reading"))}
            icon={status === "playing" ? "pause.fill" : "play.fill"}
            onPress={() => {
              if (status === "playing") return readAloudController.pause();
              void readAloudController.resume().then(reportError);
            }}
          />
        )}
        {/* What it is doing; the way back to the word read takes its place once scrolled away. */}
        <View layout={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center" }}>
          {away?.id === id ? (
            <Pressable
              onPress={scrollToReadAloud}
              accessibilityTitle={m(msg("Jump to current"))}
              layout={{
                ...LABEL_LAYOUT,
                height: BAR_HEIGHT,
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
              }}
            >
              <Icon
                name={away.side === "above" ? "arrow.up" : "arrow.down"}
                size={12}
                color={theme.foreground}
              />
              <Text
                fontSize={14}
                fontWeight="medium"
                color={theme.foreground}
                numberOfLines={1}
                layout={LABEL_LAYOUT}
              >
                {m(msg("Jump to current"))}
              </Text>
            </Pressable>
          ) : (
            <Text
              fontSize={14}
              fontWeight="medium"
              color={theme.foreground}
              numberOfLines={1}
              layout={LABEL_LAYOUT}
            >
              {status === "loading"
                ? m(msg("Preparing to read"))
                : status === "paused"
                  ? m(msg("Paused"))
                  : m(msg("Reading aloud"))}
            </Text>
          )}
        </View>
        <Waveform playing={status === "playing"} color={theme.foreground} />
        {/* As wide as the widest speed, so picking one never moves the waveform. */}
        <View
          layout={{
            width: 68,
            height: BAR_HEIGHT,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "flex-end",
            gap: 4,
          }}
        >
          <Text font={TABULAR_FONT} fontSize={14} fontWeight="medium" color={theme.secondary}>
            {speedLabel(settings.speed)}
          </Text>
          <Icon name="chevron.down" size={10} color={theme.iconSubtle} />
          <MenuOverlay
            accessibilityTitle={m(
              msg`Playback speed: ${{ speed: speedFormat.format(settings.speed) }}×`,
            )}
            items={READ_ALOUD_SPEEDS.map((speed) => ({
              id: String(speed),
              title: speedLabel(speed),
              subtitle: "",
              group: "",
              on: speed === settings.speed,
            }))}
            onSelect={(speed) => changeSpeed(Number(speed))}
          />
        </View>
        <BarButton
          title={m(msg("Stop reading"))}
          icon="stop.fill"
          onPress={readAloudController.stop}
        />
      </View>
    </ComposerSurface>
  );
}

function BarButton(props: {
  readonly title: string;
  readonly icon: string;
  readonly onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Pressable onPress={props.onPress} accessibilityTitle={props.title} layout={BUTTON_LAYOUT}>
      <Icon name={props.icon} size={13} color={theme.secondary} />
    </Pressable>
  );
}

/** Its bars move natively, so a new level renders nothing. */
const Waveform = memo(function Waveform(props: {
  readonly playing: boolean;
  readonly color: string;
}) {
  const { playing } = props;
  const container = useRef<ViewRef>(null);
  const bars = useRef<Array<ViewRef | null>>([]);
  useEffect(() => {
    let levels = WAVEFORM_BARS.map(() => 0);
    const draw = () =>
      WAVEFORM_BARS.forEach((index) => {
        const level = levels[index] ?? 0;
        const bar = bars.current[index];
        if (!bar) return;
        bar.opacity = 0.3 + level * 0.55;
        bar.setScale(1, Math.max(WAVEFORM_REST_SCALE, level), 1);
      });
    draw();
    if (!playing) return;
    return readAloudController.subscribeLevel((level) => {
      levels = [...levels.slice(1), level];
      container.current?.animate(WAVEFORM_SECONDS, AnimationCurve.EaseOut, draw).startAnimation(0);
    });
  }, [playing]);
  return (
    <View
      ref={container}
      isUserInteractionEnabled={false}
      layout={{ flexDirection: "row", alignItems: "center", gap: 2, height: BAR_HEIGHT }}
    >
      {WAVEFORM_BARS.map((index) => (
        <View
          key={index}
          ref={(view) => {
            bars.current[index] = view;
          }}
          layout={{ width: 2, height: WAVEFORM_HEIGHT }}
          style={{ background: props.color, cornerRadius: 1 }}
        />
      ))}
    </View>
  );
});
