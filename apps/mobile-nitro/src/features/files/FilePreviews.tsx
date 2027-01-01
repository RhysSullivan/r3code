import type { VideoPlayerView as NativeVideoPlayerView } from "app-t3uikit";
import { downloadFileName } from "@t3tools/client-runtime/media-actions";
import type { AssetResource } from "@t3tools/contracts/assets";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { imageMimeType } from "@t3tools/shared/image";
import { videoMimeType } from "@t3tools/shared/video";
import { msg } from "gt-i18n";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { Platform } from "nitro-ui-core";
import { useRoute } from "nitro-ui-navigation";
import { View } from "nitro-ui-renderer";

import { type MessageResolver, useMessages } from "../../i18n/messages.ts";
import { platformFetch } from "../../platform/globals.ts";
import {
  notifyClipboardWriteStart,
  openUrl,
  randomUUID,
  subscribeClipboardWriteStart,
  t3Platform,
} from "../../platform/native.ts";
import type { DetailRoutes } from "../../routes.ts";
import { useAssetUrl } from "../../state/assets.ts";
import { Button } from "../../ui/Button.tsx";
import { ContextMenu } from "../../ui/ContextMenu.tsx";
import { ImageGalleryView } from "../../ui/ImageGalleryView.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { useBottomInset } from "../../ui/bottomInsets.ts";
import { useSafeArea } from "../../ui/safeArea.ts";
import { useMediaDragRef } from "../../ui/mediaDrag.ts";
import { useTheme } from "../../ui/theme.ts";
import {
  alert,
  confirmAlert,
  impactHaptic,
  mediaLibraryKind,
  previewCacheFile,
  saveToMediaLibrary,
  shareFile,
  shareUrl,
  showToast,
} from "../../ui/uikit.ts";
import { ListMessage } from "../forge/ForgeUI.tsx";
import { discardDownload, downloadsToFile, downloadToFile } from "./fileDownloads.ts";

export type ImageGalleryItem = {
  readonly title: string;
} & (
  | { readonly url: string }
  | { readonly resource: AssetResource; readonly smallerCopy?: AssetResource }
);

/** A pinch-to-zoom image fitted to the screen below the navigation bar. */
export function FittedImage(props: { readonly url: string | null }) {
  const insets = useSafeArea("left", "right", "top");
  const bottomInset = useBottomInset();
  return (
    <View
      layout={{
        flex: 1,
        paddingTop: insets.top + 8,
        paddingBottom: bottomInset + 8,
        paddingLeft: insets.left,
        paddingRight: insets.right,
      }}
    >
      {props.url === null ? null : <ImageGalleryView urls={[props.url]} layout={{ flex: 1 }} />}
    </View>
  );
}

/** A file this app cannot draw: it opens in Safari or the share sheet from its signed URL. */
export function ExternalFilePreview(props: {
  readonly url: string | null;
  readonly icon: string;
  readonly title: string;
  readonly detail: string;
  /** The file's own name, to share it under. */
  readonly name: string;
  /** Replaces Open in Safari with the caller's own way to open the file. */
  readonly onOpen?: () => void;
}) {
  const { url, onOpen } = props;
  const m = useMessages();
  const insets = useSafeArea("left", "right");
  return (
    <View
      layout={{
        flex: 1,
        justifyContent: "center",
        gap: 16,
        alignItems: "center",
        paddingLeft: insets.left,
        paddingRight: insets.right,
      }}
    >
      <ListMessage icon={props.icon} title={props.title} detail={props.detail} />
      {url === null ? null : (
        <View layout={{ flexDirection: "row", gap: 12 }}>
          {onOpen ? (
            <Button
              label={m(msg({ context: "verb, opens a file" })`Open`)}
              icon="doc"
              tone="primary"
              onPress={onOpen}
            />
          ) : (
            <Button
              label={
                Platform.OS === "android" ? m(msg("Open in Browser")) : m(msg("Open in Safari"))
              }
              icon="safari"
              tone="primary"
              onPress={() => openUrl(url)}
            />
          )}
          <Button
            label={m(msg("Share"))}
            icon="square.and.arrow.up"
            onPress={() => void shareMediaUrl(url, { name: props.name }, m)}
          />
        </View>
      )}
    </View>
  );
}

