import { useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { chrome } from "./platform";
import { Insets, ViewControllerContext } from "./navigation";
import { pierreSymbolIcons } from "../../../apps/mobile-nitro/src/ui/icons/pierreSymbols.ts";

const drawn = (path) => ({
  uri: `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>`)}`,
});
/** Apple's symbols without a likeness among Nitro's icons for Android, or with a misleading one. */
const APPLE = {
  "clock.arrow.circlepath": drawn("M5 8.5A8 8 0 1 1 4 12M4.5 4.5v4h4M12 8v4.4l2.8 1.6"),
  "speaker.wave.2": drawn(
    "M4 9.5v5h3l4.5 4v-13L7 9.5zM15 9.2a4 4 0 0 1 0 5.6M17.6 6.8a7.4 7.4 0 0 1 0 10.4",
  ),
  "bubble.left.and.bubble.right": drawn(
    "M14.5 13.5H8l-3.5 3v-10a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2zM19 9.5a2 2 0 0 1 1.5 2v8.5l-3-2.5h-6a2 2 0 0 1-1.7-1",
  ),
};

export function SymbolIcon({ name, size = 19, color = "currentColor", style }) {
  const plain = name?.replace(/\.fill$/, "");
  const image = APPLE[plain] ?? pierreSymbolIcons[name] ?? pierreSymbolIcons[plain];
  const shape = { width: size, height: size, flex: "none", opacity: style?.opacity };
  return image ? (
    <div
      data-symbol={name}
      style={{ ...shape, mask: `url("${image.uri}") center/125% no-repeat`, background: color }}
    />
  ) : (
    <small data-symbol={name} style={{ ...shape, color, overflow: "hidden", fontSize: 9 }}>
      {name}
    </small>
  );
}

export function menu(items, title, select) {
  if (!items?.length) return;
  chrome.menu = { items, title, select };
  chrome.dispatchEvent(new Event("change"));
}

function Menu({ items, title, select, cancel }) {
  const [parent, setParent] = useState("");
  const close = () => {
    chrome.menu = null;
    chrome.dispatchEvent(new Event("change"));
  };
  return (
    <div
      className="shade menu"
      onClick={() => {
        close();
        cancel?.();
      }}
    >
      <div className="glass" onClick={(e) => e.stopPropagation()}>
        {title && <small>{title}</small>}
        {parent && <button onClick={() => setParent("")}>Back</button>}
        {items
          .filter((item) => (item.parent ?? "") === parent)
          .map((item) => (
            <button
              key={item.id}
              disabled={item.disabled}
              style={{ color: item.destructive ? "#ef5050" : undefined }}
              onClick={() => {
                if (items.some((child) => child.parent === item.id)) {
                  setParent(item.id);
                  return;
                }
                close();
                select?.(item.id);
              }}
            >
              {item.title}
              {item.on ? " ✓" : ""}
              {item.subtitle && <small>{item.subtitle}</small>}
            </button>
          ))}
      </div>
    </div>
  );
}

function Sheet({ controller, title, search, change, confirm, dismiss }) {
  const safe = { left: 0, right: 0, top: 0, bottom: 24 };
  return (
    <div
      className="shade"
      onClick={(e) => {
        if (e.target === e.currentTarget) dismiss();
      }}
    >
      <div className="sheet box" style={{ height: "90%" }}>
        <div className="bar sheet-bar">
          <button onClick={dismiss} aria-label="Close">
            ×
          </button>
          {title && <strong>{title}</strong>}
          {search && <input placeholder={search} onChange={(e) => change(e.target.value)} />}
          {confirm && <button onClick={confirm}>Done</button>}
        </div>
        <div
          className="box"
          style={{ flex: 1 }}
          ref={(el) => {
            controller.setElement(el);
            if (el) {
              controller.setInsets(safe);
              controller.emit("size", controller.view.getFrame());
            }
          }}
        >
          <ViewControllerContext.Provider value={controller}>
            <Insets.Provider value={safe}>{controller.content}</Insets.Provider>
          </ViewControllerContext.Provider>
        </div>
      </div>
    </div>
  );
}
const subscribe = (fn) => {
  chrome.addEventListener("change", fn);
  return () => chrome.removeEventListener("change", fn);
};
export function Overlays() {
  const sheet = useSyncExternalStore(subscribe, () => chrome.sheet);
  const choices = useSyncExternalStore(subscribe, () => chrome.menu);
  const toast = useSyncExternalStore(subscribe, () => chrome.toast);
  return createPortal(
    <>
      {sheet && <Sheet {...sheet} />}
      {choices && <Menu {...choices} />}
      {toast && (
        <div className="toast glass">
          {toast.message}
          <button onClick={toast.action}>{toast.title}</button>
        </div>
      )}
    </>,
    document.body,
  );
}
