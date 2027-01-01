import type { VideoPlayerView as NativeVideoPlayerView } from "app-t3uikit";
import { msg } from "gt-i18n";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useRoute } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { useUnloadedAssetUrl } from "../../state/assets.ts";
import type { DetailRoutes } from "../../routes.ts";
import { ActivityIndicator } from "../../ui/ActivityIndicator.tsx";
import { Button } from "../../ui/Button.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useFloatingBottom } from "../../ui/bottomInsets.ts";
import { useSafeArea } from "../../ui/safeArea.ts";
import { useTheme } from "../../ui/theme.ts";
import { mediaLibraryKind } from "../../ui/uikit.ts";
import { VideoPlayerView } from "../../ui/VideoPlayerView.tsx";
import {
  inferMediaMimeType,
  MediaMenu,
  openElsewhereHint,
  saveMediaUrlToLibrary,
  shareMediaUrl,
  type UrlMediaInfo,
} from "./FilePreviews.tsx";

const SAVED_STATE_MS = 2_000;
/** Saving a video to the library and sharing it, with what each is doing right now. */
export function useVideoActions(url: string, media: UrlMediaInfo) {
  const m = useMessages();
  const [busy, setBusy] = useState<"save" | "share" | null>(null);
  const [saved, setSaved] = useState(false);
  const mountedRef = useRef(true);
  const savedTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearTimeout(savedTimerRef.current);
    };
  }, []);

  const mimeType = inferMediaMimeType(media.name, url, media.mimeType);
  const save = () => {
    if (busy !== null) return;
    clearTimeout(savedTimerRef.current);
    setSaved(false);
    setBusy("save");
    void saveMediaUrlToLibrary(url, media, m).then((ok) => {
      if (!mountedRef.current) return;
      setBusy(null);
      if (ok) {
        setSaved(true);
        savedTimerRef.current = setTimeout(() => {
          if (mountedRef.current) setSaved(false);
        }, SAVED_STATE_MS);
      }
    });
  };
  const share = () => {
    if (busy !== null) return;
    setBusy("share");
    void shareMediaUrl(url, media, m).finally(() => {
      if (mountedRef.current) setBusy(null);
    });
  };
  return {
    busy,
    saved,
    save,
    share,
    canSaveToLibrary: mimeType !== null && mediaLibraryKind(mimeType) !== null,
  };
}

function VideoActionBar(props: {
  readonly url: string;
  readonly media: UrlMediaInfo;
  readonly dark?: boolean;
}) {
  const theme = useTheme();
  const m = useMessages();
  const {
    busy,
    saved,
    canSaveToLibrary,
    save: handleSave,
    share: handleShare,
  } = useVideoActions(props.url, props.media);
  const background = props.dark ? "rgba(255, 255, 255, 0.16)" : theme.secondaryButton;
  const foreground = props.dark ? "#ffffff" : theme.secondaryButtonForeground;
  const disabledForeground = props.dark ? "rgba(255, 255, 255, 0.5)" : theme.muted;

  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: props.dark ? "flex-end" : "flex-start",
        gap: props.dark ? 8 : 2,
      }}
    >
      {canSaveToLibrary ? (
        <Pressable
          onPress={handleSave}
          layout={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: 6,
            minHeight: props.dark ? 44 : 34,
            paddingLeft: props.dark ? 16 : 12,
            paddingRight: props.dark ? 16 : 12,
          }}
          style={{ background, cornerRadius: 999 }}
        >
          {busy === "save" ? (
            <ActivityIndicator />
          ) : (
            <Icon
              name={saved ? "checkmark" : "tray.and.arrow.down"}
              size={props.dark ? 16 : 14}
              color={busy !== null ? disabledForeground : foreground}
            />
          )}
          <Text
            fontSize={props.dark ? 14 : 13}
            fontWeight="medium"
            color={busy !== null ? disabledForeground : foreground}
            numberOfLines={1}
            iosRenderer="label"
          >
            {busy === "save"
              ? m(msg("Saving…"))
              : saved
                ? m(msg({ context: "confirmation after saving media" })`Saved`)
                : m(msg({ context: "verb, saves video to device library" })`Save`)}
          </Text>
        </Pressable>
      ) : (
        <Pressable
          onPress={handleShare}
          layout={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: 6,
            minHeight: props.dark ? 44 : 34,
            paddingLeft: props.dark ? 16 : 12,
            paddingRight: props.dark ? 16 : 12,
          }}
          style={{ background, cornerRadius: 999 }}
        >
          {busy === "share" ? (
            <ActivityIndicator />
          ) : (
            <Icon
              name="square.and.arrow.up"
              size={props.dark ? 16 : 14}
              color={busy !== null ? disabledForeground : foreground}
            />
          )}
          <Text
            fontSize={props.dark ? 14 : 13}
            fontWeight="medium"
            color={busy !== null ? disabledForeground : foreground}
            numberOfLines={1}
            iosRenderer="label"
          >
            {busy === "share" ? m(msg("Opening share sheet…")) : m(msg("Save or share"))}
          </Text>
        </Pressable>
      )}
      {canSaveToLibrary ? (
        <Pressable
          onPress={handleShare}
          accessibilityTitle={m(msg("Save or share video"))}
          layout={{
            width: 44,
            height: 44,
            alignItems: "center",
            justifyContent: "center",
          }}
          style={props.dark ? { background, cornerRadius: 22 } : undefined}
        >
          {busy === "share" ? (
            <ActivityIndicator />
          ) : (
            <Icon
              name="square.and.arrow.up"
              size={16}
              color={busy !== null ? disabledForeground : props.dark ? foreground : theme.muted}
            />
          )}
        </Pressable>
      ) : null}
    </View>
  );
}

