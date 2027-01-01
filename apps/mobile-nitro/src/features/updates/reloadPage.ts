import {
  readReloadPosition,
  registerReloadCapture,
  type ReloadContext,
  type ReloadFile,
  saveReload,
  setReloadPosition,
  takeReload,
} from "@t3tools/client-runtime/reload-page";

import {
  openAppLink,
  openTab,
  openTabDetail,
  readOpenScreen,
} from "../../navigation/rootNavigation.ts";
import { captureReloadPage, parseReloadPage, type ReloadPage } from "./reloadPage.logic.ts";
import { start } from "./start.ts";

// What the last start left, and then what this one leaves. It outlives a restart of the JavaScript and nothing more.
let page = start.page;
const handoff: ReloadFile = {
  get exists() {
    return page !== undefined;
  },
  textSync: () => page ?? "",
  delete: () => {
    page = undefined;
  },
  write: (text) => {
    page = text;
  },
};
const context: ReloadContext = { restartCount: start.restarts, file: () => handoff };

/** Starts the JavaScript anew, with the newest update, and opens the page that `reloadWithPage` has put aside. */
export async function restartOnPage(): Promise<void> {
  start.restart(page);
}

/** The open page, if an update can bring it back. */
export function currentReloadPage(): ReloadPage | undefined {
  const open = readOpenScreen();
  return open && captureReloadPage(open, readReloadPosition);
}

/** Opens what was open before an update started the app anew. Call it before links are handled: they win. */
export function restoreReloadPage(): void {
  registerReloadCapture(() => saveReload(context, currentReloadPage));
  const page = takeReload(context, null, parseReloadPage);
  if (page === undefined) return;
  switch (page.name) {
    case "Tab":
      openTab(page.tab);
      return;
    case "Settings":
      openTabDetail("SettingsTab", page.screen);
      return;
    case "Thread": {
      const { environmentId, threadId, position } = page;
      if (position) setReloadPosition(environmentId, threadId, position);
      openAppLink({ kind: "thread", environmentId, threadId });
    }
  }
}
