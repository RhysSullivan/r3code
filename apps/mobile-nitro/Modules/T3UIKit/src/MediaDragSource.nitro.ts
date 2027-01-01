import { iOS, type HybridObject } from "nitro-core";
import type { View } from "nitro-ui-renderer/hybrids";

export * from "#nitro/MediaDragSource";

/** Lets a picture or clip be dragged out of a view into another app, as apps/mobile's `dragMedia`. */
@iOS({ language: "swift", implementation: { className: "HybridMediaDragSource" } })
export declare class MediaDragSource extends HybridObject {
  public constructor();

  /**
   * Dragging `view` hands over the original that `source` names: a web, file or data URL, or a path
   * in the app's cache. The other app gets only its bytes, never the URL, which can hold a token.
   */
  attach(view: View, source: string, name: string, mimeType: string): void;

  detach(): void;
}
