import type { ActivityItem } from "@t3tools/client-runtime/activity";
import { resolveMediaSource } from "@t3tools/client-runtime/media-source";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useEffect, useState } from "react";
import { Image, View } from "nitro-ui-renderer";
import { ImageLoader } from "nitro-ui-renderer/hybrids";

import { useAssetUrlState } from "../../state/assets.ts";
import { Icon } from "../../ui/Icon.tsx";
import { downloadImage, iconImageLoaderFor } from "../../ui/RemoteImage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { rem } from "../../ui/typography.ts";
import { rasterizeSvg, videoPoster } from "../../ui/uikit.ts";

const SIZE = rem(3);
/** The frame at 3x. */
const PIXEL_SIZE = 144;
const MAX_LOADERS = 100;
const FRAME_LAYOUT = {
  width: SIZE,
  height: SIZE,
  flexShrink: 0,
  alignItems: "center",
  justifyContent: "center",
  overflow: "hidden",
  borderWidth: 1,
} as const;
const FILL_LAYOUT = {
  position: "absolute",
  top: 0,
  left: 0,
  width: "100%",
  height: "100%",
} as const;

// By what a message shows and not by its address, which is signed anew all the time.
const loaders = new Map<string, ImageLoader>();

function loaderFor(key: string, url: string, kind: "image" | "video" | "svg"): ImageLoader {
  if (/^data:/iu.test(url)) return iconImageLoaderFor(url, PIXEL_SIZE);
  const known = loaders.get(key);
  if (known !== undefined) return known;
  if (loaders.size >= MAX_LOADERS) loaders.delete(loaders.keys().next().value!);
  const loader = new ImageLoader(
    async () => {
      if (kind === "video") return videoPoster(url, PIXEL_SIZE);
      const bytes = await downloadImage(url);
      return kind === "svg" ? rasterizeSvg(new TextDecoder().decode(bytes), PIXEL_SIZE) : bytes;
    },
    { allowCaching: true },
  );
  loaders.set(key, loader);
  return loader;
}

/** What a message shows, small enough to tell it apart by. Nothing when it cannot be shown. */
export function ActivityPicture(props: {
  readonly chatRef: ScopedThreadRef;
  readonly item: Pick<ActivityItem, "picture" | "hasPage">;
}) {
  const { chatRef, item } = props;
  const theme = useTheme();
  const media =
    item.picture === null
      ? null
      : resolveMediaSource(item.picture.href, { threadId: chatRef.threadId, imageEmbed: true });
  const resource = media?.access === "environment" ? media.resource : null;
  const asset = useAssetUrlState(chatRef.environmentId, resource);
  const [failed, setFailed] = useState<string | null>(null);
  const key = `${chatRef.environmentId}:${chatRef.threadId}:${item.picture?.href}`;
  const url =
    media?.access === "direct" ? media.uri : asset._tag === "Success" ? asset.url : undefined;
  const loader =
    media === null || url === undefined || failed === url
      ? undefined
      : loaderFor(
          key,
          url,
          media.kind === "video"
            ? "video"
            : /\.svg(?:[?#]|$)/iu.test(item.picture?.href ?? "")
              ? "svg"
              : "image",
        );
  // The native image reports no failure, only its loader does.
  useEffect(() => {
    if (loader === undefined || url === undefined) return;
    let isShown = true;
    loader.loadImage().catch(() => {
      // Under a newly signed address it is worth another try.
      if (loaders.get(key) === loader) loaders.delete(key);
      if (isShown) setFailed(url);
    });
    return () => {
      isShown = false;
    };
  }, [loader, key, url]);
  const frame = { background: theme.subtle, borderColor: theme.border, cornerRadius: rem(0.5) };
  if (media === null) {
    return item.hasPage ? (
      <View layout={FRAME_LAYOUT} style={frame}>
        <Icon name="chart.bar.xaxis" size={18} color={theme.iconMuted} />
      </View>
    ) : null;
  }
  if (media.access === "unavailable" || asset._tag === "Failure" || failed === url) return null;
  return (
    <View layout={FRAME_LAYOUT} style={frame}>
      {loader === undefined ? null : (
        <Image image={loader} resizeMode="cover" layout={FILL_LAYOUT} />
      )}
      {loader !== undefined && media.kind === "video" ? (
        <Icon name="play.fill" size={14} color="#ffffff" />
      ) : null}
    </View>
  );
}
