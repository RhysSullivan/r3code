import { videoMimeType } from "@t3tools/shared/video";
import { imageMimeType } from "@t3tools/shared/image";
import { useEffect } from "react";
import { Image, View } from "nitro-ui-renderer";
import type { ImageLoader } from "nitro-ui-renderer/hybrids";

import { type DraftAttachment, previewDraftAttachments } from "../../state/composerAttachments.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { isLargePicture } from "../files/openAttachment.ts";
import { localImageLoader } from "./AttachmentStrip.tsx";
import { displaySize } from "./ViewedImages.tsx";

const VIDEO_WIDTH = 320;

export function isPendingMedia(attachment: DraftAttachment): boolean {
  return imageMimeType(attachment) !== null || videoMimeType(attachment) !== null;
}

// The picture a message was sent with stays until the uploaded one is loaded. The server gives
// the attachment another id, so its place in the message is what they share.
const sentImages = new Map<string, ImageLoader>();
const sentImageKey = (messageId: string, index: number) => `${messageId}:${index}`;

export function sentImageLoader(messageId: string, index: number): ImageLoader | undefined {
  return sentImages.get(sentImageKey(messageId, index));
}

/** A picture or video of a message that is still on its way, from the file on this phone. */
export function PendingMedia(props: {
  readonly messageId: string;
  /** Its place among the message's pictures and videos. */
  readonly index: number;
  readonly attachment: DraftAttachment;
  /** The whole message's files, which the viewer pages through. */
  readonly all: ReadonlyArray<DraftAttachment>;
  readonly background: string;
  readonly maxWidth: number;
  /** A collage cell's height; without it the picture keeps its own shape. */
  readonly height?: number;
}) {
  const theme = useTheme();
  const { attachment, index, messageId } = props;
  const video = attachment.kind === "video";
  // The original for a picture, as large as it is drawn. A video has only its first frame, and a
  // picture over the image limit would fill the memory, so its preview stands in for it.
  const path =
    video || isLargePicture(attachment)
      ? attachment.thumbnailPath
      : attachment.path || attachment.thumbnailPath;
  const loader = path === "" ? null : localImageLoader(path);
  useEffect(() => {
    if (loader === null || video) return;
    if (sentImages.size >= 50) sentImages.delete(sentImages.keys().next().value!);
    sentImages.set(sentImageKey(messageId, index), loader);
  }, [index, loader, messageId, video]);
  const known = attachment.width > 0 && attachment.height > 0 ? attachment : undefined;
  const size =
    props.height !== undefined
      ? { width: undefined, height: props.height }
      : displaySize(video ? Math.min(VIDEO_WIDTH, props.maxWidth) : props.maxWidth, known);
  const style = { background: video ? "#000000" : props.background };
  return (
    <Pressable onPress={() => void previewDraftAttachments(props.all, attachment.id)}>
      {loader === null ? (
        <View layout={{ ...size, alignItems: "center", justifyContent: "center" }} style={style}>
          <Icon name={video ? "video" : "photo"} size={22} color={theme.secondary} />
        </View>
      ) : (
        <Image
          image={loader}
          resizeMode={video ? "contain" : "cover"}
          layout={{ ...size, overflow: "hidden" }}
          style={style}
        />
      )}
      {video ? (
        <View
          isUserInteractionEnabled={false}
          layout={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <View
            layout={{ width: 48, height: 48, alignItems: "center", justifyContent: "center" }}
            style={{ background: "rgba(0, 0, 0, 0.6)", cornerRadius: 24 }}
          >
            <Icon name="play" size={28} color="#ffffff" />
          </View>
        </View>
      ) : null}
    </Pressable>
  );
}