/** What a card suggests for a file this app cannot draw. Android has no Safari. */
export function openElsewhereHint(resolve: MessageResolver): string {
  return Platform.OS === "android"
    ? resolve(msg("Open it in your browser or share it to another app."))
    : resolve(msg("Open it in Safari or share it to another app."));
}

const SYSTEM_VIEWER_MAX_BYTES = 50 * 1024 * 1024;

/** Android's way for {@linkcode SystemFilePreview}: through memory, so only up to a limit. */
async function fetchToCache(
  url: string,
  name: string,
  signal: AbortSignal,
  m: MessageResolver,
): Promise<string> {
  const response = await platformFetch(url, { signal });
  if (!response.ok)
    throw new Error(m(msg("The file could not be loaded. Reconnect and try again.")));
  const bytes = await readBoundedResponseBytes(response, SYSTEM_VIEWER_MAX_BYTES, () => {});
  if (bytes === null) throw new Error(m(msg("This file is too large to preview.")));
  const path = `attachment-previews/${randomUUID()}/${downloadFileName(name)}`;
  await t3Platform().writeCacheFileBytes(path, bytes.buffer);
  return path;
}

/**
 * apps/mobile's native document viewer: a file this app cannot draw is downloaded and handed to
 * Quick Look or another app. The native call reports no dismissal, so the screen stays behind it.
 */
export function SystemFilePreview(props: { readonly url: string | null; readonly name: string }) {
  const { url, name } = props;
  const m = useMessages();
  const [state, setState] = useState<"opening" | "opened" | { readonly error: string | null }>(
    "opening",
  );
  const opening = state === "opening";
  // Open pressed again: the first download stays cached until this screen unmounts.
  const cached = useRef<{ readonly path: string; readonly name: string } | null>(null);
  useEffect(() => {
    if (!opening || url === null) return;
    const controller = new AbortController();
    const { signal } = controller;
    void (async () => {
      try {
        let file = cached.current?.name === name ? cached.current : null;
        // Its size is 0 once the system has evicted it.
        if (file !== null) {
          const size = await t3Platform()
            .cacheFilesSize(file.path.slice(0, file.path.lastIndexOf("/")))
            .catch(() => 0);
          if (size === 0) file = null;
        }
        if (file === null && !signal.aborted) {
          const path = downloadsToFile(url)
            ? (await downloadToFile(url, { name }, signal)).path
            : await fetchToCache(url, name, signal, m);
          if (signal.aborted) {
            discardDownload({ path });
            return;
          }
          if (cached.current !== null) discardDownload(cached.current);
          file = cached.current = { path, name };
        }
        if (file === null || signal.aborted) return;
        previewCacheFile(file.path, name);
        setState("opened");
      } catch (error: unknown) {
        if (signal.aborted) return;
        setState({ error: error instanceof Error ? error.message : null });
      }
    })();
    return () => controller.abort();
  }, [opening, url, name, m]);
  useEffect(
    () => () => {
      if (cached.current !== null) discardDownload(cached.current);
    },
    [],
  );
  if (opening) return <ListMessage icon="ellipsis" title={m(msg("Opening in file viewer..."))} />;
  if (state !== "opened") {
    return (
      <ExternalFilePreview
        url={url}
        name={name}
        icon="exclamationmark.triangle"
        title={m(msg("Could not open document"))}
        detail={
          state.error ??
          m(
            msg(
              "No app on this device can show this format. Save or share it to open it elsewhere.",
            ),
          )
        }
      />
    );
  }
  return (
    <ExternalFilePreview
      url={url}
      name={name}
      icon="doc"
      title={name}
      detail={m(msg("This file opens in the file viewer."))}
      onOpen={() => setState("opening")}
    />
  );
}

export interface UrlMediaInfo {
  readonly name: string;
  readonly mimeType?: string | undefined;
}

const SHARE_FILE_MAX_BYTES = 50 * 1024 * 1024;
const SAVED_TOAST_MS = 2_500;
let androidShareSequence = 0;

