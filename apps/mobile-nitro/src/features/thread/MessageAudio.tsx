import type { AssetResource } from "@t3tools/contracts/assets";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { formatAttachmentSize } from "@t3tools/client-runtime/state/attachments";
import { msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";

import { useFormattingLocale, useMessages } from "../../i18n/messages.ts";
import { t3Platform } from "../../platform/native.ts";
import { refreshAssetUrl } from "../../state/assets.ts";
import { fileIconName, Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { pauseMessageAudio, toggleMessageAudio, useMessageAudio } from "./messageAudioPlayback.ts";
import { VoiceMessage } from "./VoiceMessage.tsx";

/**
 * Where a clip's bytes come from: a web URL, a file the environment signs a URL for, or a
 * recording that has not been sent yet, in the app's cache.
 */
export type MessageAudioSource =
  | { readonly uri: string }
  | { readonly cachePath: string }
  | { readonly resource: AssetResource; readonly srcFragment: string };

const CARD = { width: 280, maxWidth: "100%", marginTop: 4, marginBottom: 4 } as const;
const HEADER = {
  height: 72,
  flexDirection: "row",
  alignItems: "center",
  gap: 12,
  padding: 12,
} as const;
const FILE_ICON = {
  width: 40,
  height: 48,
  alignItems: "center",
  justifyContent: "center",
} as const;
const HEADER_TEXT = { flex: 1, minWidth: 0, gap: 4 } as const;
const CONTROLS = {
  height: 56,
  flexDirection: "row",
  alignItems: "center",
  gap: 12,
  paddingLeft: 12,
  paddingRight: 12,
  paddingBottom: 8,
} as const;
const PLAY_BUTTON = {
  width: 44,
  height: 44,
  alignItems: "center",
  justifyContent: "center",
} as const;
const PROGRESS_COLUMN = { flex: 1, minWidth: 0, gap: 8 } as const;
const PROGRESS_TRACK = { height: 4, flexDirection: "row", overflow: "hidden" } as const;

function timestamp(seconds: number): string {
  const value = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, "0")}`;
}

async function audioUrl(
  environmentId: EnvironmentId,
  source: MessageAudioSource,
): Promise<string | null> {
  if ("uri" in source) return source.uri;
  if ("cachePath" in source) {
    const name = source.cachePath.slice(source.cachePath.lastIndexOf("/") + 1);
    return t3Platform().copyCacheFile(source.cachePath, `message-audio/${name}`);
  }
  const signed = await refreshAssetUrl(environmentId, source.resource);
  return signed === null ? null : signed + source.srcFragment;
}

/**
 * apps/mobile's ThreadInlineFilePreview for audio: a clip of a message, played in place, as a voice
 * bubble when it is a recording. Nothing is fetched and no native player exists until it plays.
 */
export function MessageAudio(props: {
  readonly environmentId: EnvironmentId;
  readonly source: MessageAudioSource;
  readonly name: string;
  readonly sizeBytes?: number;
  /** Seconds, for a recording. */
  readonly voiceDuration?: number | null;
  /** Opens the clip in the file viewer. */
  readonly onOpen?: () => void;
}) {
  const theme = useTheme();
  const m = useMessages();
  const locale = useFormattingLocale();
  const { environmentId, source, onOpen } = props;
  const key = `${environmentId}:${JSON.stringify(source)}`;
  const audio = useMessageAudio(key);
  const toggle = () => toggleMessageAudio(key, () => audioUrl(environmentId, source));
  const open =
    onOpen === undefined
      ? undefined
      : () => {
          pauseMessageAudio();
          onOpen();
        };
  if (props.voiceDuration != null) {
    return (
      <VoiceMessage
        duration={props.voiceDuration}
        audio={audio}
        onToggle={toggle}
        {...(open === undefined ? {} : { onOpen: open })}
      />
    );
  }
  const progress =
    audio.duration > 0 ? Math.min(1, Math.max(0, audio.currentTime / audio.duration)) : 0;
  return (
    <View
      layout={{ ...CARD, borderWidth: 1, overflow: "hidden" }}
      style={{ background: theme.card, borderColor: theme.border, cornerRadius: 12 }}
    >
      <Pressable
        onPress={open ?? toggle}
        accessibilityTitle={m(msg`Open ${{ name: props.name }}`)}
        layout={HEADER}
      >
        <View layout={FILE_ICON} style={{ background: theme.subtle, cornerRadius: 8 }}>
          <Icon name={fileIconName(props.name)} size={26} color={theme.muted} />
        </View>
        <View layout={HEADER_TEXT}>
          <Text fontSize={14} fontWeight="medium" color={theme.foreground} numberOfLines={1}>
            {props.name}
          </Text>
          <Text fontSize={12} color={theme.muted} numberOfLines={1}>
            {props.sizeBytes === undefined
              ? m(msg("Audio"))
              : m(msg`Audio · ${{ size: formatAttachmentSize(props.sizeBytes, m, locale) }}`)}
          </Text>
        </View>
        <Icon name="chevron.right" size={12} color={theme.muted} />
      </Pressable>
      <View layout={CONTROLS}>
        <Pressable
          onPress={toggle}
          accessibilityTitle={
            audio.playing
              ? m(msg("Pause audio"))
              : audio.failed
                ? m(msg("Retry audio"))
                : m(msg("Play audio"))
          }
          layout={PLAY_BUTTON}
          style={{ background: theme.subtle, cornerRadius: 8 }}
        >
          <Icon name={audio.playing ? "pause" : "play"} size={18} color={theme.foreground} />
        </Pressable>
        <View layout={PROGRESS_COLUMN}>
          <View layout={PROGRESS_TRACK} style={{ background: theme.subtle, cornerRadius: 2 }}>
            <View layout={{ flex: progress }} style={{ background: theme.muted }} />
            <View layout={{ flex: 1 - progress }} />
          </View>
          <Text fontSize={12} color={theme.muted} numberOfLines={1}>
            {audio.failed
              ? m(msg("Unavailable · tap play to retry"))
              : audio.busy
                ? m(msg("Loading…"))
                : `${timestamp(audio.currentTime)} / ${audio.isLoaded ? timestamp(audio.duration) : "--:--"}`}
          </Text>
        </View>
      </View>
    </View>
  );
}
