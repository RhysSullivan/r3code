import { type ComponentType, createElement, useSyncExternalStore } from "react";
import {
  Appearance,
  Application,
  type ColorSchemeName,
  renderRoot,
  ViewController,
  Window,
} from "nitro-ui-renderer";

interface RootWindow {
  readonly controller: ViewController;
  readonly window: Window;
}
let current: RootWindow | undefined;
let isClosed = false;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** The launch screen's color, which the app delegate gives only to the window of the first start. */
const launchColor = (scheme: ColorSchemeName) => (scheme === "dark" ? 0x0a0a0aff : 0xffffffff);

function readColorScheme(): ColorSchemeName {
  try {
    return Appearance.getColorScheme();
  } catch {
    // Unknown before the first window.
    return "light";
  }
}

/** Nitro UI's `registerApp`, with a window that can be closed. Whatever throws before the window is made ends the app. */
export function registerAppWindow(App: ComponentType): void {
  function Root() {
    return useSyncExternalStore(subscribe, () => isClosed) ? null : createElement(App);
  }
  Application.registerRoot((scene) => {
    const controller = new ViewController();
    const paint = (scheme: ColorSchemeName) =>
      controller.view.setBackgroundColor(launchColor(scheme));
    paint(readColorScheme());
    Appearance.addOnColorSchemeChangedListener(paint);
    renderRoot(createElement(Root), controller);
    const window = new Window(scene, controller);
    current = { controller, window };
    return window;
  });
}

/** What holds the app, once it is there. */
export function rootController(): ViewController | undefined {
  return current?.controller;
}

/** Takes the app down. React does it before the runtime gives way, which is a turn of the main thread later. */
export function closeRootWindow(): void {
  isClosed = true;
  for (const listener of listeners) listener();
  // Otherwise the window stays until the old runtime collects its garbage.
  current?.window.dispose();
  current = undefined;
}
