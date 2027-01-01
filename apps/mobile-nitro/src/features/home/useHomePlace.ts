import {
  type HomePlace,
  readHomePlace,
  rememberHomePlace,
} from "@t3tools/client-runtime/home-place";
import type { HomeSection } from "@t3tools/client-runtime/home-sections";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { ListJump, ListViewport } from "nitro-ui-renderer";

/** What a row of a list is on Home: null as the row for the name of a page. */
export type PlacedRow = Pick<HomePlace, "page" | "row">;

/** The row at the top of what the list shows, and how far the user has gone past where it begins. */
export function rowAtTop(viewport: Pick<ListViewport, "rows" | "top">) {
  const row = viewport.rows[0];
  if (row === undefined) return null;
  const by = viewport.top - row.y;
  return by < 0 ? null : { key: row.key, by };
}

let jumps = 0;
const jumpTo = (key: string, offset: number): ListJump => ({ key, offset, id: ++jumps });

/**
 * Remembers where the user is in a list of Home, and brings a new list there: folding or unfolding
 * the phone puts another list in the place of the one they were in.
 */
export function useHomePlace(input: {
  /** The section whose name stands at the top. Null for a list that is no part of Home. */
  readonly page: HomeSection | null;
  /** On screen. */
  readonly visible: boolean;
  /** It is made where it begins, and brought to a place only once it shows. */
  readonly startsAtTop?: boolean;
  /** Null for a row that the list no longer has. */
  readonly placeOf: (key: string) => PlacedRow | null;
  /** The row to show for a place, null to stay at the top. The list may get it later. */
  readonly rowFor: (place: HomePlace) => string | null;
}) {
  const { page, visible } = input;
  const [jump, setJump] = useState((): ListJump | null => {
    if (page === null || input.startsAtTop === true) return null;
    const place = readHomePlace();
    const key = input.rowFor(place);
    return key === null ? null : jumpTo(key, place.row === null ? 0 : place.by);
  });
  // Until then the list is at its top because it has just been made, not because the user is there.
  const awaited = useRef(jump?.id ?? null);
  const latest = useRef<ListViewport | null>(null);

  const remember = (viewport: ListViewport) => {
    latest.current = viewport;
    if (page === null || !visible) return;
    if (awaited.current !== null) {
      const isUser = viewport.phase === "drag" || viewport.phase === "touch";
      if (viewport.jumpId !== awaited.current && !isUser) return;
      awaited.current = null;
    }
    const top = rowAtTop(viewport);
    const placed = top === null ? { page, row: null } : input.placeOf(top.key);
    if (placed === null) return;
    rememberHomePlace({
      ...placed,
      by: placed.row === null || top === null ? 0 : top.by,
    });
  };

  // A page that comes back to the screen is where the user is now, also before they scroll it.
  const rememberLatest = useEffectEvent(() => {
    if (latest.current !== null && latest.current.top > 0) remember(latest.current);
  });
  useEffect(() => {
    if (visible) rememberLatest();
  }, [visible]);

  return {
    jump,
    remember,
    goTo: (key: string, by = 0) => {
      const next = jumpTo(key, by);
      awaited.current = next.id;
      setJump(next);
    },
  };
}
