import { findPassage } from "@t3tools/shared/messageSubject";
import {
  createRef,
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  useImperativeHandle,
} from "react";
import { createRoot } from "react-dom/client";
import { colorScheme, onColorScheme } from "../native/color-scheme";
import { hosts, Insets } from "./navigation";
import { Overlays } from "./overlays";
import { controls } from "./controls";
export { ViewControllerContext, useRootContext } from "./navigation";
export { ViewController } from "./controllers";
export { ListDataSource } from "phone-list";
export class Window {
  constructor(scene, controller) {
    this.controller = controller;
    scene.windows.push(this);
  }
  makeKeyAndVisible() {}
}
export const Application = {
  supportsShadows: true,
  registerRoot(makeWindow) {
    const { controller } = makeWindow({ windows: [] });
    createRoot(document.getElementById("root"), { onCaughtError: console.error }).render(
      <>
        {controller.content}
        <Overlays />
      </>,
    );
  },
};
export const Appearance = {
  getColorScheme: colorScheme,
  setColorScheme() {},
  addOnColorSchemeChangedListener(fn) {
    return { remove: onColorScheme(fn) };
  },
};
export const viewPropsSetters = {};
export const AnimationCurve = {};
export const GestureRecognizerState = { Began: 1, Changed: 2, Ended: 3, Cancelled: 4, Failed: 5 };
export function TapGestureRecognizer() {}
export class PanGestureRecognizer {
  state = 0;
  by = { x: 0, y: 0 };
  speed = { x: 0, y: 0 };
  translation = () => this.by;
  velocity = () => this.speed;
}
/** How far a finger goes before iOS takes it for a drag. Chrome scrolls only after more than that. */
const DRAG_BEGINS = 10;
/** The pans on `p`. As on the phone, whatever lies deeper and scrolls that way gets the finger first. */
function usePans(ref, handle, p) {
  const pans = p.gestureRecognizers?.filter((g) => g instanceof PanGestureRecognizer);
  const latest = useRef(pans);
  useLayoutEffect(() => {
    latest.current = pans;
  });
  const has = !!pans?.some((pan) => pan.gestureRecognizerShouldBegin);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!has || !element) return;
    element.style.touchAction = "pan-y";
    let touch;
    const scrolls = (from) => {
      for (let each = from; each && each !== element; each = each.parentElement)
        if (
          each.scrollWidth > each.clientWidth + 1 &&
          /auto|scroll/.test(getComputedStyle(each).overflowX)
        )
          return true;
      return false;
    };
    const down = (e) => {
      if (e.pointerType !== "touch" || !e.isPrimary) return;
      touch = { x: e.clientX, y: e.clientY, target: e.target, steps: [e] };
    };
    const move = (e) => {
      if (!touch || touch.lost) return;
      const by = { x: e.clientX - touch.x, y: e.clientY - touch.y };
      touch.steps = [...touch.steps.filter((step) => e.timeStamp - step.timeStamp < 100), e];
      const [first] = touch.steps;
      const seconds = Math.max(1, e.timeStamp - first.timeStamp) / 1000;
      const speed = {
        x: (e.clientX - first.clientX) / seconds,
        y: (e.clientY - first.clientY) / seconds,
      };
      if (!touch.pan) {
        if (Math.hypot(by.x, by.y) < DRAG_BEGINS) return;
        const sideways = Math.abs(by.x) > Math.abs(by.y);
        const pan = (latest.current ?? []).find((each) => {
          Object.assign(each, { by, speed });
          return each.gestureRecognizerShouldBegin?.(each, handle) ?? true;
        });
        // `taken` is set by a view further in, which hears of the finger first.
        if (e.taken || (sideways && scrolls(touch.target)) || !pan) return void (touch.lost = true);
        touch.pan = pan;
        pan.state = GestureRecognizerState.Began;
        element.setPointerCapture(e.pointerId);
      } else touch.pan.state = GestureRecognizerState.Changed;
      e.taken = true;
      Object.assign(touch.pan, { by, speed });
      touch.pan.onPan?.(touch.pan, handle);
    };
    const end = (state) => (e) => {
      if (touch?.pan) {
        // A finger that rests before it lets go has no speed left.
        if (e.timeStamp - touch.steps.at(-1).timeStamp > 50) touch.pan.speed = { x: 0, y: 0 };
        touch.pan.state = state;
        touch.pan.onPan?.(touch.pan, handle);
      }
      touch = undefined;
    };
    const handlers = {
      pointerdown: down,
      pointermove: move,
      pointerup: end(GestureRecognizerState.Ended),
      pointercancel: end(GestureRecognizerState.Cancelled),
    };
    for (const [name, fn] of Object.entries(handlers)) element.addEventListener(name, fn);
    return () => {
      for (const [name, fn] of Object.entries(handlers)) element.removeEventListener(name, fn);
    };
  }, [has, ref, handle]);
}
export function LongPressGestureRecognizer() {}
/** Draws what `load` hands over, bytes or an address, and measures it like the phone does. */
export class ImageLoader {
  constructor(load) {
    this.load = load;
  }
  async read() {
    const loaded = await this.load();
    if (typeof loaded === "string") return loaded;
    const start = new TextDecoder().decode(new Uint8Array(loaded).slice(0, 256));
    const type = start.includes("<svg") ? "image/svg+xml" : "";
    return URL.createObjectURL(new Blob([loaded], { type }));
  }
  loadImage() {
    return (this.loading ??= this.read().then(async (uri) => {
      const image = new globalThis.Image();
      image.src = uri;
      await image.decode();
      return { uri, width: image.naturalWidth, height: image.naturalHeight };
    }));
  }
  dispose() {}
}
export const isLiquidGlassSupported = true;
export const setDefaultTextFonts = () => {};
export const renderRoot = (content, controller) => {
  controller.content = content;
};
export const processColor = (c) =>
  typeof c === "number" ? "#" + (c >>> 0).toString(16).padStart(8, "0") : c;
