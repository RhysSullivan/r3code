import type { AssetResource } from "@t3tools/contracts/assets";
import {
  type ChatAttachment,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
} from "@t3tools/contracts/chatAttachment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { imageMimeType } from "@t3tools/shared/image";
import type { StackNavigationProp } from "nitro-ui-navigation";
import type { View } from "nitro-ui-renderer/hybrids";

import type { DetailRoutes } from "../../routes.ts";
import type { ImageGalleryItem } from "./FilePreviews.tsx";
import { openImagePreview } from "./openImagePreview.ts";

export function isRasterImage(attachment: ChatAttachment): boolean {
  return (
    (attachment.type === "image" ||
      attachment.mimeType.startsWith("image/") ||
      imageMimeType(attachment) !== null) &&
    attachment.mimeType !== "image/svg+xml" &&
    !/\.svg$/i.test(attachment.name)
  );
}

export function attachmentResource({
  id,
  name,
  mimeType,
}: Pick<ChatAttachment, "id" | "name" | "mimeType">) {
  return {
    _tag: "attachment",
    attachmentId: id,
    fileName: name,
    mimeType,
    disposition: "inline",
  } as const;
}

/** Over the image limit: it went as a file, and the server has a smaller copy of it for the chat. */
export function isLargePicture({ sizeBytes }: Pick<ChatAttachment, "sizeBytes">) {
  return sizeBytes > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES;
}

/** A picture as it is drawn in place. Zooming, saving and sharing take the original. */
export function shownPictureResource(
  attachment: Pick<ChatAttachment, "id" | "name" | "mimeType" | "sizeBytes">,
): AssetResource {
  const original = attachmentResource(attachment);
  return isLargePicture(attachment) ? { ...original, scaled: true } : original;
}

export function attachmentImageItem(attachment: ChatAttachment): ImageGalleryItem {
  return {
    title: attachment.name,
    resource: attachmentResource(attachment),
    // The smaller copy of a moving picture is only its first frame.
    ...(isLargePicture(attachment) && !/gif|webp/.test(imageMimeType(attachment) ?? "")
      ? { smallerCopy: shownPictureResource(attachment) }
      : {}),
  };
}

/** The attachments a gallery has pages for, in their order. */
export function galleryAttachments(
  attachments: ReadonlyArray<ChatAttachment>,
): ReadonlyArray<ChatAttachment> {
  return attachments.filter(isRasterImage);
}

/**
 * Opens a message attachment like apps/mobile: images open in the full-screen gallery (swiping
 * across all sibling images when `gallery` is given, growing out of `thumbnail`'s view), other
 * files in their rich viewer. `following` are the pictures in the message's text, after them.
 */
export function openAttachment(
  navigation: StackNavigationProp<DetailRoutes>,
  threadRef: ScopedThreadRef,
  attachment: ChatAttachment,
  gallery?: ReadonlyArray<ChatAttachment>,
  thumbnail?: (attachment: ChatAttachment) => View | undefined,
  following: ReadonlyArray<ImageGalleryItem> = [],
): void {
  if (!isRasterImage(attachment)) {
    navigation.push("ThreadAttachment", {
      ...threadRef,
      attachment: {
        id: attachment.id,
        name: attachment.name,
        mimeType: attachment.mimeType,
        sizeBytes: attachment.sizeBytes,
      },
    });
    return;
  }
  const siblings = galleryAttachments(gallery ?? [attachment]);
  const pages = siblings.some((item) => item.id === attachment.id) ? siblings : [attachment];
  const items = [...pages.map(attachmentImageItem), ...following];
  openImagePreview(
    navigation,
    {
      environmentId: threadRef.environmentId,
      title: attachment.name,
      items,
      initialIndex: Math.max(
        0,
        pages.findIndex((item) => item.id === attachment.id),
      ),
    },
    pages.map((item) => thumbnail?.(item)),
  );
}
