import * as Schema from "effect/Schema";
import * as Option from "effect/Option";

import { APP_VERSION } from "../branding";
import { useComposerDraftStore } from "../composerDraftStore";
import { readActivePreviewSessions } from "../previewStateStore";
import { hasActiveVoiceInputMatching } from "../speech/voiceInputSession";
import { useThreadPopoutStore } from "../threadPopoutStore";
import { hasRunningAttachmentUploads } from "./attachmentUploadQueue";
import { isPageInView, subscribePageReturn } from "./documentActivity";

const MINUTE = 60_000;
const CHECK_INTERVAL_MS = 5 * MINUTE;
const RELOADED_FOR_KEY = "t3code:interface-reloaded-for";
const decodeVersion = Schema.decodeUnknownOption(Schema.Struct({ version: Schema.String }));

/** How long the page must have been left alone before a reload goes unnoticed. */
function quietTimeNeeded(page: {
  readonly inUse: boolean;
  readonly busy: boolean;
  readonly browserTabs: boolean;
}): number | null {
  if (page.busy) return null;
  // A reload also reloads the browser tabs this page hosts, and agents may be using them.
  if (page.browserTabs) return 30 * MINUTE;
  return page.inUse ? 10 * MINUTE : MINUTE;
}

/**
 * Reloads into an interface that was published while this page was open. Drafts are saved on
 * unload and the address keeps the thread, so what a reload costs is the moment, not the work.
 */
export function startInterfaceUpdates(): void {
  let lastInputAt = Date.now();
  let published: string | null = null;
  const onInput = () => {
    lastInputAt = Date.now();
  };
  // Not pointermove: a pointer that crosses the window on its way elsewhere would delay this forever.
  for (const type of ["pointerdown", "keydown", "wheel"] as const) {
    window.addEventListener(type, onInput, { capture: true, passive: true });
  }

  const check = async () => {
    // Without a build of this app behind it, the address answers with a page or an error.
    const response = await fetch("/version.json", { cache: "no-store" }).catch(() => null);
    const body: unknown = response?.ok ? await response.json().catch(() => null) : null;
    const version = Option.getOrNull(decodeVersion(body))?.version ?? null;
    published = version === APP_VERSION ? null : version;
  };

  const reloadWhenQuiet = () => {
    // A second attempt would not help a page whose reload brought back the same interface.
    if (published === null || sessionStorage.getItem(RELOADED_FOR_KEY) === published) return;
    const needed = quietTimeNeeded({
      inUse: isPageInView(window) && document.hasFocus(),
      busy:
        Object.keys(useComposerDraftStore.getState().sendingDraftsByThreadKey).length > 0 ||
        // A page that reloads no longer has the file it was sending.
        hasRunningAttachmentUploads() ||
        useThreadPopoutStore.getState().popouts.length > 0 ||
        hasActiveVoiceInputMatching(() => true),
      browserTabs: Object.keys(readActivePreviewSessions()).length > 0,
    });
    if (needed === null || Date.now() - lastInputAt < needed) return;
    sessionStorage.setItem(RELOADED_FOR_KEY, published);
    window.location.reload();
  };

  window.setInterval(() => void check(), CHECK_INTERVAL_MS);
  window.setInterval(reloadWhenQuiet, MINUTE / 2);
  subscribePageReturn(() => void check());
}
