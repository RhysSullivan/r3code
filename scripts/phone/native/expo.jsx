import { createRoot } from "react-dom/client";
import {
  useContext,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { View } from "react-native";
import { Chrome, covered } from "./chrome";
import { usePose } from "./pose";
import { ink, useColorScheme } from "./look";
const controls = {
  supportsWorkspaceColumns: true,
  ViewPrototypes: { T3NativeControls_LayoutMetrics: {} },
  is24HourFormat: () => false,
  isProtectedDataAvailable: async () => true,
  compressText: async (t) => new TextEncoder().encode(t),
  decompressText: async (d) => new TextDecoder().decode(d),
  addListener: () => ({ remove() {} }),
};
const loose = (o) =>
  new Proxy(o, { get: (t, k) => (k in t ? t[k] : k === "then" ? undefined : () => undefined) });
const modules = { T3NativeControls: controls };
export const requireOptionalNativeModule = (n) => modules[n] ?? null,
  requireNativeModule = (n) => loose(modules[n] ?? {});
/** T3NativeControls' observer: the safe area and bars of the column it lies in. */
function LayoutMetrics({ onMetricsChange, style }) {
  const ref = useRef(null);
  const pose = usePose();
  const { line } = useContext(Chrome);
  const live = useRef(onMetricsChange);
  live.current = onMetricsChange;
  const sent = useRef("");
  useLayoutEffect(() => {
    const el = ref.current;
    const go = () => {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) return;
      const e = {
        width: Math.round(r.width),
        height: Math.round(r.height),
        ...(pose.duo ? { hasHinge: true } : {}),
        horizontalSizeClass: pose.w >= 600 ? "regular" : "compact",
        verticalBarEdge: pose.edge,
        safeArea: covered(r, line),
        reservedRegions:
          pose.duo && pose.w >= 600 && pose.h > pose.w
            ? [
                {
                  kind: "occlusion",
                  x: 535,
                  y: 0,
                  width: 134,
                  height: 82,
                },
              ]
            : [],
        ...(pose.duo ? { bottomBarInset: 24 } : {}),
      };
      const s = JSON.stringify(e);
      if (s === sent.current) return;
      sent.current = s;
      live.current?.({ nativeEvent: e });
    };
    go();
    const o = new ResizeObserver(go);
    o.observe(el);
    return () => o.disconnect();
  }, [pose, line]);
  return <View ref={ref} pointerEvents="none" style={style} />;
}
/** T3ComposerEditor: a plain text box that speaks the native editor's events. */
function Composer(p) {
  useColorScheme();
  const doc = JSON.parse(p.controlledDocumentJson);
  const ref = useRef(null);
  const [text, setText] = useState(doc.value);
  const count = useRef(0);
  useEffect(() => {
    if (!doc.isNativeEcho && doc.value !== text) setText(doc.value);
  }, [p.controlledDocumentJson]);
  const event = (value) => {
    const el = ref.current;
    return {
      nativeEvent: {
        value,
        selection: {
          start: el?.selectionStart ?? value.length,
          end: el?.selectionEnd ?? value.length,
        },
        eventCount: count.current,
        resetGeneration: doc.resetGeneration,
      },
    };
  };
  useImperativeHandle(p.ref, () => ({
    focus: async () => ref.current?.focus(),
    blur: async () => ref.current?.blur(),
    setSelection: async (a, b) => ref.current?.setSelectionRange(a, b),
    readState: async () => ({
      ...event(ref.current?.value ?? "").nativeEvent,
      pasteEventCount: 0,
    }),
  }));
  useLayoutEffect(() => {
    const el = ref.current;
    const go = () => {
      const was = el.style.height;
      el.style.height = "0";
      const height = el.scrollHeight;
      el.style.height = was;
      const pen = document.createElement("canvas").getContext("2d");
      pen.font = getComputedStyle(el).font;
      const width = Math.ceil(
        Math.max(0, ...el.value.split("\n").map((line) => pen.measureText(line).width)),
      );
      p.onComposerContentSizeChange?.({
        nativeEvent: {
          width,
          height: height - 2 * p.contentInsetVertical,
        },
      });
    };
    go();
    const o = new ResizeObserver(go);
    o.observe(el.parentElement);
    return () => o.disconnect();
  }, [text]);
  return (
    <View style={p.style}>
      <textarea
        ref={ref}
        aria-label="Message"
        data-testid="composer"
        value={text}
        readOnly={p.readOnly || !p.editable}
        placeholder={p.placeholder}
        onChange={(e) => {
          setText(e.target.value);
          count.current++;
          p.onComposerChange(event(e.target.value));
        }}
        onFocus={() => p.onComposerFocus?.()}
        onBlur={() => p.onComposerBlur?.()}
        style={{
          position: "absolute",
          inset: 0,
          width: "100%",
          height: "100%",
          border: 0,
          outline: 0,
          resize: "none",
          background: "transparent",
          color: ink(),
          padding: `${p.contentInsetVertical}px 0`,
          boxSizing: "border-box",
          font: `${p.fontSize}px/${p.lineHeight}px ${JSON.stringify(p.fontFamily)}, sans-serif`,
        }}
      />
    </View>
  );
}
const views = {
  "T3NativeControls:LayoutMetrics": LayoutMetrics,
  T3ComposerEditor: Composer,
  T3KeyboardCommands: ({ children, style }) => <View style={style}>{children}</View>,
};
const seen = new Set();
export const requireNativeView = (n, v) => {
  const key = v ? `${n}:${v}` : n;
  return (
    views[key] ??
    (({ children, style }) => {
      useEffect(() => {
        if (!children && !seen.has(key)) {
          seen.add(key);
          console.info("[phone] not drawn here: native view " + key);
        }
      }, []);
      return <View style={style}>{children}</View>;
    })
  );
};
export const registerRootComponent = (C) =>
  createRoot(document.getElementById("root")).render(<C />);
const f = (...a) => globalThis.fetch(...a);
export { f as fetch };
/** One object per mount, as the phone makes it; nothing here has to be released. */
export const useReleasingSharedObjectWithLifecycle = ({ factory }) => useState(factory)[0];
export const useEvent = (_o, _n, v) => v ?? null,
  useEventListener = () => {},
  isRunningInExpoGo = () => false,
  reloadAppAsync = async () => {};
const Native = class {
  release() {}
};
export { Native as NativeModule, Native as SharedObject };
export class EventEmitter {
  addListener() {
    return { remove() {} };
  }
}