export function css({ layout = {}, style = {}, isUserInteractionEnabled }) {
  const {
    flex = 0,
    padding,
    paddingHorizontal = padding,
    paddingVertical = padding,
    margin,
    marginHorizontal = margin,
    marginVertical = margin,
    ...box
  } = layout;
  const {
    background,
    cornerRadius,
    borderColor,
    opacity,
    rotate,
    scale,
    scaleX = scale,
    scaleY = scale,
    translateX,
    translateY,
    boxShadow,
  } = style;
  return {
    flexGrow: Math.max(0, flex),
    flexShrink: Math.max(0, -flex),
    flexBasis: flex > 0 ? 0 : "auto",
    paddingLeft: paddingHorizontal,
    paddingRight: paddingHorizontal,
    paddingTop: paddingVertical,
    paddingBottom: paddingVertical,
    marginLeft: marginHorizontal,
    marginRight: marginHorizontal,
    marginTop: marginVertical,
    marginBottom: marginVertical,
    ...box,
    borderStyle: layout.borderWidth ? "solid" : undefined,
    borderColor: processColor(borderColor),
    opacity,
    borderRadius: cornerRadius,
    background: background?.colors
      ? `linear-gradient(${background.colors.map(processColor).join(",")})`
      : processColor(background),
    pointerEvents: isUserInteractionEnabled === false ? "none" : undefined,
    rotate: rotate ? `${rotate}deg` : undefined,
    scale: scaleX != null || scaleY != null ? `${scaleX ?? 1} ${scaleY ?? 1}` : undefined,
    translate: translateX || translateY ? `${translateX ?? 0}px ${translateY ?? 0}px` : undefined,
    boxShadow: boxShadow
      ?.map(
        (s) =>
          `${s.offsetX}px ${s.offsetY}px ${s.blurRadius ?? 0}px ${s.spreadDistance ?? 0}px ${processColor(s.color)}`,
      )
      .join(","),
  };
}
/** How what moves right now gets there, and empty outside an animation. */
let spring = "";
const stillMotion = matchMedia("(prefers-reduced-motion: reduce)");
/** With `--build`, the members that this build lacks. Everything else counts as there, drawn here or not. */
const lacks = new Set(PHONE_LACKS.map((name) => name.split(".").at(-1)));
export function useHandle(ref, init) {
  const [[element, handle]] = useState(() => {
    const element = createRef();
    const frame = () => element.current?.getBoundingClientRect() ?? new DOMRect();
    const instance = new Proxy(
      {
        getFrame: frame,
        getFrameInWindow: frame,
        animate: (_duration, _curve, fn) => {
          fn();
          return { startAnimation() {}, stopAnimation() {} };
        },
        animateSpring: (seconds, _damping, fn) => ({
          startAnimation() {
            spring = stillMotion.matches ? "" : `${seconds}s cubic-bezier(0.2, 0.85, 0.3, 1)`;
            fn();
            spring = "";
          },
          stopAnimation() {},
        }),
        setTranslation: (x, y) => {
          element.current.style.transition = spring;
          element.current.style.translate = `${x}px ${y}px`;
        },
        setScale: (x, y) => {
          element.current.style.scale = `${x} ${y}`;
        },
        set opacity(n) {
          element.current.style.transition = spring;
          element.current.style.opacity = n;
        },
        close: () => {},
        setHidden: (hidden) => {
          element.current.style.visibility = hidden ? "hidden" : "";
        },
        setText: (text) => {
          element.current.value = text;
        },
        getText: () => element.current.value,
        focus: () => element.current.focus(),
        blur: () => element.current.blur(),
        setSelection: (a, b) => element.current.setSelectionRange(a, b),
        scrollTo: (x, y) => element.current.scrollTo(x, y),
      },
      {
        has: (_target, name) => !lacks.has(name),
        set(target, name, value) {
          if (!lacks.has(name)) target[name] = value;
          return true;
        },
        get(target, name) {
          if (lacks.has(name)) return undefined;
          if (typeof name === "string" && /^set(On|ItemProvider|ActionProvider)/.test(name))
            return (fn) => {
              target[name.slice(3)] = fn;
            };
          return target[name];
        },
      },
    );
    init?.(element, instance);
    for (const name of lacks) delete instance[name];
    return [element, instance];
  });
  useImperativeHandle(ref, () => handle, [handle]);
  return [element, handle];
}
function events(p, handle) {
  const gestures = p.gestureRecognizers?.filter((g) => g.isEnabled !== false);
  const tap = gestures?.find((g) => g.onTap);
  const hold = gestures?.find((g) => g.onLongPress && g.minimumPressDuration >= 0.5);
  return {
    onClick: tap
      ? (e) => {
          e.stopPropagation();
          tap.onTap(tap, handle);
        }
      : undefined,
    onContextMenu: hold
      ? (e) => {
          e.stopPropagation();
          e.preventDefault();
          hold.state = GestureRecognizerState.Began;
          hold.onLongPress(hold, handle);
        }
      : undefined,
  };
}
export function View(p) {
  const [ref, handle] = useHandle(p.ref);
  usePans(ref, handle, p);
  return (
    <div
      ref={ref}
      className={"box " + (p.anchorsToEnd ? "end" : (p.className ?? ""))}
      style={css(p)}
      {...events(p, handle)}
    >
      {p.children}
    </div>
  );
}
export function Text(p) {
  const [ref, handle] = useHandle(p.ref);
  const lines = p.numberOfLines;
  return (
    <span
      ref={ref}
      {...events(p, handle)}
      style={{
        // As on the phone, later views cover earlier ones, never the other way round.
        position: "relative",
        ...css(p),
        color: processColor(p.color),
        fontSize: p.fontSize,
        fontWeight: { regular: 400, medium: 500, semibold: 600, bold: 700 }[p.fontWeight],
        lineHeight: p.lineHeight ? p.lineHeight + "px" : undefined,
        textAlign: p.textAlign,
        display: lines > 1 ? "-webkit-box" : "block",
        WebkitBoxOrient: "vertical",
        WebkitLineClamp: lines || undefined,
        whiteSpace: lines === 1 ? "nowrap" : "pre-wrap",
        textOverflow: "ellipsis",
        overflow: "hidden",
        overflowWrap: "anywhere",
        pointerEvents: p.gestureRecognizers || p.color === "#00000000" ? "auto" : "none",
      }}
    >
      {p.text ?? p.children}
    </span>
  );
}
export function TextInput(p) {
  const [ref] = useHandle(p.ref);
  const Input = p.multiline ? "textarea" : "input";
  const change = (el) => ({
    text: el.value,
    selectedTextRange: { start: el.selectionStart, end: el.selectionEnd },
  });
  return (
    <Input
      ref={ref}
      style={{ ...css(p), color: processColor(p.color), fontSize: p.fontSize }}
      placeholder={p.placeholder}
      defaultValue={p.defaultValue}
      onChange={(e) => p.onTextChanged?.(change(e.target))}
      onSelect={(e) => p.onSelectionChanged?.(change(e.target))}
    />
  );
}
export const LiquidGlassView = (p) => <View {...p} className="glass" />;
export const MaskedView = View;
export function Image(p) {
  if (p.image?.loadImage) return <LoadedImage {...p} />;
  return <Picture {...p} src={p.source?.uri ?? p.image?.uri ?? p.source ?? p.image} />;
}
function Picture({ src, ref, ...p }) {
  const tint = processColor(p.style?.tintColor);
  return typeof src === "string" ? (
    tint ? (
      <div
        ref={ref}
        style={{ ...css(p), mask: `url("${src}") center/contain no-repeat`, background: tint }}
      />
    ) : (
      <img
        alt=""
        style={{ ...css(p), objectFit: p.resizeMode === "cover" ? "cover" : "contain" }}
        src={src}
      />
    )
  ) : (
    <View {...p} />
  );
}
function LoadedImage({ image: loader, ...p }) {
  const [ref] = useHandle(p.ref);
  const [uri, setUri] = useState();
  useLayoutEffect(() => {
    loader.loadImage().then(
      (image) => setUri(image.uri ?? image),
      (error) => console.error("picture not drawn", error),
    );
  }, [loader]);
  const tint = processColor(p.style?.tintColor);
  if (tint && uri) return <Picture {...p} ref={ref} src={uri} />;
  const objectFit = p.resizeMode === "cover" ? "cover" : "contain";
  return <img ref={ref} alt="" style={{ ...css(p), objectFit }} src={uri} />;
}
export const ScrollViewContent = View;
const ScrollContext = createContext(false);
export function ScrollView(p) {
  const [ownRef, handle] = useHandle(p.ref);
  const ref = p.listRef ?? ownRef;
  usePans(ref, handle, p);
  const safe = useContext(Insets);
  const nested = useContext(ScrollContext);
  const adjust = !nested && p.contentInsetAdjustmentBehavior !== "never";
  const pad = p.contentPadding;
  // HybridKeyboardInsetView adds the part covered by the composer beyond the bottom safe area.
  const scroller = p.listRef ?? ref;
  useLayoutEffect(() => {
    const list = scroller.current;
    const container = list.parentElement;
    const composer = container.lastElementChild;
    if (!container.classList.contains("end") || !composer || composer === list) return;
    let atEnd = true;
    const remember = () => {
      atEnd = list.scrollTop + list.clientHeight >= list.scrollHeight - 2;
    };
    const update = () => {
      const overlap = Math.max(
        0,
        list.getBoundingClientRect().bottom - composer.getBoundingClientRect().top,
      );
      list.style.setProperty("--composer-overlap", overlap + "px");
      if (atEnd) list.scrollTop = list.scrollHeight;
    };
    const observer = new ResizeObserver(update);
    observer.observe(list);
    observer.observe(composer);
    list.addEventListener("scroll", remember);
    return () => {
      observer.disconnect();
      list.removeEventListener("scroll", remember);
    };
  }, [scroller]);
  return (
    <div
      ref={scroller}
      className="box scroller"
      style={{
        ...css({ ...p, layout: { flex: 1, ...p.layout } }),
        overflow: "auto",
        touchAction: p.horizontal ? undefined : "pan-y",
        paddingTop: (adjust ? safe.top : 0) + (pad?.top ?? 0),
        paddingBottom: `calc(max(${adjust ? safe.bottom : 0}px, ${nested ? "0px" : "var(--composer-overlap, 0px)"}) + ${pad?.bottom ?? 0}px)`,
        paddingLeft: pad?.left,
        paddingRight: pad?.right,
        flexDirection: p.horizontal ? "row" : "column",
      }}
      onScroll={(e) =>
        p.onScroll?.({
          contentOffset: { x: e.currentTarget.scrollLeft, y: e.currentTarget.scrollTop },
        })
      }
    >
      <ScrollContext.Provider value={true}>{p.children}</ScrollContext.Provider>
    </div>
  );
}
export function List({ dataSource, renderers, anchorItem, jumpTo, onViewportChange, ...p }) {
  const { entries } = useSyncExternalStore(
    (fn) => dataSource.subscribe(fn),
    () => dataSource.getSnapshot(),
  );
  const listRef = useRef(null);
  const state = useRef({ pinned: undefined, id: undefined, held: null, dragging: false });
  const listener = useRef(null);
  useLayoutEffect(() => {
    listener.current = onViewportChange;
  });
  const insets = useContext(Insets);
  const alignment = anchorItem?.alignment ?? 0;
  useLayoutEffect(() => {
    const list = listRef.current;
    const s = state.current;
    const chat = list.parentElement?.classList.contains("end");
    s.pinned ??= chat;
    if (s.id !== jumpTo?.id) {
      s.id = jumpTo?.id;
      s.held = jumpTo;
      s.landed = false;
      if (jumpTo) s.pinned = !!jumpTo.end;
    }
    if (s.anchor !== anchorItem?.key) {
      s.anchor = anchorItem?.key;
      if (s.anchor) s.pinned = false;
    }
    function report(phase, jumpId) {
      if (!listener.current || !list.isConnected || !list.clientHeight) return;
      const height = list.clientHeight;
      const top = list.scrollTop + insets.top;
      const bottom =
        list.scrollTop +
        height -
        Math.max(
          insets.bottom,
          parseFloat(getComputedStyle(list).getPropertyValue("--composer-overlap")) || 0,
        );
      const origin = list.getBoundingClientRect().top - list.scrollTop;
      const rows = entries.flatMap(({ item }, index) => {
        const frame = list.children[index].getBoundingClientRect();
        const y = frame.top - origin;
        return y < bottom && y + frame.height > top
          ? [{ key: item.key, index, y, height: frame.height }]
          : [];
      });
      listener.current({
        rows,
        top,
        bottom,
        height,
        count: entries.length,
        contentHeight: list.scrollHeight,
        phase,
        jumpId,
        pinned: s.pinned,
        keyboardVisible: false,
      });
    }
    function passageOffset(row, passage) {
      if (!passage) return 0;
      const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const hit = findPassage(node.data, passage);
        if (!hit) continue;
        const range = document.createRange();
        range.setStart(node, hit.start);
        range.setEnd(node, hit.end);
        if (!s.landed) {
          const highlight = new Highlight(range);
          CSS.highlights.set("chat-passage", highlight);
          setTimeout(() => {
            if (CSS.highlights.get("chat-passage") === highlight)
              CSS.highlights.delete("chat-passage");
          }, 4000);
        }
        return range.getBoundingClientRect().top - row.getBoundingClientRect().top;
      }
      return 0;
    }
    function place() {
      if (!list.clientHeight || !entries.length) return;
      // A chat shorter than the screen rests on the composer.
      if (chat) list.firstElementChild.style.marginTop = "auto";
      const jump = s.held;
      const index = entries.findIndex(({ item }) => item.key === (jump?.key ?? s.anchor));
      const row = list.children[index];
      let landed;
      if (s.pinned) list.scrollTop = list.scrollHeight;
      if (row && !jump?.end) {
        const offset =
          row.getBoundingClientRect().top -
          list.getBoundingClientRect().top -
          insets.top +
          passageOffset(row, jump?.passage);
        const target = Math.max(
          0,
          Math.min(
            list.scrollHeight - list.clientHeight,
            list.scrollTop +
              offset +
              (jump
                ? jump.offset
                : -alignment * (list.clientHeight - insets.top - insets.bottom - row.offsetHeight)),
          ),
        );
        if (jump?.animated && !s.landed && Math.abs(target - list.scrollTop) > 1) {
          list.scrollTo({ top: target, behavior: "smooth" });
          return;
        }
        list.scrollTop = target;
      }
      if (jump && (row || jump.end) && !s.landed) {
        landed = jump.id;
        s.landed = true;
        if (!jump.hold) s.held = null;
      }
      report("layout", landed);
    }
    function drag() {
      if (s.dragging) return;
      s.held = null;
      s.anchor = null;
      s.dragging = true;
      report("drag");
    }
    function scroll() {
      if (s.dragging) s.pinned = chat && list.scrollTop + list.clientHeight >= list.scrollHeight;
      report("scroll");
    }
    function idle() {
      if (s.dragging) {
        s.dragging = false;
        report("release");
        report("idle");
      } else if (s.held?.animated) place();
    }
    function touch() {
      report("touch");
    }
    const handlers = {
      scroll,
      scrollend: idle,
      wheel: drag,
      pointerdown: touch,
      touchmove: drag,
      touchend: idle,
    };
    for (const [event, fn] of Object.entries(handlers)) list.addEventListener(event, fn);
    const observer = new ResizeObserver(place);
    observer.observe(list);
    for (const row of list.children) observer.observe(row);
    place();
    return () => {
      observer.disconnect();
      for (const [event, fn] of Object.entries(handlers)) list.removeEventListener(event, fn);
    };
  }, [entries, anchorItem?.key, alignment, jumpTo, insets]);
  return (
    <ScrollView {...p} listRef={listRef}>
      {entries.map(({ id, item }, index) => (
        <div key={id} className="box" style={{ width: item.width, height: item.height }}>
          {renderers[item.type]({ item, index })}
        </div>
      ))}
    </ScrollView>
  );
}
export function registerView(name) {
  return (
    hosts[name] ??
    controls[name] ??
    ((p) => (
      <View {...p}>
        <span>{name}</span>
        {p.children}
      </View>
    ))
  );
}
