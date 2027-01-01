import type { ActivityMenu } from "../components/activity/useActivityActions";
import { TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR } from "../components/chat/composerFocusRedirect";
import { registerCommands } from "../shortcuts/dispatcher";
import { useUiStateStore } from "../uiStateStore";
import { scrollToSection } from "./sidebarSections";
import type { WorkspaceFocusTarget } from "./workspaceFocus";

let openSidebar: (() => void) | null = null;

/** The sidebar itself says how it opens: beside the page or, in a narrow window, over it. */
export function registerSidebarOpener(open: () => void): () => void {
  openSidebar = open;
  return () => {
    if (openSidebar === open) openSidebar = null;
  };
}

/** The welcome screen has no sidebar to go to. */
export const hasSidebar = () => openSidebar !== null;

/** Opens the sidebar with the notifications unfolded, or what of them is snoozed and settled. */
export function showActivity(showsPutAway = false) {
  const ui = useUiStateStore.getState();
  ui.setSidebarActivityCollapsed(false);
  ui.setSidebarShowsPutAway(showsPutAway);
  openSidebar?.();
}

/** Opens the sidebar with the group chats unfolded. */
export function showGroupChats() {
  useUiStateStore.getState().setSidebarGroupsCollapsed(false);
  openSidebar?.();
}

export const GROUP_CHATS_FOCUS: WorkspaceFocusTarget = {
  area: "sidebar",
  find: (area) => {
    const target = area.querySelector<HTMLElement>("[data-group-chat]");
    return target !== null && scrollToSection(area, "groupChats") ? target : null;
  },
};

/** Goes to Activity and puts the keyboard on its first row, from where the arrow keys go on. */
export const ACTIVITY_FOCUS: WorkspaceFocusTarget = {
  area: "sidebar",
  find: (area) => {
    const target = area.querySelector<HTMLElement>("[data-activity], [data-activity-empty]");
    return target !== null && scrollToSection(area, "notifications") ? target : null;
  },
};

let menuOfRow: ((row: string | null) => ActivityMenu | null) | null = null;

/** For the message with the keyboard, or else the one the user opened and still has on screen. */
export const readActivityMenu = (): ActivityMenu | null =>
  menuOfRow?.(
    document.activeElement?.closest("[data-activity]")?.getAttribute("data-activity") ?? null,
  ) ?? null;

/**
 * Activity says what the user can do with a row, or with the message whose chat is open. The key
 * that settles a thread then settles the message, and must not reach the chat it is in.
 */
export function registerActivityMenu(menuOf: typeof menuOfRow): () => void {
  menuOfRow = menuOf;
  const stopCommands = registerCommands(
    {
      "thread.settle": (event) => {
        if (document.querySelector(TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR) !== null) return false;
        const menu = readActivityMenu();
        if (menu === null) return false;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) menu.runKey();
        return true;
      },
    },
    { capture: true },
  );
  return () => {
    stopCommands();
    if (menuOfRow === menuOf) menuOfRow = null;
  };
}