export function inferMediaMimeType(name: string, url: string, mimeType?: string): string | null {
  const trimmed = mimeType?.trim() ?? "";
  if (/^(image|video)\//i.test(trimmed)) return trimmed;
  const fromName = imageMimeType({ name, mimeType: "" }) ?? videoMimeType({ name, mimeType: "" });
  if (fromName !== null) return fromName;
  try {
    const path = new URL(url).pathname;
    const fromUrl =
      imageMimeType({ name: path, mimeType: "" }) ?? videoMimeType({ name: path, mimeType: "" });
    if (fromUrl !== null) return fromUrl;
  } catch {}
  return trimmed.length > 0 ? trimmed : null;
}

function shareFileNameForPlatform(fileName: string): string {
  if (Platform.OS !== "android") return fileName;
  const dot = fileName.lastIndexOf(".");
  const suffix = `-${Date.now()}-${++androidShareSequence}`;
  return dot > 0
    ? `${fileName.slice(0, dot)}${suffix}${fileName.slice(dot)}`
    : `${fileName}${suffix}`;
}

export async function saveMediaUrlToLibrary(
  url: string,
  media: UrlMediaInfo,
  resolve: MessageResolver,
): Promise<boolean> {
  const mimeType = inferMediaMimeType(media.name, url, media.mimeType);
  const libraryKind = mimeType ? mediaLibraryKind(mimeType) : null;
  if (libraryKind === null || mimeType === null) return false;
  const folder = libraryKind === "video" ? "Movies/T3 Code" : "Pictures/T3 Code";
  const toastMessage = Platform.OS === "android" ? resolve(msg`Saved to ${{ folder }}`) : "";
  try {
    await saveToMediaLibrary(
      url,
      mimeType,
      downloadFileName(media.name, mimeType ?? undefined),
      toastMessage,
    );
    impactHaptic();
    if (Platform.OS === "ios") {
      const dismiss = showToast({
        message: resolve(msg("Saved to Photos")),
        actionTitle: "",
        onAction: () => {},
        onDismiss: () => {},
      });
      setTimeout(dismiss, SAVED_TOAST_MS);
    }
    return true;
  } catch (error: unknown) {
    alert(
      libraryKind === "video"
        ? resolve(msg("Could not save video"))
        : resolve(msg("Could not save image")),
      error instanceof Error ? error.message : resolve(msg("Try again.")),
    );
    return false;
  }
}

/** Android shares a file through memory, so a larger one goes as its link. */
async function shareLinkForLargeFile(
  url: string,
  isVideo: boolean,
  resolve: MessageResolver,
): Promise<void> {
  const confirmed =
    !isVideo ||
    (await confirmAlert({
      title: resolve(msg("Video is too large to share as a file")),
      message: resolve(
        msg(
          "Videos over 50 MB cannot be shared directly. Save it to your device instead, or share a temporary link (recipients must be able to reach this server).",
        ),
      ),
      confirmTitle: resolve(msg("Share link")),
    }));
  if (confirmed) shareUrl(url);
}

async function readBoundedResponseBytes(
  response: Response,
  maxBytes: number,
  abort: () => void,
): Promise<Uint8Array<ArrayBuffer> | null> {
  if (response.body && typeof response.body.getReader === "function") {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let received = 0;
    let finished = false;
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) {
          finished = true;
          break;
        }
        received += value.byteLength;
        if (received > maxBytes) {
          abort();
          return null;
        }
        chunks.push(value);
      }
    } finally {
      if (finished) reader.releaseLock();
      else void reader.cancel().catch(() => {});
    }
    const merged = new Uint8Array(received);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return merged;
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  return bytes.byteLength > maxBytes ? null : bytes;
}

/** The system share sheet for the file itself that `url` serves, whatever its size. */
export async function shareMediaUrl(
  url: string,
  media: UrlMediaInfo | undefined,
  resolve: MessageResolver,
): Promise<void> {
  if (media === undefined) {
    shareUrl(url);
    return;
  }
  const mimeType = inferMediaMimeType(media.name, url, media.mimeType);
  const controller = new AbortController();
  try {
    if (downloadsToFile(url)) {
      const file = await downloadToFile(url, {
        name: media.name,
        mimeType: mimeType ?? undefined,
      });
      shareUrl(file.fileUrl);
      return;
    }
    const fileName = downloadFileName(media.name, mimeType ?? undefined);
    const isVideo = mimeType?.toLowerCase().startsWith("video/") === true;
    const response = await platformFetch(url, { signal: controller.signal });
    if (!response.ok)
      throw new Error(resolve(msg("The file could not be loaded. Reconnect and try again.")));
    const contentLength = Number(response.headers.get("content-length") ?? "0");
    if (Number.isFinite(contentLength) && contentLength > SHARE_FILE_MAX_BYTES) {
      controller.abort();
      void response.body?.cancel?.().catch(() => {});
      await shareLinkForLargeFile(url, isVideo, resolve);
      return;
    }
    const bytes = await readBoundedResponseBytes(response, SHARE_FILE_MAX_BYTES, () =>
      controller.abort(),
    );
    if (bytes === null) {
      await shareLinkForLargeFile(url, isVideo, resolve);
      return;
    }
    const shared = await shareFile(bytes, shareFileNameForPlatform(fileName));
    // On iOS `false` also means the user dismissed the share sheet; on Android it only reports failure.
    if (!shared && Platform.OS === "android") {
      throw new Error(resolve(msg("Try again.")));
    }
  } catch (error: unknown) {
    alert(
      resolve(msg("Could not share file")),
      error instanceof Error ? error.message : resolve(msg("Try again.")),
    );
  }
}

