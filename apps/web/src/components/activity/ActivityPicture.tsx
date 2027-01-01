import type { ActivityItem } from "@t3tools/client-runtime/activity";
import { resolveMediaSource } from "@t3tools/client-runtime/media-source";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { ChartColumnIcon, PlayIcon } from "lucide-react";
import { useState } from "react";

import { useAssetUrlState, useShownImageAssetUrlState } from "../../assets/assetUrls";

const FRAME =
  "relative flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border/60 bg-muted/40 text-muted-foreground";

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
  const live = useAssetUrlState(chatRef.environmentId, resource);
  const shown = useShownImageAssetUrlState(chatRef.environmentId, resource, live);
  const [failed, setFailed] = useState<string | null>(null);
  const src =
    media?.access === "direct" ? media.uri : shown._tag === "Success" ? shown.url : undefined;
  if (media === null) {
    return item.hasPage ? (
      <span aria-hidden data-activity-picture="" className={FRAME}>
        <ChartColumnIcon className="size-5" />
      </span>
    ) : null;
  }
  if (media.access === "unavailable" || shown._tag === "Failure" || failed === src) return null;
  return (
    <span aria-hidden data-activity-picture="" className={FRAME}>
      {src === undefined ? null : media.kind === "video" ? (
        <>
          <video
            src={`${src}#t=0.1`}
            muted
            playsInline
            preload="metadata"
            tabIndex={-1}
            className="size-full object-cover"
            onError={() => setFailed(src)}
          />
          <span className="absolute inset-0 flex items-center justify-center bg-black/20 text-white">
            <PlayIcon className="size-4 fill-current" />
          </span>
        </>
      ) : (
        <img
          src={src}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          className="size-full object-cover"
          onError={() => setFailed(src)}
        />
      )}
    </span>
  );
}
