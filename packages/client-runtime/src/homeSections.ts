import { type M, msg } from "gt-i18n";

import type { ProjectFolderDot } from "./state/threadListLayout.ts";

/**
 * What Home lists, in this order on every client: under each other in the sidebar, and as a page
 * each on a phone that has no room for one.
 */
export const HOME_SECTIONS = ["projects", "notifications", "threads", "groupChats"] as const;
export type HomeSection = (typeof HOME_SECTIONS)[number];

/** Those below the projects. Their titles stay in sight at the lower edge of the sidebar. */
export const LOWER_HOME_SECTIONS = ["notifications", "threads", "groupChats"] as const;
export type LowerHomeSection = (typeof LOWER_HOME_SECTIONS)[number];

/** The parts that are folded away once this one is, or no longer is. */
export const withFoldedHomeSection = (
  folded: ReadonlyArray<HomeSection>,
  section: HomeSection,
  folds: boolean,
): ReadonlyArray<HomeSection> =>
  HOME_SECTIONS.filter((other) => (other === section ? folds : folded.includes(other)));

/** The name of a part below the projects. */
export function lowerSectionTitle(section: LowerHomeSection, m: M): string {
  switch (section) {
    case "notifications":
      return m(msg("Notifications"));
    case "threads":
      return m(msg("Threads"));
    case "groupChats":
      return m(msg("Group chats"));
  }
}

/** What the dot beside the title of Threads says, for those who cannot see it. */
export function threadsDotLabel(dot: ProjectFolderDot, m: M): string {
  switch (dot) {
    case "attention":
      return m(msg("Threads, one needs attention"));
    case "failed":
      return m(msg("Threads, one failed"));
    case "working":
      return m(msg("Threads, working"));
    case "unread":
      return m(msg("Threads, new"));
  }
}

/** The same for the other two, whose dot only says that something in them is new. */
export const newSectionLabel = (section: Exclude<LowerHomeSection, "threads">, m: M): string =>
  section === "notifications" ? m(msg("Notifications, new")) : m(msg("Group chats, mentioned you"));

/** How many notifications wait for the user, as it stands beside their title. Null for none. */
export const waitingCountText = (count: number): string | null =>
  count === 0 ? null : count > 99 ? "99+" : String(count);

/** The title of Notifications with that number and its dot, for those who cannot see them. */
export function notificationsLabel(count: number, hasNew: boolean, m: M): string {
  const waiting = waitingCountText(count);
  if (waiting === null)
    return hasNew ? newSectionLabel("notifications", m) : m(msg("Notifications"));
  return hasNew
    ? m(msg`Notifications, ${{ count: waiting }} waiting for you, new`)
    : m(msg`Notifications, ${{ count: waiting }} waiting for you`);
}