async function copyVideoFrame(player: NativeVideoPlayerView, resolve: MessageResolver) {
  notifyClipboardWriteStart();
  let superseded = false;
  const unsubscribe = subscribeClipboardWriteStart(() => {
    superseded = true;
    unsubscribe();
    player.cancelVideoFrameCopy();
  });
  try {
    await player.copyVideoFrame();
    if (!superseded) impactHaptic();
  } catch {
    if (!superseded) alert(resolve(msg("Could not copy video frame")), resolve(msg("Try again.")));
  } finally {
    unsubscribe();
  }
}

/** The menu items for a file's signed URL, like apps/mobile's media actions. */
export function urlMenuItems(
  url: string | null,
  resolve: MessageResolver,
  media?: UrlMediaInfo,
  player?: NativeVideoPlayerView | null,
) {
  if (url === null) return [];
  const mimeType = media ? inferMediaMimeType(media.name, url, media.mimeType) : null;
  const libraryKind = mimeType ? mediaLibraryKind(mimeType) : null;
  const saveItem =
    libraryKind !== null && mimeType !== null && media !== undefined
      ? [
          {
            id: "save-to-library",
            title:
              libraryKind === "video" ? resolve(msg("Save video")) : resolve(msg("Save image")),
            icon: "tray.and.arrow.down",
            onPress: () => {
              void saveMediaUrlToLibrary(url, media, resolve);
            },
          },
        ]
      : [];
  return [
    ...(player
      ? [
          {
            id: "copy-video-frame",
            title: resolve(msg("Copy video frame")),
            icon: "doc.on.doc",
            onPress: () => {
              void copyVideoFrame(player, resolve);
            },
          },
        ]
      : []),
    ...saveItem,
    {
      id: "share",
      title:
        libraryKind !== null
          ? resolve(msg({ context: "verb, opens the system share sheet" })`Share`)
          : resolve(msg("Save or share")),
      icon: "square.and.arrow.up",
      onPress: () => void shareMediaUrl(url, media, resolve),
    },
    {
      id: "open",
      title:
        Platform.OS === "android"
          ? resolve(msg("Open in Browser"))
          : resolve(msg("Open in Safari")),
      icon: "safari",
      onPress: () => openUrl(url),
    },
  ];
}

/**
 * Full-screen pinch-to-zoom image viewer and multi-image swipe gallery, matching RN's FilePreviewGallery.
 */
export function ImagePreviewScreen() {
  const params = useRoute().params as DetailRoutes["ImagePreview"];
  if ("items" in params) {
    if (params.items.length === 0) {
      return <ImagePreview title={params.title} url={null} />;
    }
    return (
      <GalleryPreview
        environmentId={params.environmentId}
        items={params.items}
        initialIndex={params.initialIndex ?? 0}
      />
    );
  }
  return "url" in params ? (
    <ImagePreview title={params.title} url={params.url} />
  ) : (
    <AssetImagePreview {...params} />
  );
}

function AssetImagePreview(props: {
  readonly environmentId: EnvironmentId;
  readonly title: string;
  readonly resource: AssetResource;
}) {
  return (
    <ImagePreview title={props.title} url={useAssetUrl(props.environmentId, props.resource)} />
  );
}

function inferredImageMimeType(title: string, url: string | null): string {
  return (
    imageMimeType({ name: title, mimeType: "" }) ??
    (url
      ? (imageMimeType({ name: url.split("?", 1)[0] ?? "", mimeType: "" }) ?? "image/png")
      : "image/png")
  );
}

