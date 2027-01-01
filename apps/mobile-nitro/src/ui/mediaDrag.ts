import { MediaDragSource } from "app-t3uikit";
import { Platform } from "nitro-ui-core";
import type { View } from "nitro-ui-renderer/hybrids";
import { useCallback } from "react";

/**
 * A ref for the view that shows a picture or clip: on iOS it can then be dragged into another app.
 * `source` is a URL or a cache path; without one there is nothing to drag.
 */
export function useMediaDragRef(media: {
  readonly source: string | null;
  readonly name: string;
  readonly mimeType: string | null;
}) {
  const { source, name, mimeType } = media;
  return useCallback(
    (view: View | null) => {
      if (Platform.OS !== "ios" || view === null || !source) return;
      if (mimeType === null || !/^(image|video)\//i.test(mimeType)) return;
      const drag = new MediaDragSource();
      drag.attach(view, source, name, mimeType);
      return () => drag.detach();
    },
    [source, name, mimeType],
  );
}
