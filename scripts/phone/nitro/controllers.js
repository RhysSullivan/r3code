import { pose } from "../native/pose";

export class ViewController {
  events = new EventTarget();
  view = {
    getFrame: () =>
      this.element?.getBoundingClientRect() ?? { width: innerWidth, height: innerHeight },
    getFrameInWindow: () => this.view.getFrame(),
    safeAreaInsets: pose().insets,
    setBackgroundColor() {},
  };
  listen(name, fn) {
    const listener = (e) => fn(e.detail);
    this.events.addEventListener(name, listener);
    return { remove: () => this.events.removeEventListener(name, listener) };
  }
  emit(name, detail) {
    this.events.dispatchEvent(new CustomEvent(name, { detail }));
  }
  addOnSizeChangedListener(fn) {
    return this.listen("size", fn);
  }
  addOnSafeAreaInsetsChangedListener(fn) {
    return this.listen("insets", fn);
  }
  setElement(element) {
    this.element = element;
  }
  setInsets(insets) {
    this.view.safeAreaInsets = insets;
    this.emit("insets", insets);
  }
  attachTo() {}
  removeFromParent() {}
  dismiss() {}
}
export class NavigationScreen {
  viewController = new ViewController();
}
export class NavigationStack extends ViewController {
  addOnPopListener(fn) {
    return this.listen("pop", fn);
  }
}
export class NavigationTabs extends ViewController {
  addOnTabSelectedListener(fn) {
    return this.listen("tab", fn);
  }
}
export class NavigationSplit extends NavigationStack {
  get isCollapsed() {
    return innerWidth < 600;
  }
  displayMode = innerHeight > innerWidth ? "sidebarOverDetail" : "sidebarBesideDetail";
  setMode(mode) {
    if (this.displayMode === mode) return;
    this.displayMode = mode;
    this.emit("mode", mode);
  }
  setInspectorShown(shown) {
    this.showsInspector = shown;
  }
  showSidebar() {
    if (this.isCollapsed) return;
    this.setMode(innerHeight > innerWidth ? "sidebarOverDetail" : "sidebarBesideDetail");
    // The phone has no room for all three, so the sidebar takes the place of the inspector.
    if (this.showsInspector) this.emit("inspectorHidden");
  }
  hideSidebar() {
    if (!this.isCollapsed) this.setMode("detailOnly");
  }
  addOnDisplayModeChangedListener(fn) {
    return this.listen("mode", fn);
  }
  addOnCollapsedChangedListener(fn) {
    return this.listen("collapsed", fn);
  }
  addOnPopStartListener(fn) {
    return this.listen("popStart", fn);
  }
  addOnInspectorHiddenListener(fn) {
    return this.listen("inspectorHidden", fn);
  }
}
export function NavigationSharedElement() {}