/** Long press offers `urlMenuItems` for media in a feed, which shows no buttons of its own. */
export function MediaMenu(props: {
  /** Null while it is minted: then there is nothing to save, share or drag. */
  readonly url: string | null;
  readonly media: UrlMediaInfo;
  readonly children: ReactNode;
  readonly player?: NativeVideoPlayerView | null;
  readonly fill?: boolean;
}) {
  const m = useMessages();
  const actions = () => urlMenuItems(props.url, m, props.media, props.player);
  const dragRef = useMediaDragRef({
    source: props.url,
    name: props.media.name,
    mimeType: inferMediaMimeType(props.media.name, props.url ?? "", props.media.mimeType),
  });
  return (
    <ContextMenu
      viewRef={dragRef}
      layout={props.fill ? { flex: 1 } : undefined}
      items={() =>
        actions().map((action) => ({
          id: action.id,
          title: action.title,
          systemImage: action.icon,
        }))
      }
      onSelect={(id) =>
        actions()
          .find((action) => action.id === id)
          ?.onPress()
      }
    >
      {props.children}
    </ContextMenu>
  );
}

function ImagePreview(params: { readonly title: string; readonly url: string | null }) {
  const theme = useTheme();
  const m = useMessages();
  const { url } = params;
  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      <NavigationBar
        title={{ text: params.title }}
        menu={{
          title: m(msg("Image")),
          items: urlMenuItems(url, m, {
            name: params.title,
            mimeType: inferredImageMimeType(params.title, url),
          }),
        }}
      />
      <FittedImage url={url} />
    </View>
  );
}

function ResolvedGalleryItemUrl(props: {
  readonly environmentId: EnvironmentId;
  readonly index: number;
  readonly resource: AssetResource;
  readonly onResolved: (index: number, url: string | null) => void;
}) {
  const signed = useAssetUrl(props.environmentId, props.resource);
  const { index, onResolved } = props;
  useEffect(() => {
    onResolved(index, signed);
  }, [index, onResolved, signed]);
  return null;
}

function GalleryPreview(props: {
  readonly environmentId: EnvironmentId;
  readonly items: ReadonlyArray<ImageGalleryItem>;
  readonly initialIndex: number;
}) {
  const theme = useTheme();
  const m = useMessages();
  const insets = useSafeArea("left", "right", "top");
  const bottomInset = useBottomInset();
  const clampedInitial = Math.max(0, Math.min(props.items.length - 1, props.initialIndex));
  const [page, setPage] = useState(clampedInitial);
  const [resolvedUrls, setResolvedUrls] = useState<Array<string | null>>(() =>
    props.items.map((item) => ("url" in item ? item.url : null)),
  );
  const handleResolved = useCallback((index: number, url: string | null) => {
    setResolvedUrls((prev) => {
      if (prev[index] === url) return prev;
      const next = [...prev];
      next[index] = url;
      return next;
    });
  }, []);

  const currentItem = props.items[page] ?? props.items[0];
  const currentUrl = resolvedUrls[page] ?? null;
  const subtitle = props.items.length > 1 ? `${page + 1} / ${props.items.length}` : undefined;

  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      {props.items.map((item, index) =>
        "resource" in item ? (
          <ResolvedGalleryItemUrl
            key={`${item.title}:${JSON.stringify(item.resource)}`}
            environmentId={props.environmentId}
            index={index}
            resource={item.resource}
            onResolved={handleResolved}
          />
        ) : null,
      )}
      <NavigationBar
        title={{
          text: currentItem?.title ?? m(msg("Image")),
          ...(subtitle === undefined ? {} : { subtitle }),
        }}
        menu={{
          title: m(msg("Image")),
          items: urlMenuItems(
            currentUrl,
            m,
            currentItem
              ? {
                  name: currentItem.title,
                  mimeType: inferredImageMimeType(currentItem.title, currentUrl),
                }
              : undefined,
          ),
        }}
      />
      <View
        layout={{
          flex: 1,
          paddingTop: insets.top + 8,
          paddingBottom: bottomInset + 8,
          paddingLeft: insets.left,
          paddingRight: insets.right,
        }}
      >
        <ImageGalleryView
          urls={resolvedUrls.map((url) => url ?? "")}
          initialIndex={clampedInitial}
          onPageChange={setPage}
          layout={{ flex: 1 }}
        />
      </View>
    </View>
  );
}
