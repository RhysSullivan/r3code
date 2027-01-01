import type { ActivityItem } from "@t3tools/client-runtime/activity";
import { resolveMediaSource } from "@t3tools/client-runtime/media-source";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { Image } from "expo-image";
import { useState } from "react";
import { View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { VideoThumbnailImage } from "../../components/VideoThumbnailImage";
import { useAssetUrlState } from "../../state/assets";

const FRAME =
  "size-12 items-center justify-center overflow-hidden rounded-lg border border-border bg-subtle";

/** What a message shows, small enough to tell it apart by. Nothing when it cannot be shown. */
export function ActivityPicture(props: {
  readonly chatRef: ScopedThreadRef;
  readonly item: Pick<ActivityItem, "picture" | "hasPage">;
}) {
  const { chatRef, item } = props;
  const media =
    item.picture === null
      ? null
      : resolveMediaSource(item.picture.href, { threadId: chatRef.threadId, imageEmbed: true });
  const resource = media?.access === "environment" ? media.resource : null;
  const asset = useAssetUrlState(chatRef.environmentId, resource);
  const [failed, setFailed] = useState<string | null>(null);
  if (media === null) {
    return item.hasPage ? (
      <View className={FRAME}>
        <SymbolView
          name="chart.bar.xaxis"
          size={18}
          tintColorClassName="accent-icon-muted"
          type="monochrome"
        />
      </View>
    ) : null;
  }
  const uri =
    media.access === "direct" ? media.uri : asset._tag === "Success" ? asset.url : undefined;
  if (media.access === "unavailable" || asset._tag === "Failure" || failed === uri) return null;
  const cacheKey = `activity:${chatRef.environmentId}:${chatRef.threadId}:${item.picture?.href}`;
  return (
    <View className={FRAME} accessible={false} importantForAccessibility="no-hide-descendants">
      {uri === undefined ? null : media.kind === "video" ? (
        <>
          <VideoThumbnailImage cacheKey={cacheKey} source={uri} />
          <SymbolView name="play.fill" size={14} tintColor="#ffffff" type="monochrome" />
        </>
      ) : (
        <Image
          source={{ uri, cacheKey }}
          contentFit="cover"
          cachePolicy="memory-disk"
          recyclingKey={cacheKey}
          accessible={false}
          onError={() => setFailed(uri)}
          style={{ width: "100%", height: "100%" }}
        />
      )}
    </View>
  );
}
