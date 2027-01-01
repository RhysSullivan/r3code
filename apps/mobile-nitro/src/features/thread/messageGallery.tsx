import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import { createContext, type ReactNode, use, useCallback, useLayoutEffect, useRef } from "react";

import { attachmentImageItem, galleryAttachments, isRasterImage } from "../files/openAttachment.ts";
import {
  buildMessageImageGallery,
  type MessageImageContext,
  type MessageImageGallery,
  messageTextImages,
} from "./messageImageSource.ts";

interface MessageContents {
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly text: string;
  readonly context: MessageImageContext;
}

const MessageContentsContext = createContext<{ current: MessageContents } | null>(null);

/**
 * Lets every picture of a message open one gallery, as apps/mobile's MessageImageGalleryScope does:
 * its attachments, then the pictures its text names. The gallery is put together only once one is
 * tapped, so a reply that is being written costs nothing here.
 */
export function MessageGalleryScope(props: {
  readonly contents: MessageContents;
  readonly children: ReactNode;
}) {
  const { contents } = props;
  const held = useRef(contents);
  useLayoutEffect(() => {
    held.current = contents;
  }, [contents]);
  return <MessageContentsContext value={held}>{props.children}</MessageContentsContext>;
}

/** Reads the message's gallery when a picture is tapped; without a scope it is the text's own. */
export function useMessageTextGallery(
  text: string,
  context: MessageImageContext,
): () => MessageImageGallery {
  const held = use(MessageContentsContext);
  return useCallback(() => {
    const attached = held === null ? [] : galleryAttachments(held.current.attachments);
    return buildMessageImageGallery(
      messageTextImages(held === null ? text : held.current.text),
      context,
      attached.map(attachmentImageItem),
    );
  }, [context, held, text]);
}

/** The same gallery for an attached picture: all attachments, and what follows them in the text. */
export function useMessageAttachmentGallery() {
  const held = use(MessageContentsContext);
  return (attachment: ChatAttachment) => {
    if (held === null || !isRasterImage(attachment)) return null;
    const { attachments, text, context } = held.current;
    return {
      attachments,
      following: buildMessageImageGallery(messageTextImages(text), context).items,
    };
  };
}
