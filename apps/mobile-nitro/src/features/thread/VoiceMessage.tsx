import { msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { formatVoiceElapsed } from "../voice/voiceInputPresentation.ts";
import type { MessageAudioState } from "./messageAudioPlayback.logic.ts";

const VOICE_BLUE = "#087AFF";
export const VOICE_HEIGHT = 48;
const ON_BLUE = "#ffffff";
const WAVE_WIDTH = 66;
const BUBBLE = {
  flexDirection: "row",
  alignSelf: "flex-start",
  alignItems: "center",
  height: VOICE_HEIGHT,
} as const;
const PLAY_AREA = {
  height: VOICE_HEIGHT,
  flexDirection: "row",
  alignItems: "center",
  gap: 8,
  paddingLeft: 8,
} as const;
const TIME_AREA = {
  height: VOICE_HEIGHT,
  justifyContent: "center",
  paddingLeft: 8,
  paddingRight: 16,
} as const;

function Wave() {
  return (
    <View layout={{ width: WAVE_WIDTH, flexDirection: "row" }}>
      <Icon name="waveform" size={22} color={ON_BLUE} />
      <Icon name="waveform" size={22} color={ON_BLUE} />
      <Icon name="waveform" size={22} color={ON_BLUE} />
    </View>
  );
}

/**
 * apps/mobile's voice message: the play button and the wave play it, the time opens it. Without
 * `audio` it is a picture of one, as in the composer.
 */
export function VoiceMessage(props: {
  readonly duration: number;
  readonly audio?: MessageAudioState;
  readonly onToggle?: () => void;
  readonly onOpen?: () => void;
}) {
  const m = useMessages();
  const { audio, onToggle, onOpen } = props;
  const duration = audio !== undefined && audio.duration > 0 ? audio.duration : props.duration;
  const progress =
    audio !== undefined && audio.duration > 0
      ? Math.min(1, Math.max(0, audio.currentTime / audio.duration))
      : 0;
  const play = (
    <>
      <View
        layout={{ width: 32, height: 32, alignItems: "center", justifyContent: "center" }}
        style={{ background: ON_BLUE, cornerRadius: 16 }}
      >
        <Icon
          name={audio?.playing ? "pause.fill" : audio?.failed ? "arrow.clockwise" : "play.fill"}
          size={16}
          color={VOICE_BLUE}
        />
      </View>
      <View>
        <View style={{ opacity: progress > 0 || audio?.playing ? 0.5 : 1 }}>
          <Wave />
        </View>
        <View
          layout={{
            position: "absolute",
            top: 0,
            bottom: 0,
            left: 0,
            width: WAVE_WIDTH * progress,
            overflow: "hidden",
          }}
        >
          <Wave />
        </View>
      </View>
    </>
  );
  const time = (
    <Text fontSize={14} fontWeight="medium" color={ON_BLUE} numberOfLines={1} iosRenderer="label">
      {formatVoiceElapsed(progress > 0 && progress < 1 ? audio!.currentTime : duration)}
    </Text>
  );
  return (
    <View layout={BUBBLE} style={{ background: VOICE_BLUE, cornerRadius: VOICE_HEIGHT / 2 }}>
      {onToggle === undefined ? (
        <View layout={PLAY_AREA}>{play}</View>
      ) : (
        <Pressable
          onPress={onToggle}
          accessibilityTitle={
            audio?.playing
              ? m(msg("Pause audio"))
              : audio?.failed
                ? m(msg("Retry audio"))
                : m(msg("Play audio"))
          }
          layout={PLAY_AREA}
        >
          {play}
        </Pressable>
      )}
      {onOpen === undefined ? (
        <View layout={TIME_AREA}>{time}</View>
      ) : (
        <Pressable
          onPress={onOpen}
          accessibilityTitle={m(msg`Open ${{ name: m(msg("Audio")) }}`)}
          layout={TIME_AREA}
        >
          {time}
        </Pressable>
      )}
    </View>
  );
}
