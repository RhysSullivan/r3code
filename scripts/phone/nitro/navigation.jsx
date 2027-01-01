import {
  Children,
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { pose, usePose } from "../native/pose";
import { SymbolIcon } from "./overlays";
import { chrome } from "./platform";
import { ViewController } from "./controllers";

export const ViewControllerContext = createContext(new ViewController());
export const useRootContext = () => useContext(ViewControllerContext);
const Column = createContext({});
export const Bar = createContext(null);
export const Insets = createContext(pose().insets);
const subscribe = (fn) => {
  chrome.addEventListener("change", fn);
  return () => chrome.removeEventListener("change", fn);
};
function Pane({ children, visible, role, style, ...options }) {
  return (
    <section
      data-testid={role}
      className="pane"
      style={{ ...style, display: visible ? "flex" : "none" }}
    >
      <Column.Provider value={options}>{children}</Column.Provider>
    </section>
  );
}
/** Several tabs may share the first screen with their name: the others only stand for a tab. */
const isSharedPage = (screens, { props }, i) =>
  !!props.sharedTabPage &&
  screens.findIndex((other) => other.props.sharedTabPage === props.sharedTabPage) === i;
function Tabs({ tabs, children, selectedIndex }) {
  const screens = Children.toArray(children);
  const { sharedTabPage } = screens[selectedIndex].props;
  const shown = sharedTabPage
    ? screens.findIndex(({ props }) => props.sharedTabPage === sharedTabPage)
    : selectedIndex;
  const buttons = screens.flatMap((screen, i) =>
    isSharedPage(screens, screen, i) ? [] : [{ ...screen, index: i }],
  );
  const { edge } = usePose();
  const compose = useSyncExternalStore(subscribe, () => chrome.compose);
  const hidden = useSyncExternalStore(subscribe, () => chrome.hidden || chrome.replaced);
  return (
    <>
      {screens.map((s, i) =>
        s.props.sharedTabPage && !isSharedPage(screens, s, i) ? null : (
          <Pane key={s.key} visible={shown === i} tab>
            {s}
          </Pane>
        ),
      )}
      {!hidden && (
        <nav className={edge === "right" ? "rail" : "tabs"}>
          {buttons.map(({ key, props, index }, i) => (
            <button
              key={key}
              aria-label={props.title}
              aria-current={index === selectedIndex}
              onClick={() => tabs.emit("tab", index)}
            >
              {props.tabBarBadge ? <i className="badge">{props.tabBarBadge.trim()}</i> : null}
              {props.tabBarSFSymbol ? (
                <SymbolIcon
                  name={(index === selectedIndex && compose?.selected[i]) || props.tabBarSFSymbol}
                  size={24}
                />
              ) : props.tabBarImage?.uri ? (
                <div
                  style={{
                    width: 24,
                    height: 24,
                    mask: `url("${props.tabBarImage.uri}") center/contain no-repeat`,
                    background: "currentColor",
                  }}
                />
              ) : (
                props.title
              )}
            </button>
          ))}
          {compose && (
            <button aria-label={compose.title} onClick={compose.onPress}>
              <SymbolIcon name="square.and.pencil" size={24} />
            </button>
          )}
        </nav>
      )}
    </>
  );
}
function Stack({ stack, children }) {
  const screens = Children.toArray(children);
  const start = useRef(null);
  const [isNarrow, setNarrow] = useState(false);
  // One that ends before the edge of the phone has nothing to keep clear there.
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([{ contentRect }]) =>
      setNarrow(contentRect.width < innerWidth - pose().insets.right),
    );
    observer.observe(start.current.parentElement);
    return () => observer.disconnect();
  }, []);
  return (
    <>
      <i ref={start} hidden />
      {screens.map((s, i) => (
        <Pane
          key={s.key}
          visible={i === screens.length - 1}
          back={i > 0 ? () => stack.emit("pop", 1) : undefined}
          sidebar={isNarrow}
        >
          {s}
        </Pane>
      ))}
    </>
  );
}
function Split({
  split,
  children,
  collapsed,
  displayMode,
  inspectorVisible,
  inspectorWidth,
  minimumDetailWidth,
  showsSidebarToggle,
}) {
  const p = usePose();
  const [placeholder, inspector, sidebar, ...details] = Children.toArray(children);
  const compact = collapsed || split.isCollapsed;
  const portrait = p.h > p.w;
  const selected = details[0]?.key;
  const hidesForInspector = useRef(false);
  const latest = useRef();
  useLayoutEffect(() => {
    latest.current = { displayMode, inspectorVisible, selected };
  });
  useLayoutEffect(() => {
    split.emit("collapsed", compact);
    if (compact) return;
    const { displayMode, inspectorVisible, selected } = latest.current;
    hidesForInspector.current = !portrait && inspectorVisible;
    if (portrait ? selected : inspectorVisible || displayMode === "detailOnly") split.hideSidebar();
    else split.showSidebar();
  }, [split, compact, portrait]);
  // What the user picks in a sidebar over the detail takes its place.
  useLayoutEffect(() => {
    if (!compact && portrait && selected) split.hideSidebar();
  }, [split, compact, portrait, selected]);
  useLayoutEffect(() => {
    split.setInspectorShown(inspectorVisible);
    if (compact || portrait) return;
    if (inspectorVisible && split.displayMode === "sidebarBesideDetail") {
      hidesForInspector.current = true;
      split.hideSidebar();
    } else if (!inspectorVisible && hidesForInspector.current) {
      hidesForInspector.current = false;
      split.showSidebar();
    }
  }, [split, compact, portrait, inspectorVisible]);
  const show = compact ? !selected : split.displayMode !== "detailOnly";
  // As HybridNavigationSplit.syncDuoSplitBehavior has it for a phone that lies flat.
  const sideWidth = compact
    ? p.w
    : portrait
      ? 350
      : Math.min(380, Math.max(280, Math.round(p.w * 0.32)));
  const inset = show && !compact && !portrait ? sideWidth : 0;
  const extra = inspectorVisible
    ? Math.max(260, Math.min(inspectorWidth, p.w * 0.6, p.w - p.insets.right - minimumDetailWidth))
    : 0;
  const back = () => split.emit("pop", 1);
  const toggle =
    showsSidebarToggle && !compact
      ? () => (show ? split.hideSidebar() : split.showSidebar())
      : undefined;
  return (
    <>
      {[placeholder, ...details].map((screen, i) => (
        <Pane
          key={screen.key}
          visible={i === details.length && (!compact || !!selected)}
          style={{ left: inset, right: extra }}
          role="detail-column"
          back={i > (compact ? 0 : 1) ? back : undefined}
          toggle={toggle}
          show={show}
        >
          {screen}
        </Pane>
      ))}
      {show && !compact && portrait && (
        <button
          className="scrim"
          aria-label="Hide sidebar"
          style={{ left: sideWidth }}
          onClick={() => split.hideSidebar()}
        />
      )}
      <Pane
        role="sidebar-column"
        visible={show}
        sidebar={!compact}
        style={{ width: sideWidth, right: "auto", boxShadow: "1px 0 0 #8884" }}
      >
        {sidebar}
      </Pane>
      <Pane role="inspector-column" visible={!!extra} style={{ width: extra, left: "auto" }}>
        {inspector}
      </Pane>
    </>
  );
}
function Screen({ screen, headerShown, title, children }) {
  const column = useContext(Column);
  const [bar, setBar] = useState(null);
  const { insets, edge } = usePose();
  const controller = screen.viewController;
  const header = headerShown && !column.tab;
  const top = insets.top + (header ? (edge === "right" ? 76 : 54) : 0);
  const right = column.sidebar ? 0 : insets.right;
  const safe = { ...insets, top, right };
  useLayoutEffect(() => {
    controller.setInsets({ ...insets, top, right });
  }, [controller, top, right, insets]);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(() => controller.emit("size", controller.view.getFrame()));
    observer.observe(controller.element);
    return () => observer.disconnect();
  }, [controller]);
  return (
    <div
      className="pane screen"
      ref={(el) => {
        controller.setElement(el);
      }}
    >
      <Bar.Provider value={bar}>
        <Insets.Provider value={safe}>{children}</Insets.Provider>
      </Bar.Provider>
      {header && (
        <header
          style={{ right, height: top, paddingTop: insets.top + (edge === "right" ? 20 : 0) }}
        >
          {column.back && (
            <button aria-label="Back" onClick={column.back}>
              <SymbolIcon name="chevron.left" />
            </button>
          )}
          {column.toggle && (
            <button
              aria-label={column.show ? "Hide sidebar" : "Show sidebar"}
              onClick={column.toggle}
            >
              <SymbolIcon name="sidebar.left" />
            </button>
          )}
          <div className="bar" ref={setBar}>
            <strong className="default-title">{title}</strong>
          </div>
        </header>
      )}
    </div>
  );
}
function Modal({ children, onDismiss, detents }) {
  return createPortal(
    <div
      className="shade"
      onClick={(e) => {
        if (e.target === e.currentTarget) onDismiss();
      }}
    >
      <div className="sheet" style={{ height: Math.min(94, (detents?.[0] || 1) * 100) + "%" }}>
        {children}
      </div>
    </div>,
    document.body,
  );
}
export const hosts = {
  NavigationSplit: Split,
  NavigationTabs: Tabs,
  NavigationStack: Stack,
  NavigationScreen: Screen,
  ModalScreen: Modal,
};
