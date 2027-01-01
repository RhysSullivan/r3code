import { stored, preferences } from "../page/seed";
import { NavigationScreen } from "./controllers";
export const Platform = { OS: "ios", select: (values) => values.ios ?? values.default };
const files = new Map([["preferences.json", JSON.stringify(preferences())]]);
/** Cache files by path, for the time the page is open. */
const cached = new Map();
export class T3Platform {
  markStartupPhase() {}
  markLiveThreadShellSubmitted() {}
  appVersion() {
    return `1.0.0 (${PHONE_BUILD})`;
  }
  randomBytes(n) {
    return crypto.getRandomValues(new Uint8Array(n)).buffer;
  }
  getAppBuild() {
    return {
      bundleId: "phone.invalid",
      version: "1.0.0",
      systemVersion: "27.1",
      deviceName: "iPhone Duo",
      apsEnvironment: "sandbox",
    };
  }
  getAppState() {
    return "active";
  }
  getNetworkPath() {
    return { status: "online", kind: "wifi" };
  }
  getLastBackgroundDurationMs() {}
  getSecureItem(key) {
    return stored[key];
  }
  setSecureItem(key, value) {
    stored[key] = value;
  }
  removeSecureItem(key) {
    delete stored[key];
  }
  async readDocumentFile(key) {
    return files.get(key);
  }
  async writeDocumentFile(key, value) {
    files.set(key, value);
  }
  readCacheFileSync() {}
  async readCacheFile() {}
  async writeCacheFile() {}
  async writeCompressedCacheFile() {}
  async readCacheFileBytes(path) {
    const bytes = cached.get(path);
    if (!bytes) throw new Error(`${path} is not in the cache`);
    return bytes;
  }
  async writeCacheFileBytes(path, contents) {
    cached.set(path, contents);
  }
  async copyCacheFile(path) {
    return URL.createObjectURL(new Blob([await this.readCacheFileBytes(path)]));
  }
  async cacheFilesSize(path) {
    let size = 0;
    for (const [key, bytes] of cached) if (key.startsWith(path)) size += bytes.byteLength;
    return size;
  }
  /** Not the real algorithm, which a browser only has as a promise: here it only names files. */
  digest(_algorithm, data) {
    const out = new Uint32Array(8);
    const bytes = new Uint8Array(data);
    for (let word = 0; word < 8; word += 1) {
      let hash = 0x811c9dc5 + word;
      for (const byte of bytes) hash = Math.imul(hash ^ byte, 0x01000193);
      out[word] = hash;
    }
    return out.buffer;
  }
  async removeCacheFiles() {}
  async keepCacheFiles() {}
  takePrefetchedGetSync() {}
  async takePrefetchedGet() {}
  setOpenURLListener(fn) {
    const url = new URLSearchParams(location.search).get("open");
    if (url && fn) queueMicrotask(() => fn(url));
    globalThis.openLink = fn;
  }
  async clearBadge() {}
  async dismissNotifications() {}
  setNotificationResponseListener(listener) {
    if (this.onAlert) removeEventListener("phone-notification", this.onAlert);
    if (!listener) return;
    this.onAlert = (event) => listener(JSON.stringify(event.detail));
    addEventListener("phone-notification", this.onAlert);
  }
  offerNotificationReply() {}
  async getShownNotifications() {
    return "[]";
  }
  setTouchListener(listener) {
    for (const event of ["pointerdown", "wheel", "keydown"]) {
      if (this.onTouch) removeEventListener(event, this.onTouch, true);
      if (listener) addEventListener(event, listener, true);
    }
    this.onTouch = listener;
  }
  setForegroundSuppressedDeepLink() {}
  setAppStateListener() {}
  setNetworkPathListener() {}
  setIncomingShareListener() {}
  async getIncomingSharePayloads() {
    return [];
  }
  setAppShortcutListener() {}
  setIntentListener() {}
  setAppShortcuts() {}
  setIntentCatalog() {}
  setLiveActivityPushTokenListener() {}
  async getActiveAgentLiveActivityIds() {
    return [];
  }
  async dismissEndedAgentLiveActivities() {}
  async setWidgetSnapshot() {}
  async hasInstalledWidget() {
    return false;
  }
  async readHomeWidgetEdits() {}
  async getNotificationPermission() {
    return "denied";
  }
  isSystemColorsAvailable() {
    return false;
  }
  registerFontAsset() {}
  copyText() {}
}
export class T3WebSocket {
  constructor(url) {
    this.socket = new globalThis.WebSocket(url);
  }
  async send(data) {
    this.socket.send(data);
  }
  close() {
    this.socket.close();
  }
  setOnOpened(fn) {
    this.socket.onopen = fn;
  }
  setOnClosed(fn) {
    this.socket.onclose = fn;
  }
  setOnMessage(fn) {
    this.socket.onmessage = fn ? (e) => fn(e.data) : null;
  }
  setOnError(fn) {
    this.socket.onerror = fn;
  }
  addOnOpenedListener(fn) {
    this.setOnOpened(fn);
    return { remove: () => this.setOnOpened() };
  }
  addOnClosedListener(fn) {
    this.setOnClosed(fn);
    return { remove: () => this.setOnClosed() };
  }
  addOnMessageReceivedListener(fn) {
    this.setOnMessage(fn);
    return { remove: () => this.setOnMessage() };
  }
  addOnErrorListener(fn) {
    this.setOnError(fn);
    return { remove: () => this.setOnError() };
  }
}
export { T3WebSocket as WebSocket, NavigationScreen as ModalScreen };
export const chrome = new EventTarget();
export class T3UIKit {
  /** Left as it is, because a browser draws SVG itself. */
  async rasterizeSvg(svg) {
    return new TextEncoder().encode(svg).buffer;
  }
  reducesMotion() {
    return true;
  }
  chromePosture() {
    return innerWidth < 600
      ? "duo-folded"
      : innerWidth > innerHeight
        ? "duo-unfolded-landscape"
        : "duo-unfolded-portrait";
  }
  setOnChromePostureChanged(fn) {
    addEventListener("resize", () => fn(this.chromePosture()));
  }
  bottomBarLine() {
    return innerWidth < 600 || innerWidth > innerHeight ? 34 : undefined;
  }
  installComposeTab(title, icon, selected, onPress) {
    chrome.compose = { title, selected, onPress };
    chrome.dispatchEvent(new Event("change"));
  }
  setTabBarReplaced(replaced) {
    chrome.replaced = replaced;
    chrome.dispatchEvent(new Event("change"));
  }
  setComposeTabHidden(hidden) {
    chrome.hidden = hidden;
    chrome.dispatchEvent(new Event("change"));
  }
  setComposeFabShown() {}
  setHardwareKeyboardCommands(_commands, fn) {
    globalThis.pressShortcut = fn;
  }
  setAlertButtonTitles() {}
  preloadSymbols() {}
  isListScrolling() {
    return false;
  }
  async waitForScrollIdle() {}
  dismiss() {
    document.activeElement?.blur();
  }
  announceStatus(message) {
    document.querySelector("[role=status]")?.replaceChildren(message);
  }
  impactHaptic() {}
  async videoPoster(url) {
    return url;
  }
  hideVoicePill() {}
  showToast(message, title, _inSidebar, run) {
    chrome.toast = {
      message,
      title,
      action: () => {
        this.hideToast();
        run();
      },
    };
    chrome.dispatchEvent(new Event("change"));
  }
  hideToast() {
    chrome.toast = null;
    chrome.dispatchEvent(new Event("change"));
  }
  presentSheet(controller, title, search, _fits, change, onDismiss, confirm) {
    chrome.sheet = {
      controller,
      title,
      search,
      change,
      confirm,
      onDismiss,
      dismiss: () => this.dismissSheet(),
    };
    chrome.dispatchEvent(new Event("change"));
  }
  dismissSheet() {
    const sheet = chrome.sheet;
    chrome.sheet = null;
    chrome.dispatchEvent(new Event("change"));
    sheet?.onDismiss?.();
  }
  chooseOption(title, items) {
    return new Promise((resolve) => {
      chrome.menu = {
        title,
        items: items.map((item, index) => ({ ...item, id: String(index) })),
        select: (id) => resolve(Number(id)),
        cancel: () => resolve(-1),
      };
      chrome.dispatchEvent(new Event("change"));
    });
  }
  async pickMedia() {
    const canvas = Object.assign(document.createElement("canvas"), { width: 240, height: 240 });
    const context = canvas.getContext("2d");
    context.fillStyle = "#5b8c5a";
    context.fillRect(0, 0, 240, 240);
    context.fillStyle = "#e8b04b";
    context.fillRect(60, 90, 120, 90);
    const picture = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    const path = `picked-${cached.size}.png`;
    cached.set(path, await picture.arrayBuffer());
    const file = { name: "balcony.png", mimeType: "image/png", sizeBytes: 1_200, kind: "image" };
    return {
      attachments: [{ ...file, path, width: 240, height: 240, thumbnailPath: "" }],
      failedNames: [],
    };
  }
  async pickDocuments() {
    const file = { name: "panel.txt", mimeType: "text/plain", sizeBytes: 1_200, kind: "file" };
    return {
      attachments: [{ ...file, path: "panel.txt", width: 0, height: 0, thumbnailPath: "" }],
      failedNames: [],
    };
  }
  alert(title, message, items) {
    return this.chooseOption(
      [title, message].filter(Boolean).join(" "),
      items.length ? items : [{ title: "OK" }],
    );
  }
}
export class T3Clerk {
  async configure() {}
  getUser() {}
  async getToken() {}
}
export class MediaDragSource {
  attach() {}
  detach() {}
}
/** Nothing leaves the page, so a file never gets past its start. */
export class T3FileTransfer {
  upload() {
    return new Promise(() => {});
  }
  download() {
    return new Promise(() => {});
  }
  cancel() {}
  async isReadable() {
    return true;
  }
  async removeOldFiles() {}
}
/** Takes no updates over the air, like a debug build. Notes that a screen was reported, which keeps an update on a phone. */
export class T3Updates {
  isEnabled() {
    return false;
  }
  isPresenting() {
    return false;
  }
  runningSince() {}
  runningCommit() {}
  restartCount() {
    return 0;
  }
  readHandoff() {}
  writeHandoff() {}
  isTyping() {
    return false;
  }
  markDrawn() {
    globalThis.hasReportedScreen = true;
  }
  markFailed() {}
}
export function T3Voice() {}
/** Without the native lexer, code stays in one color. */
export class T3Highlights {
  tokenize() {}
}
export class T3MarkdownView {
  prewarm() {}
}

export function AudioPlayer() {}
/** Says nothing, but gets as far as some words into the first piece, so a reply shows as being read. */
export class SpeechSynthesizer {
  async voices() {
    return [
      { identifier: "samantha", name: "Samantha", language: "en-US" },
      { identifier: "daniel", name: "Daniel", language: "en-GB" },
    ];
  }
  setOnEvent(listener) {
    this.report = listener;
  }
  speak(id, text) {
    const index = [...text.matchAll(/\S+/g)][5]?.index ?? 0;
    setTimeout(() => this.report({ kind: "word", id, index }), 50);
  }
  pause() {}
  resume() {}
  stop() {}
}