function MaybeMediaMenu(props: {
  readonly player: NativeVideoPlayerView | null;
  readonly fill?: boolean;
  readonly url: string;
  readonly media: UrlMediaInfo | undefined;
  readonly children: ReactNode;
}) {
  return props.media === undefined ? (
    props.children
  ) : (
    <MediaMenu url={props.url} media={props.media} fill={props.fill ?? false} player={props.player}>
      {props.children}
    </MediaMenu>
  );
}

export function VideoPreviewScreen() {
  const { url, name, mimeType } = useRoute().params as DetailRoutes["VideoPreview"];
  const { top } = useSafeArea("top");
  const theme = useTheme();
  return (
    <View layout={{ flex: 1, paddingTop: top }} style={{ background: theme.screen }}>
      <NavigationBar title={{ text: name }} />
      <VideoFilePreview url={url} media={{ name, mimeType }} autoplay />
    </View>
  );
}

interface VideoFilePreviewProps {
  readonly playerRef?: (player: NativeVideoPlayerView | null) => void;
  readonly url: string | null;
  readonly autoplay?: boolean;
  readonly media?: UrlMediaInfo;
}

/** Native video player that fills its screen, for workspace files and attachments. */
export function VideoFilePreview(props: VideoFilePreviewProps) {
  const file = useUnloadedAssetUrl(props.url);
  return <VideoFile key={file.url} {...props} url={file.url} onLoaded={file.setLoaded} />;
}

function VideoFile(
  props: VideoFilePreviewProps & { readonly onLoaded?: (loaded: boolean) => void },
) {
  const theme = useTheme();
  const m = useMessages();
  const insets = useSafeArea("left", "right");
  const controlsBottom = useFloatingBottom(12);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [player, setPlayer] = useState<NativeVideoPlayerView | null>(null);

  if (props.url === null) {
    return (
      <View
        layout={{ flex: 1, alignItems: "center", justifyContent: "center" }}
        style={{ background: theme.subtle }}
      >
        <ActivityIndicator />
      </View>
    );
  }

  return (
    <View layout={{ flex: 1 }} style={{ background: error !== null ? theme.subtle : "#000000" }}>
      {error !== null ? (
        <View
          layout={{
            flex: 1,
            alignItems: "center",
            justifyContent: "center",
            gap: 12,
            paddingLeft: 24,
            paddingRight: 24,
          }}
        >
          <Text fontSize={14} color={theme.muted} textAlign="center" numberOfLines={0}>
            {error}
          </Text>
          <Button
            label={m(msg("Try again"))}
            tone="secondary"
            onPress={() => {
              setError(null);
              setAttempt((value) => value + 1);
            }}
          />
        </View>
      ) : (
        <MaybeMediaMenu url={props.url} media={props.media} player={player} fill>
          <VideoPlayerView
            playerRef={(view) => {
              setPlayer(view);
              props.playerRef?.(view);
            }}
            key={`${props.url}:${attempt}`}
            url={props.url}
            autoplay={props.autoplay ?? false}
            showsControls
            layout={{ flex: 1 }}
            onReady={() => props.onLoaded?.(true)}
            onError={(message) => {
              props.onLoaded?.(false);
              setError(message || openElsewhereHint(m));
            }}
          />
        </MaybeMediaMenu>
      )}
      {props.media ? (
        <View
          layout={{
            paddingTop: 12,
            paddingBottom: controlsBottom,
            paddingLeft: insets.left + 16,
            paddingRight: insets.right + 16,
          }}
        >
          <VideoActionBar url={props.url} media={props.media} dark={error === null} />
        </View>
      ) : null}
    </View>
  );
}
