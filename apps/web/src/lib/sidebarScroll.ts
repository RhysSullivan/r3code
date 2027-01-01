import { observeResize } from "./observeResize";
import {
  isSidebarSection,
  type SidebarSectionName,
  sectionInSight,
  sectionTop,
} from "./sidebarSections";

export const SIDEBAR_SCROLL_KEY = "t3code:sidebar-scroll:v1";
/** How long lists may still load after a reload and move what the user was looking at. */
const RESTORE_MS = 5_000;
const INPUTS = ["wheel", "pointerdown", "keydown"] as const;

/** From the top, or from where a section begins: a reload loads less of what is before it. */
interface Place {
  readonly from: "top" | SidebarSectionName;
  readonly by: number;
}

function read(): Place | null {
  try {
    const place: unknown = JSON.parse(window.sessionStorage.getItem(SIDEBAR_SCROLL_KEY) ?? "null");
    if (typeof place !== "object" || place === null || !("from" in place) || !("by" in place)) {
      return null;
    }
    const { from, by } = place;
    return (from === "top" || isSidebarSection(from)) && typeof by === "number" && by !== 0
      ? { from, by }
      : null;
  } catch {
    return null;
  }
}

/** Whether the user left the sidebar scrolled, in this tab. */
export const hasSidebarScroll = () => read() !== null;

/**
 * Brings the sidebar back to where the user left it before a reload, as its lists fill again, and
 * remembers the place for the next time. `onRestored` runs once it lets go, at the latest when the
 * user does something.
 */
export function keepSidebarScroll(content: HTMLElement, onRestored: () => void): () => void {
  const viewport = content.closest<HTMLElement>("[data-slot=scroll-area-viewport]");
  if (viewport === null) return () => {};
  let restoring = false;
  const save = () => {
    // Until its lists are back, the sidebar isn't where the user left it.
    if (restoring) return;
    const from = sectionInSight(viewport, 1 / 2);
    const at = from === null ? null : sectionTop(viewport, from);
    const place: Place =
      from === null || at === null
        ? { from: "top", by: Math.round(viewport.scrollTop) }
        : { from, by: Math.round(-at) };
    try {
      window.sessionStorage.setItem(SIDEBAR_SCROLL_KEY, JSON.stringify(place));
    } catch {}
  };
  const place = read();
  let letGo = () => {};
  if (place !== null) {
    restoring = true;
    const restore = () => {
      const at = place.from === "top" ? -viewport.scrollTop : sectionTop(viewport, place.from);
      if (at !== null) viewport.scrollTop += at + place.by;
    };
    const stopWatching = observeResize(content, restore);
    const stop = () => {
      letGo();
      restoring = false;
      onRestored();
    };
    const timer = setTimeout(stop, RESTORE_MS);
    for (const input of INPUTS) window.addEventListener(input, stop, true);
    letGo = () => {
      letGo = () => {};
      stopWatching();
      clearTimeout(timer);
      for (const input of INPUTS) window.removeEventListener(input, stop, true);
    };
  }
  viewport.addEventListener("scrollend", save);
  window.addEventListener("pagehide", save);
  return () => {
    save();
    letGo();
    viewport.removeEventListener("scrollend", save);
    window.removeEventListener("pagehide", save);
  };
}

/**
 * Holds still what the user reads in a lower section while the ones above it load or change. In
 * Notifications the browser does that by the row in sight. Threads and group chats move among
 * themselves, so there only what is above their section counts.
 */
export function holdSidebarPlace(content: HTMLElement): () => void {
  const viewport = content.closest<HTMLElement>("[data-slot=scroll-area-viewport]");
  if (viewport === null) return () => {};
  let held: { readonly section: SidebarSectionName; readonly at: number } | null = null;
  let scrollTop = 0;
  let height = 0;
  const look = () => {
    const section = sectionInSight(viewport, 1 / 3);
    const at = section === null ? null : sectionTop(viewport, section);
    held = section === null || section === "notifications" || at === null ? null : { section, at };
    scrollTop = viewport.scrollTop;
    height = content.offsetHeight;
    content.style.overflowAnchor =
      section === "notifications" && at !== null && at < 0 ? "auto" : "";
  };
  /** How far the user was taken since the last look, other than by the list becoming too short. */
  const distance = () => {
    const by = viewport.scrollTop - scrollTop;
    const isAtEnd = viewport.scrollTop >= viewport.scrollHeight - viewport.clientHeight - 1;
    return by < 0 && isAtEnd ? 0 : by;
  };
  look();
  const stopWatching = observeResize(content, () => {
    // Someone took the user elsewhere in the same moment.
    const at = held === null || distance() !== 0 ? null : sectionTop(viewport, held.section);
    if (at !== null && held !== null) viewport.scrollTop += at - held.at;
    look();
  });
  const onScroll = () => {
    if (content.offsetHeight === height || held === null) {
      look();
      return;
    }
    // The list changed in the same frame, which is about to be made up for.
    held = { ...held, at: held.at - distance() };
    scrollTop = viewport.scrollTop;
  };
  viewport.addEventListener("scroll", onScroll, { passive: true });
  return () => {
    stopWatching();
    viewport.removeEventListener("scroll", onScroll);
    content.style.overflowAnchor = "";
  };
}
