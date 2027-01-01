import { formatAttachmentSize } from "@t3tools/client-runtime/state/attachments";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { imageMimeType } from "@t3tools/shared/image";
import { voiceMessageDuration } from "@t3tools/shared/speech";
import { filePreviewKind } from "@t3tools/shared/filePreview";
import { videoMimeType } from "@t3tools/shared/video";
import { msg } from "gt-i18n";
import { useEffect, useState } from "react";
import { type StackNavigationProp, useNavigation } from "nitro-ui-navigation";
import { Image, Text, View } from "nitro-ui-renderer";
import type { ImageLoader, View as NativeView } from "nitro-ui-renderer/hybrids";

import { useFormattingLocale, useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { useAssetUrlState } from "../../state/assets.ts";
import type { DraftAttachment } from "../../state/composerAttachments.ts";
import { ActivityIndicator } from "../../ui/ActivityIndicator.tsx";
import { fileIconName, Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useAssetImageLoader } from "../../ui/assetImages.ts";
import { colorWithAlpha, useTheme } from "../../ui/theme.ts";
import { MediaMenu, shareMediaUrl } from "../files/FilePreviews.tsx";
import { InlineVideo } from "../files/InlineVideo.tsx";
import {
  attachmentResource,
  isLargePicture,
  openAttachment,
  shownPictureResource,
} from "../files/openAttachment.ts";
import { MessageAudio } from "./MessageAudio.tsx";
import { useMessageAttachmentGallery } from "./messageGallery.tsx";
import { isPendingMedia, PendingMedia, sentImageLoader } from "./PendingMedia.tsx";
import { cachedImageDimensions, displaySize, rememberImageDimensions } from "./ViewedImages.tsx";

// apps/mobile's UserMessageMedia: a 320 pt collage, 20 pt corners and hairline gaps.
const MEDIA_WIDTH = 320;
const MEDIA_RADIUS = 20;
const COLLAGE_HEIGHT = 192;
const HAIRLINE = 1 / 3;
const FILE_MARGIN = { marginTop: 4, marginBottom: 4 } as const;
const NO_PENDING: ReadonlyArray<DraftAttachment> = [];
const INLINE_VIDEO_WIDTH = 224;
export const FILE_CARD_WIDTH = 280;

export function isImageAttachment(attachment: ChatAttachment): boolean {
  return attachment.type === "image" || imageMimeType(attachment) !== null;
}

function isVideoAttachment(attachment: ChatAttachment): boolean {
  return attachment.type === "file" && videoMimeType(attachment) !== null;
}

export function isMediaAttachment(attachment: ChatAttachment): boolean {
  return isImageAttachment(attachment) || isVideoAttachment(attachment);
}

/** The thumbnails a message draws, by attachment id, so the viewer opens from and closes into them. */
type ThumbnailViews = Map<string, NativeView>;

function useOpenAttachment(threadRef: ScopedThreadRef) {
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const readGallery = useMessageAttachmentGallery();
  return (
    attachment: ChatAttachment,
    gallery?: ReadonlyArray<ChatAttachment>,
    views?: ThumbnailViews,
  ) => {
    const message = readGallery(attachment);
    openAttachment(
      navigation,
      threadRef,
      attachment,
      message?.attachments ?? gallery,
      (candidate) => views?.get(candidate.id),
      message?.following,
    );
  };
}

/**
 * A message's image. `fitWidth` draws it at its own shape up to that width, as apps/mobile does for
 * a lone image; otherwise it fills `size` (collage cells).
 */
export function AttachmentImage(props: {
  readonly threadRef: ScopedThreadRef;
  readonly attachment: ChatAttachment;
  readonly gallery: ReadonlyArray<ChatAttachment>;
  readonly views: ThumbnailViews;
  readonly fitWidth?: number;
  readonly size?: { readonly width: number | undefined; readonly height: number };
  readonly cornerRadius: number;
  readonly background: string;
  /** What this phone sent, drawn until the uploaded picture is there. */
  readonly sent?: ImageLoader | undefined;
}) {
  const { attachment, sent, views } = props;
  const open = useOpenAttachment(props.threadRef);
  const { environmentId } = props.threadRef;
  const resource = shownPictureResource(attachment);
  const state = useAssetUrlState(environmentId, resource);
  const url = state._tag === "Success" ? state.url : null;
  // Saving, sharing and dragging take the picture as it was sent.
  const isLarge = isLargePicture(attachment);
  const original = useAssetUrlState(isLarge ? environmentId : null, attachmentResource(attachment));
  const originalUrl = !isLarge ? url : original._tag === "Success" ? original.url : null;
  const loader = useAssetImageLoader(environmentId, resource, state);
  const cacheKey = `${props.threadRef.environmentId}:attachment:${attachment.id}`;
  const serverDimensions = state._tag === "Success" ? state.imageDimensions : undefined;
  rememberImageDimensions(cacheKey, serverDimensions);
  const [measured, setMeasured] = useState<{ width: number; height: number } | undefined>();
  const dimensions = serverDimensions ?? measured ?? cachedImageDimensions(cacheKey);
  const fit = props.fitWidth;

  // Older servers send no dimensions; the decoded image gives them.
  useEffect(() => {
    if (fit === undefined || loader === null || dimensions !== undefined) return;
    let live = true;
    loader.loadImage().then(
      (loaded) => {
        const next = { width: loaded.width, height: loaded.height };
        rememberImageDimensions(cacheKey, next);
        if (live) setMeasured(next);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [cacheKey, dimensions, fit, loader]);

  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    if (sent === undefined || loader === null) return;
    let live = true;
    loader.loadImage().then(
      () => {
        if (live) setLoaded(true);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [loader, sent]);
  const drawn = sent !== undefined && !loaded ? sent : loader;

  const layout =
    fit === undefined
      ? { width: props.size?.width, height: props.size?.height ?? COLLAGE_HEIGHT }
      : dimensions === undefined
        ? { width: Math.min(fit, 480), height: Math.round(Math.min(fit, 480) / 1.3) }
        : displaySize(fit, dimensions);
  const style = { background: props.background, cornerRadius: props.cornerRadius };
  if (drawn !== null && url === null) {
    return <Image image={drawn} resizeMode="cover" layout={layout} style={style} />;
  }
  if (url === null || drawn === null) {
    return (
      <View layout={{ ...layout, alignItems: "center", justifyContent: "center" }} style={style}>
        {state._tag === "Failure" ? null : <ActivityIndicator />}
      </View>
    );
  }
  return (
    <MediaMenu url={originalUrl} media={{ name: attachment.name, mimeType: attachment.mimeType }}>
      <Pressable onPress={() => open(attachment, props.gallery, views)}>
        <Image
          ref={(view: NativeView | null) => {
            if (view === null) return;
            views.set(attachment.id, view);
            return () => {
              if (views.get(attachment.id) === view) views.delete(attachment.id);
            };
          }}
          image={drawn}
          resizeMode="cover"
          layout={{ ...layout, overflow: "hidden" }}
          style={style}
        />
      </Pressable>
    </MediaMenu>
  );
}

/** A video attached to a message, playing in place. */
function AttachmentVideo(props: {
  readonly environmentId: EnvironmentId;
  readonly attachment: ChatAttachment;
  readonly width: number;
  readonly cornerRadius?: number | undefined;
  /** The message's only media, which takes the video's own shape. */
  readonly lone?: boolean;
}) {
  const { attachment, environmentId } = props;
  const state = useAssetUrlState(environmentId, attachmentResource(attachment));
  return (
    <View layout={{ width: props.width, maxWidth: "100%" }}>
      <InlineVideo
        identity={`${environmentId}:${attachment.id}`}
        url={state._tag === "Success" ? state.url : null}
        unavailable={state._tag === "Failure" ? {} : undefined}
        media={{ name: attachment.name, mimeType: attachment.mimeType }}
        hidesMore
        cornerRadius={props.cornerRadius}
        loneMaxWidth={props.lone ? props.width : undefined}
      />
    </View>
  );
}

/** A border drawn over media, so the picture's own edge never shows past the rounded corner. */
function MediaBorder(props: { readonly radius: number }) {
  const theme = useTheme();
  return (
    <View
      isUserInteractionEnabled={false}
      layout={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, borderWidth: 1 }}
      style={{ borderColor: theme.border, cornerRadius: props.radius }}
    />
  );
}

type SentMedia =
  | { readonly key: string; readonly image: boolean; readonly local: DraftAttachment }
  | { readonly key: string; readonly image: boolean; readonly remote: ChatAttachment };

/** One picture or video above a sent message; `height` makes it a cell of the collage. */
function SentMediaItem(props: {
  readonly threadRef: ScopedThreadRef;
  readonly messageId: string;
  readonly item: SentMedia;
  readonly index: number;
  readonly pending: ReadonlyArray<DraftAttachment>;
  readonly gallery: ReadonlyArray<ChatAttachment>;
  readonly views: ThumbnailViews;
  readonly maxWidth: number;
  readonly lone: boolean;
  readonly height?: number;
}) {
  const theme = useTheme();
  const { height, index, item, maxWidth, messageId, threadRef } = props;
  const background = colorWithAlpha(theme.userBubbleForeground, 0x26 / 255);
  if ("local" in item) {
    return (
      <PendingMedia
        messageId={messageId}
        index={index}
        attachment={item.local}
        all={props.pending}
        background={background}
        maxWidth={maxWidth}
        {...(height === undefined ? {} : { height })}
      />
    );
  }
  if (!item.image) {
    return (
      <AttachmentVideo
        environmentId={threadRef.environmentId}
        attachment={item.remote}
        width={Math.min(MEDIA_WIDTH, maxWidth)}
        cornerRadius={MEDIA_RADIUS}
        lone={props.lone}
      />
    );
  }
  return (
    <AttachmentImage
      threadRef={threadRef}
      attachment={item.remote}
      gallery={props.gallery}
      views={props.views}
      {...(height === undefined ? { fitWidth: maxWidth } : { size: { width: undefined, height } })}
      cornerRadius={height === undefined ? MEDIA_RADIUS : 0}
      background={background}
      sent={sentImageLoader(messageId, index)}
    />
  );
}

/**
 * apps/mobile's UserMessageMedia: a sent message's images and videos above its bubble. Two or more
 * images share one collage; otherwise each stands alone, an image at its own shape. `pending` are
 * files of this phone that the message is still being sent with.
 */
export function UserMessageMedia(props: {
  readonly threadRef: ScopedThreadRef;
  readonly messageId: string;
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly pending?: ReadonlyArray<DraftAttachment>;
  readonly maxWidth: number;
}) {
  const theme = useTheme();
  const views = useState<ThumbnailViews>(() => new Map())[0];
  const { attachments, maxWidth, messageId, pending = NO_PENDING, threadRef } = props;
  const media: ReadonlyArray<SentMedia> = [
    ...pending
      .filter(isPendingMedia)
      .map((local) => ({ key: local.id, image: local.kind !== "video", local })),
    ...attachments.map((remote) => ({ key: remote.id, image: isImageAttachment(remote), remote })),
  ];
  const count = media.length;
  const shared = {
    threadRef,
    messageId,
    pending,
    gallery: attachments.filter(isImageAttachment),
    views,
    maxWidth,
    lone: count === 1,
  };

  if (count > 1 && media.every((item) => item.image)) {
    const half = (COLLAGE_HEIGHT - HAIRLINE) / 2;
    const rows: SentMedia[][] = [];
    for (let index = 0; index < count; index += 2) rows.push(media.slice(index, index + 2));
    return (
      <View
        layout={{ width: Math.min(MEDIA_WIDTH, maxWidth), overflow: "hidden", gap: HAIRLINE }}
        style={{ background: theme.border, cornerRadius: MEDIA_RADIUS }}
      >
        {count === 3 ? (
          <View layout={{ flexDirection: "row", gap: HAIRLINE }}>
            <View layout={{ flex: 3, minWidth: 0 }}>
              <SentMediaItem {...shared} item={media[0]!} index={0} height={COLLAGE_HEIGHT} />
            </View>
            <View layout={{ flex: 2, minWidth: 0, gap: HAIRLINE }}>
              <SentMediaItem {...shared} item={media[1]!} index={1} height={half} />
              <SentMediaItem {...shared} item={media[2]!} index={2} height={half} />
            </View>
          </View>
        ) : (
          rows.map((row, rowIndex) => (
            <View key={row[0]!.key} layout={{ flexDirection: "row", gap: HAIRLINE }}>
              {row.map((item, column) => (
                // A cell grows only along a row; in an auto-height column `flex: 1` would collapse it.
                <View key={item.key} layout={{ flex: 1, minWidth: 0 }}>
                  <SentMediaItem
                    {...shared}
                    item={item}
                    index={rowIndex * 2 + column}
                    height={count === 2 ? COLLAGE_HEIGHT : COLLAGE_HEIGHT / 2}
                  />
                </View>
              ))}
            </View>
          ))
        )}
        <MediaBorder radius={MEDIA_RADIUS} />
      </View>
    );
  }

  return (
    <View layout={{ alignItems: "flex-end", gap: 8 }}>
      {media.map((item, index) =>
        item.image || "local" in item ? (
          <View
            key={item.key}
            layout={{ overflow: "hidden" }}
            style={{ cornerRadius: MEDIA_RADIUS }}
          >
            <SentMediaItem {...shared} item={item} index={index} />
            <MediaBorder radius={MEDIA_RADIUS} />
          </View>
        ) : (
          // The player rounds its own frame.
          <SentMediaItem key={item.key} {...shared} item={item} index={index} />
        ),
      )}
    </View>
  );
}

/**
 * apps/mobile's MessageAttachmentFile: a card with the file's icon, name, type and size that opens
 * its viewer; audio and video play in the message instead. `download` adds the share button apps/mobile gives a message of only files.
 */
export function AttachmentFileCard(props: {
  readonly threadRef: ScopedThreadRef;
  readonly attachment: ChatAttachment;
  readonly maxWidth: number;
  readonly download?: boolean;
  /** Not uploaded yet, so there is nothing to open. */
  readonly pending?: boolean;
}) {
  const theme = useTheme();
  const m = useMessages();
  const locale = useFormattingLocale();
  const { attachment } = props;
  const open = useOpenAttachment(props.threadRef);
  const url = useAssetUrlState(
    props.download && !props.pending ? props.threadRef.environmentId : null,
    attachmentResource(attachment),
  );
  const [sharing, setSharing] = useState(false);
  if (isVideoAttachment(attachment)) {
    return (
      <View layout={FILE_MARGIN}>
        <AttachmentVideo
          environmentId={props.threadRef.environmentId}
          attachment={attachment}
          width={INLINE_VIDEO_WIDTH}
        />
      </View>
    );
  }
  const voiceDuration = voiceMessageDuration(attachment);
  if (voiceDuration !== null || filePreviewKind(attachment) === "audio") {
    return (
      <MessageAudio
        key={attachment.id}
        environmentId={props.threadRef.environmentId}
        source={{ resource: attachmentResource(attachment), srcFragment: "" }}
        name={attachment.name}
        sizeBytes={attachment.sizeBytes}
        voiceDuration={voiceDuration}
        onOpen={() => open(attachment)}
      />
    );
  }
  const extension = attachment.name.match(/\.([a-z0-9]{1,8})$/i)?.[1]?.toUpperCase();
  const typeLabel = extension ?? m(msg({ context: "generic file type label" })`File`);
  const detail =
    attachment.sizeBytes > 0
      ? `${typeLabel} · ${formatAttachmentSize(attachment.sizeBytes, m, locale)}`
      : typeLabel;
  const share = () => {
    if (url._tag !== "Success" || sharing) return;
    setSharing(true);
    void shareMediaUrl(
      url.url,
      { name: attachment.name, mimeType: attachment.mimeType },
      m,
    ).finally(() => setSharing(false));
  };
  return (
    <View
      layout={{
        ...FILE_MARGIN,
        width: Math.min(FILE_CARD_WIDTH, props.maxWidth),
        flexDirection: "row",
        alignItems: "center",
        overflow: "hidden",
        borderWidth: 1,
      }}
      style={{ background: theme.card, borderColor: theme.border, cornerRadius: 12 }}
    >
      <Pressable
        onPress={() => {
          if (!props.pending) open(attachment);
        }}
        accessibilityTitle={m(msg`Open ${{ name: attachment.name }}`)}
        layout={{
          flex: 1,
          minWidth: 0,
          flexDirection: "row",
          alignItems: "center",
          gap: 12,
          padding: 12,
        }}
      >
        <View
          layout={{ width: 40, height: 48, alignItems: "center", justifyContent: "center" }}
          style={{ background: theme.subtle, cornerRadius: 8 }}
        >
          <Icon name={fileIconName(attachment.name)} size={26} color={theme.secondary} />
        </View>
        <View layout={{ flex: 1, minWidth: 0, gap: 4 }}>
          <Text fontSize={14} fontWeight="medium" color={theme.foreground} numberOfLines={2}>
            {attachment.name}
          </Text>
          <Text fontSize={12} color={theme.muted} numberOfLines={1} iosRenderer="label">
            {detail}
          </Text>
        </View>
        <Icon name="chevron.right" size={12} color={theme.muted} />
      </Pressable>
      {props.download && !props.pending ? (
        <Pressable
          onPress={share}
          accessibilityTitle={m(msg`Download ${{ name: attachment.name }}`)}
          layout={{
            width: 44,
            minHeight: 44,
            marginRight: 4,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          {sharing ? (
            <ActivityIndicator />
          ) : (
            <Icon
              name="arrow.down"
              size={16}
              color={url._tag === "Success" ? theme.muted : theme.tertiary}
            />
          )}
        </Pressable>
      ) : null}
    </View>
  );
}

/** apps/mobile's MessageAttachmentList: what an answer came with, below its text. */
export function AssistantAttachments(props: {
  readonly threadRef: ScopedThreadRef;
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly maxWidth: number;
}) {
  const theme = useTheme();
  const views = useState<ThumbnailViews>(() => new Map())[0];
  const { attachments, maxWidth, threadRef } = props;
  return (
    <View>
      {attachments.map((attachment) =>
        isImageAttachment(attachment) ? (
          <View key={attachment.id} layout={{ marginTop: 6 }}>
            <AttachmentImage
              threadRef={threadRef}
              attachment={attachment}
              gallery={attachments}
              views={views}
              size={{ width: maxWidth, height: Math.round(maxWidth / 1.3) }}
              cornerRadius={18}
              background={theme.subtleStrong}
            />
          </View>
        ) : (
          <AttachmentFileCard
            key={attachment.id}
            threadRef={threadRef}
            attachment={attachment}
            maxWidth={maxWidth}
          />
        ),
      )}
    </View>
  );
}
