import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  recentTimelinePositions,
  restoreTimelinePositions,
} from "../components/chat/timelineScrollAnchoring";
import { SIDEBAR_SCROLL_KEY } from "./sidebarScroll";

/**
 * An update closes the Mac app and opens it again, and a new interface reloads the page. Neither was the
 * user's idea, so they find the same chat at the same place. The size of the window comes back by itself.
 */
const RETURN_PLACE_KEY = "t3code:return-place:v1";
/** Opened later than this, the app starts as it always does. */
const FRESH_MS = 2 * 60_000;

const ReturnPlace = Schema.Struct({
  at: Schema.Number,
  /** Which page of the desktop app. An address on the web can hold an invitation, and stays by itself. */
  hash: Schema.String,
  positions: Schema.Array(
    Schema.Struct({
      threadKey: Schema.String,
      rowId: Schema.String,
      offsetWithinRow: Schema.Number,
      scrollOffset: Schema.Number,
      atEnd: Schema.Boolean,
    }),
  ),
  sidebar: Schema.NullOr(Schema.String),
});
const decodeReturnPlace = Schema.decodeUnknownOption(Schema.fromJsonString(ReturnPlace));
const encodeReturnPlace = Schema.encodeSync(Schema.fromJsonString(ReturnPlace));

interface Page {
  readonly location: Pick<Location, "hash" | "href">;
  readonly history: Pick<History, "replaceState" | "state">;
  readonly localStorage: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  readonly sessionStorage: Pick<Storage, "getItem" | "setItem" | "removeItem">;
}

/** The desktop app has one page, and its session ends with it. On the web every tab keeps its own place. */
const storageFor = (page: Page, desktop: boolean) =>
  desktop ? page.localStorage : page.sessionStorage;

export function saveReturnPlace(page: Page, now: number, desktop: boolean): void {
  try {
    storageFor(page, desktop).setItem(
      RETURN_PLACE_KEY,
      encodeReturnPlace({
        at: now,
        // Without what follows a question mark or a second #, where secrets travel.
        hash: (desktop && /^#\/[^?#]*/.exec(page.location.hash)?.[0]) || "",
        positions: recentTimelinePositions(),
        sidebar: page.sessionStorage.getItem(SIDEBAR_SCROLL_KEY),
      }),
    );
  } catch {}
}

/** Before anything reads the address. */
export function restoreReturnPlace(page: Page, now: number, desktop: boolean): void {
  try {
    const storage = storageFor(page, desktop);
    const place = Option.getOrNull(decodeReturnPlace(storage.getItem(RETURN_PLACE_KEY) ?? ""));
    storage.removeItem(RETURN_PLACE_KEY);
    if (place === null || now - place.at > FRESH_MS || now < place.at) return;
    restoreTimelinePositions(place.positions);
    if (place.sidebar !== null && page.sessionStorage.getItem(SIDEBAR_SCROLL_KEY) === null) {
      page.sessionStorage.setItem(SIDEBAR_SCROLL_KEY, place.sidebar);
    }
    // A link that opened the app wins over where it was before.
    if (desktop && /^#?\/?$/.test(page.location.hash) && place.hash.startsWith("#/")) {
      page.history.replaceState(page.history.state, "", place.hash);
    }
  } catch {}
}
