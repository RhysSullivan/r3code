import { PutAwayHeading } from "../home/PutAway";
import { ActivityRow, type RowSwipe } from "./ActivityRow";
import { useNotificationList } from "./useNotificationList";

/**
 * What every project finished and what agents ask, newest first, or in its place what the user put
 * away. The same for the page and for the sidebar.
 */
export function useNotificationRows({
  pane,
  ...input
}: Parameters<typeof useNotificationList>[0] & { readonly pane: "screen" | "sidebar" }) {
  const { rowOf, ...list } = useNotificationList(input);
  return {
    ...list,
    renderRow: (key: string, swipe: RowSwipe) => {
      const row = rowOf(key);
      if (row === null) return null;
      if (row.type === "shelf") return <PutAwayHeading pane={pane} of={row.of} />;
      const { type: _type, onAct, ...message } = row;
      return (
        <ActivityRow
          // The list reuses its rows, and a picture remembers that it could not load.
          key={key}
          pane={pane}
          {...message}
          swipe={swipe}
          onAct={(action) => void onAct(action)}
        />
      );
    },
  };
}
