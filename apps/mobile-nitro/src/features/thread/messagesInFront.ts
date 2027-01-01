import { messagesInFront as visibleMessages } from "@t3tools/client-runtime/thread-viewport";
import type { ListViewport } from "nitro-ui-renderer";

/** A commit may replace a recycled row before UIKit's last viewport reaches JS. */
export function messagesInFront(
  view: Pick<ListViewport, "rows" | "top" | "bottom">,
  read: (
    index: number,
  ) => { readonly id: string; readonly type: string; readonly itemId?: string } | undefined,
) {
  const data = view.rows.map(({ index, key }) => {
    const row = read(index);
    return row?.id === key ? row : { id: key, type: "other" };
  });
  return visibleMessages(
    {
      data,
      start: 0,
      end: data.length - 1,
      scroll: view.top,
      scrollLength: view.bottom - view.top,
      positionAtIndex: (i) => view.rows[i]!.y,
      sizeAtIndex: (i) => view.rows[i]!.height,
    },
    { header: 0, top: 0, bottom: 0 },
  );
}
