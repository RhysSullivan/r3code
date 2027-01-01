import { loneVideoFrame } from "@t3tools/client-runtime/lone-video-frame";
import type { VideoPlayerView as NativeVideoPlayerView } from "app-t3uikit";
import { msg } from "gt-i18n";
import { useCallback, useEffect, useRef, useState } from "react";
import { Image, Text, View } from "nitro-ui-renderer";
import { ImageLoader } from "nitro-ui-renderer/hybrids";

import { useMessages } from "../../i18n/messages.ts";
import { ActivityIndicator } from "../../ui/ActivityIndicator.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { MenuOverlay } from "../../ui/MenuButton.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { videoPoster } from "../../ui/uikit.ts";
import { VideoPlayerView } from "../../ui/VideoPlayerView.tsx";
import { MediaMenu, urlMenuItems, type UrlMediaInfo } from "./FilePreviews.tsx";
import { claimMediaPlayback } from "./mediaPlayback.ts";
import { useVideoActions } from "./VideoFilePreview.tsx";

// Enough for a full-width frame at 3x.
const POSTER_EDGE = 960;
const MAX_WIDTH = 480;
const LONE_VIDEO_MAX_HEIGHT = 360;
const PLAY_BUTTON_SIZE = 48;
/** Room for the name under the play button. */
const NAMED_VIDEO_MIN_HEIGHT = 112;
const ON_MEDIA = "#ffffff";
const ON_MEDIA_MUTED = "rgba(255, 255, 255, 0.8)";
const MEDIA_SCRIM = "rgba(0, 0, 0, 0.6)";
const CENTERED = { alignItems: "center", justifyContent: "center" } as const;
const FILL = { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 } as const;
const NAME_LAYOUT = {
  position: "absolute",
  right: 8,
  bottom: 8,
  maxWidth: "75%",
  paddingLeft: 8,
  paddingRight: 8,
  paddingTop: 4,
  paddingBottom: 4,
} as const;
const PILL_LAYOUT = {
  flexDirection: "row",
  alignItems: "center",
  gap: 6,
  borderWidth: 1,
  paddingLeft: 12,
  paddingRight: 12,
  paddingTop: 6,
  paddingBottom: 6,
} as const;
const ICON_BUTTON_LAYOUT = { width: 44, height: 44, ...CENTERED } as const;

// By the video and not its signed URL, which changes, so a row that scrolls back in keeps its poster.
const posters = new Map<string, { url: string; loader: ImageLoader; loaded: boolean }>();
function videoPosterEntry(identity: string, url: string) {
  const cached = posters.get(identity);
  if (cached !== undefined && (cached.loaded || cached.url === url)) return cached;
  if (posters.size >= 20) posters.delete(posters.keys().next().value!);
  const loader = new ImageLoader(() => videoPoster(url, POSTER_EDGE), { allowCaching: true });
  const entry = { url, loader, loaded: false };
  posters.set(identity, entry);
  return entry;
}

// The URL each video was started with. A recycled row that comes back shows the player where it
// was, not the poster.
const startedVideos = new Map<string, string>();
function rememberStarted(identity: string, url: string) {
  startedVideos.delete(identity);
  if (startedVideos.size >= 20) startedVideos.delete(startedVideos.keys().next().value!);
  startedVideos.set(identity, url);
}

/**
 * apps/mobile's MediaVideoPlayer before playback: the first frame, a play button and the name.
 * Nothing streams until it is tapped, so a feed of videos costs one frame each.
 */
function VideoPoster(props: {
  readonly identity: string;
  readonly url: string;
  readonly label: string;
  readonly name: string | undefined;
  /** The picture's size when the frame is larger than it. */
  readonly picture: { readonly width: number; readonly height: number } | undefined;
  readonly onSize: (width: number, height: number) => void;
  readonly onPlay: () => void;
}) {
  const { identity, url, onSize } = props;
  const m = useMessages();
  const { loader } = videoPosterEntry(identity, url);
  useEffect(() => {
    let live = true;
    const entry = videoPosterEntry(identity, url);
    entry.loader.loadImage().then(
      (frame) => {
        entry.loaded = true;
        if (live) onSize(frame.width, frame.height);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [identity, onSize, url]);
  return (
    <Pressable
      onPress={props.onPlay}
      accessibilityTitle={m(msg`Play ${{ name: props.label }}`)}
      layout={{ flex: 1, ...CENTERED }}
    >
      <Image
        image={loader}
        resizeMode="contain"
        layout={props.picture === undefined ? FILL : { position: "absolute", ...props.picture }}
      />
      <View
        isUserInteractionEnabled={false}
        layout={{ width: PLAY_BUTTON_SIZE, height: PLAY_BUTTON_SIZE, ...CENTERED }}
        style={{ background: MEDIA_SCRIM, cornerRadius: PLAY_BUTTON_SIZE / 2 }}
      >
        <Icon name="play" size={28} color={ON_MEDIA} />
      </View>
      {props.name ? (
        <View
          isUserInteractionEnabled={false}
          layout={NAME_LAYOUT}
          style={{ background: MEDIA_SCRIM, cornerRadius: 4 }}
        >
          <Text fontSize={12} color={ON_MEDIA} numberOfLines={1} iosRenderer="label">
            {props.name}
          </Text>
        </View>
      ) : null}
    </Pressable>
  );
}

/** Save, Share and the rest, always in view under the video. */
function InlineVideoActions(props: {
  readonly url: string;
  readonly media: UrlMediaInfo;
  readonly player: NativeVideoPlayerView | null;
  readonly alignEnd: boolean;
  readonly hidesMore: boolean;
}) {
  const theme = useTheme();
  const m = useMessages();
  const { busy, saved, canSaveToLibrary, save, share } = useVideoActions(props.url, props.media);
  const more = urlMenuItems(props.url, m, props.media, props.player).filter(
    ({ id }) => id !== "save-to-library" && id !== "share",
  );
  const pillBusy = busy === (canSaveToLibrary ? "save" : "share");
  const pillColor = busy === null ? theme.secondaryButtonForeground : theme.muted;
  const shareTitle = m(msg("Save or share"));
  return (
    <View
      layout={{
        width: "100%",
        marginTop: 4,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: props.alignEnd ? "flex-end" : "flex-start",
      }}
    >
      <Pressable
        onPress={canSaveToLibrary ? save : share}
        accessibilityTitle={canSaveToLibrary ? m(msg("Save video")) : shareTitle}
        layout={{ marginRight: 4, minHeight: 44, justifyContent: "center" }}
      >
        <View
          isUserInteractionEnabled={false}
          layout={PILL_LAYOUT}
          style={{
            background: theme.secondaryButton,
            borderColor: theme.borderSubtle,
            cornerRadius: 999,
          }}
        >
          {pillBusy ? (
            <ActivityIndicator />
          ) : (
            <Icon
              name={
                !canSaveToLibrary
                  ? "square.and.arrow.up"
                  : saved
                    ? "checkmark"
                    : "tray.and.arrow.down"
              }
              size={14}
              color={pillColor}
            />
          )}
          <Text
            fontSize={12}
            fontWeight="medium"
            color={pillColor}
            numberOfLines={1}
            iosRenderer="label"
          >
            {!canSaveToLibrary
              ? shareTitle
              : pillBusy
                ? m(msg("Saving…"))
                : saved
                  ? m(msg({ context: "confirmation after saving media" })`Saved`)
                  : m(msg({ context: "verb, saves video to device library" })`Save`)}
          </Text>
        </View>
      </Pressable>
      {canSaveToLibrary ? (
        <Pressable
          onPress={share}
          accessibilityTitle={m(msg("Save or share video"))}
          layout={ICON_BUTTON_LAYOUT}
        >
          {busy === "share" ? (
            <ActivityIndicator />
          ) : (
            <Icon
              name="square.and.arrow.up"
              size={16}
              color={busy === null ? theme.muted : theme.iconSubtle}
            />
          )}
        </Pressable>
      ) : null}
      {more.length > 0 && !props.hidesMore ? (
        <View layout={ICON_BUTTON_LAYOUT}>
          <Icon name="ellipsis" size={16} color={theme.muted} />
          <MenuOverlay
            accessibilityTitle={m(msg("Media actions"))}
            items={more.map(({ id, title, icon }) => ({
              id,
              title,
              group: "",
              on: false,
              systemImage: icon,
            }))}
            onSelect={(id) => more.find((item) => item.id === id)?.onPress()}
          />
        </View>
      ) : null}
    </View>
  );
}

interface InlineVideoProps {
  /** Names the video whatever URL it has just now. */
  readonly identity: string;
  /** `null` until the environment has signed one. */
  readonly url: string | null;
  readonly media: UrlMediaInfo;
  /** Why there is no video to play. */
  readonly unavailable?: { readonly detail?: string | undefined } | undefined;
  readonly cornerRadius?: number | undefined;
  /** The name already stands under the video. */
  readonly hidesName?: boolean;
  /** Save and Share are all an attached video offers under it. */
  readonly hidesMore?: boolean;
  /** A message's only video: the frame takes the video's own shape, up to this width. */
  readonly loneMaxWidth?: number | undefined;
}

/** apps/mobile's MediaVideoPlayer in a message: a video that plays in place. */
export function InlineVideo(props: InlineVideoProps) {
  // List cells hand their state to the next item, so another video starts over.
  return <InlineVideoFrame key={props.identity} {...props} />;
}

function InlineVideoFrame(props: InlineVideoProps) {
  const { identity, url } = props;
  const theme = useTheme();
  const m = useMessages();
  // Signing again while the video plays, or losing the connection, leaves the player alone.
  const [started, setStarted] = useState<{ url: string; autoplay: boolean } | null>(() => {
    const remembered = startedVideos.get(identity);
    return remembered === undefined ? null : { url: remembered, autoplay: false };
  });
  const [failed, setFailed] = useState(false);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const measured = useCallback((width: number, height: number) => {
    // The poster measures first; the player's size must not move a frame that is already placed.
    if (width > 0 && height > 0) setSize((current) => current ?? { width, height });
  }, []);
  const [player, setPlayer] = useState<NativeVideoPlayerView | null>(null);
  const playing = useRef<NativeVideoPlayerView | null>(null);
  const radius = props.cornerRadius ?? 10;
  const isLone = props.loneMaxWidth !== undefined;
  const lone =
    props.loneMaxWidth !== undefined && size !== null
      ? loneVideoFrame(size, {
          maxWidth: props.loneMaxWidth,
          maxHeight: LONE_VIDEO_MAX_HEIGHT,
          minSide: PLAY_BUTTON_SIZE,
        })
      : null;
  const play = () => {
    if (url === null) return;
    claimMediaPlayback(() => playing.current?.pause());
    rememberStarted(identity, url);
    setFailed(false);
    setStarted({ url, autoplay: true });
  };
  const actionUrl = url ?? started?.url ?? null;
  const frame = (
    <View
      layout={{
        ...(lone === null
          ? { width: "100%", maxWidth: MAX_WIDTH, aspectRatio: 16 / 9 }
          : { width: lone.width, height: lone.height, aspectRatio: undefined }),
        overflow: "hidden",
      }}
      style={{ background: "#000000", cornerRadius: radius }}
    >
      {failed || props.unavailable !== undefined ? (
        <View layout={{ flex: 1, ...CENTERED, gap: 8, paddingLeft: 16, paddingRight: 16 }}>
          <Text fontSize={14} color={ON_MEDIA_MUTED} textAlign="center" numberOfLines={0}>
            {props.unavailable?.detail
              ? m(msg`Video unavailable. ${{ detail: props.unavailable.detail }}`)
              : m(msg("Video unavailable"))}
          </Text>
          {failed && url !== null ? (
            <Pressable
              onPress={play}
              accessibilityTitle={m(msg("Retry video"))}
              layout={{ minHeight: 44, paddingLeft: 16, paddingRight: 16, ...CENTERED }}
            >
              <Text fontSize={14} color={ON_MEDIA}>
                {m(msg("Retry"))}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : started !== null ? (
        <VideoPlayerView
          playerRef={(view) => {
            playing.current = view;
            setPlayer(view);
          }}
          url={started.url}
          autoplay={started.autoplay}
          showsControls
          layout={{ flex: 1 }}
          onReady={measured}
          onError={() => {
            startedVideos.delete(identity);
            setStarted(null);
            setFailed(true);
          }}
        />
      ) : url === null ? (
        <View layout={{ flex: 1, ...CENTERED }}>
          <ActivityIndicator />
        </View>
      ) : (
        <VideoPoster
          identity={identity}
          url={url}
          label={props.media.name}
          name={
            props.hidesName || (lone !== null && lone.height < NAMED_VIDEO_MIN_HEIGHT)
              ? undefined
              : props.media.name
          }
          picture={lone?.picture}
          onSize={measured}
          onPlay={play}
        />
      )}
      {isLone ? (
        <View
          isUserInteractionEnabled={false}
          layout={{ ...FILL, borderWidth: 1 }}
          style={{ borderColor: theme.border, cornerRadius: radius }}
        />
      ) : null}
    </View>
  );
  return (
    <View
      layout={{
        width: "100%",
        maxWidth: MAX_WIDTH,
        alignItems: isLone ? "flex-end" : "flex-start",
      }}
    >
      {/* Long press keeps the actions in reach over a video that failed too. */}
      {actionUrl === null ? (
        frame
      ) : (
        <View layout={lone === null ? { width: "100%" } : undefined}>
          <MediaMenu url={actionUrl} media={props.media} player={player}>
            {frame}
          </MediaMenu>
        </View>
      )}
      {actionUrl === null ? null : (
        <InlineVideoActions
          url={actionUrl}
          media={props.media}
          player={player}
          alignEnd={isLone}
          hidesMore={props.hidesMore === true}
        />
      )}
    </View>
  );
}
