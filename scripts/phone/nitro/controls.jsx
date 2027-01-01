import { marked } from "phone-markdown";
import purify from "dompurify";
import { createPortal } from "react-dom";
import lockupDark from "../../../assets/r3code/nitro/lockup-dark.svg";
import lockupLight from "../../../assets/r3code/nitro/lockup-light.svg";
import { useColorScheme } from "../native/color-scheme";
import { menu, SymbolIcon } from "./overlays";
import { useContext, useState, useLayoutEffect, useRef } from "react";
import { Bar } from "./navigation";
import { View, useHandle, css } from "./renderer";
/** Between two steps, all four show; Core Animation moves them on the phone. */
function WorkingDots(p) {
  return (
    <div style={{ ...css(p), display: "flex", gap: 4, alignItems: "center" }}>
      {["first", "second", "third", "fourth"].map((dot) => (
        <i
          key={dot}
          style={{
            width: 4,
            height: 4,
            borderRadius: 2,
            background: p.color,
            opacity: dot === "first" ? 1 : 0.45,
          }}
        />
      ))}
    </div>
  );
}
/** Selectable colored text that scrolls by itself and stays at its end while more comes. */
function OutputText(p) {
  const [ref] = useHandle(p.ref);
  const isAtEnd = useRef(true);
  useLayoutEffect(() => {
    if (p.followsEnd && isAtEnd.current) ref.current.scrollTop = ref.current.scrollHeight;
  });
  return (
    <div
      ref={ref}
      onScroll={({ target }) => {
        isAtEnd.current = target.scrollHeight - target.scrollTop - target.clientHeight <= 8;
      }}
      style={{
        ...css(p),
        maxHeight: p.maxHeight,
        overflow: "auto",
        color: p.color,
        font: `${p.fontSize ?? 12}px/${p.lineHeight ?? 18}px ui-monospace, monospace`,
        whiteSpace: p.wraps === false ? "pre" : "pre-wrap",
        flexShrink: p.wraps === false ? 0 : undefined,
        pointerEvents: p.isInteractive === false ? "none" : undefined,
        overflowWrap: "anywhere",
      }}
    >
      {JSON.parse(p.spansJson).map(({ text, style, gap }, index) => (
        // Rebuilt from scratch on every change, and never reordered.
        // oxlint-disable-next-line react/no-array-index-key
        <span key={index} style={style ?? undefined}>
          {gap ? <i style={{ display: "block", height: gap }} /> : null}
          {text}
        </span>
      ))}
    </div>
  );
}
function NavigationBar(p) {
  const bar = useContext(Bar);
  const [, h] = useHandle(p.ref, (_ref, handle) => {
    handle.setSearchText = (value) => handle.OnSearchTextChanged?.(value);
  });
  const [searching, search] = useState(false);
  const showSearch = (active) => {
    search(active);
    h.OnSearchActiveChanged?.(active);
  };
  const actions = p.actions ?? [];
  const plain = p.menuItems.filter((item) => !item.id.startsWith("__menu__:"));
  const title = p.statusTitle || p.leadingTitle;
  const lockup = useColorScheme() === "dark" ? lockupDark : lockupLight;
  return (
    bar &&
    createPortal(
      searching ? (
        <>
          <input
            autoFocus
            placeholder={p.searchPlaceholder}
            onChange={(e) => h.OnSearchTextChanged?.(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") h.OnSearchSubmitted?.(e.target.value);
            }}
          />
          <button
            aria-label="Cancel"
            onClick={() => {
              showSearch(false);
              h.OnSearchTextChanged?.("");
            }}
          >
            ×
          </button>
        </>
      ) : (
        <>
          {title && (
            <div
              className="heading"
              onClick={() =>
                p.statusTitle
                  ? h.OnStatusTitlePressed?.()
                  : menu(p.titleMenu, title, h.OnTitleMenuSelected)
              }
            >
              <strong>
                {p.leadingTitleBrand ? <img alt={title} src={lockup.uri} /> : title}
                {p.titleMenu?.length ? " ⌄" : ""}
              </strong>
              {p.leadingSubtitle && <small>{p.leadingSubtitle}</small>}
            </div>
          )}
          {p.searchPlaceholder && (
            <button aria-label="Search" onClick={() => showSearch(true)}>
              <SymbolIcon name="magnifyingglass" />
            </button>
          )}
          {!!p.filters.length && (
            <button aria-label="Filters" onClick={() => menu(p.filters, "", h.OnFilterSelected)}>
              <SymbolIcon name="line.3.horizontal.decrease" />
            </button>
          )}
          {actions.map((action) => (
            <button
              key={action.id}
              aria-label={action.title}
              onClick={() => {
                if (!action.id.startsWith("__menu__:")) return h.OnActionSelected?.(action.id);
                const items = p.menuItems
                  .filter((item) => item.id.startsWith(action.id + ":"))
                  .map((item) => ({ ...item, id: item.id.slice(action.id.length + 1) }));
                menu(items, action.title, h.OnActionSelected);
              }}
            >
              <SymbolIcon name={action.systemImage} />
            </button>
          ))}
          {plain.length > 0 && (
            <button
              aria-label={p.menuTitle ?? "More"}
              onClick={() => menu(plain, p.menuTitle, h.OnActionSelected)}
            >
              <SymbolIcon name="ellipsis" />
            </button>
          )}
        </>
      ),
      bar,
    )
  );
}
function MenuView(p) {
  const [ref, h] = useHandle(p.ref);
  const open = (e) => {
    e.preventDefault();
    e.stopPropagation();
    menu(
      h.ItemProvider?.() ?? p.items ?? p.accessibilityMenu,
      p.menuTitle,
      h.OnSelect ?? h.OnAccessibilityAction,
    );
  };
  return (
    <div
      className="box"
      style={css(p)}
      ref={ref}
      aria-label={p.accessibilityTitle}
      onClick={
        p.overlay
          ? (e) => {
              if (!p.opensOnLongPress) return open(e);
              e.stopPropagation();
              h.OnPress?.();
            }
          : undefined
      }
      onContextMenu={open}
    >
      {p.children}
    </div>
  );
}
/** Pressed for a moment or right-clicked, it is held, as under a finger. It does not scroll the list. */
function HoldDrag(p) {
  const press = useRef({});
  const [ref, h] = useHandle(p.ref, (_ref, handle) => {
    handle.setRoom = (above, below) => {
      press.current.room = { above, below };
    };
    handle.tick = () => {};
  });
  const start = (e) => {
    press.current.from = e.clientY;
    press.current.isHeld = true;
    h.OnStart?.(e.clientY - ref.current.getBoundingClientRect().top);
  };
  const end = (cancelled) => {
    clearTimeout(press.current.timer);
    if (!press.current.isHeld) return;
    press.current.isHeld = false;
    press.current.wasHeld = true;
    h.OnEnd?.(cancelled);
  };
  return (
    <div
      className="box"
      style={css(p)}
      ref={ref}
      onPointerDown={(e) => {
        press.current.wasHeld = false;
        if (!p.canHold || e.button !== 0) return;
        const { clientY, pointerId, currentTarget } = e;
        press.current.timer = setTimeout(() => {
          currentTarget.setPointerCapture(pointerId);
          start({ clientY });
        }, 350);
      }}
      onPointerMove={(e) => {
        if (!press.current.isHeld) return;
        const { above, below } = press.current.room;
        h.OnMove?.(Math.max(-above, Math.min(below, e.clientY - press.current.from)));
      }}
      onPointerUp={() => end(false)}
      onPointerCancel={() => end(true)}
      onClickCapture={(e) => {
        if (press.current.wasHeld) e.stopPropagation();
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!p.canHold) return;
        start(e);
        end(false);
      }}
    >
      {p.children}
    </div>
  );
}
function Switch(p) {
  const [ref, h] = useHandle(p.ref);
  return (
    <button
      ref={ref}
      role="switch"
      aria-checked={p.value}
      aria-label={p.accessibilityTitle}
      disabled={p.disabled}
      style={{
        ...css(p),
        background: p.value ? p.trackColor : p.offTrackColor,
        borderRadius: 20,
        padding: 3,
      }}
      onClick={(e) => {
        e.stopPropagation();
        h.OnChange?.(!p.value);
      }}
    >
      <div
        style={{
          height: "100%",
          aspectRatio: 1,
          borderRadius: 18,
          background: p.value ? p.thumbColor : p.offThumbColor,
          marginLeft: p.value ? "auto" : 0,
        }}
      />
    </button>
  );
}
function Segments(p) {
  const [ref, h] = useHandle(p.ref);
  return (
    <div
      ref={ref}
      className="segments"
      style={{ ...css(p), background: p.trackColor, fontSize: p.fontSize }}
    >
      {p.labels.map((label, index) => (
        <button
          key={label}
          style={{
            background: p.selectedIndex === index ? p.selectedColor : undefined,
            color: p.selectedIndex === index ? p.textColor : p.mutedColor,
          }}
          onClick={() => h.OnSelectionChange?.(index)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
function SecureField(p) {
  const [ref, h] = useHandle(p.ref);
  return (
    <input
      ref={ref}
      type={p.revealed ? "text" : "password"}
      disabled={!p.editable}
      style={{ ...css(p), color: p.textColor }}
      placeholder={p.placeholder}
      onChange={(e) => h.OnChange?.(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") h.OnSubmit?.(e.target.value);
      }}
    />
  );
}
function Composer(p) {
  const [ref, h] = useHandle(p.ref, (ref, h) => {
    const node = () => ref.current;
    h.focusEditor = h.focus;
    h.blurEditor = h.blur;
    h.setDocument = ({ text, selectionStart, selectionEnd, documentId }) => {
      node().value = text;
      node().setSelectionRange(selectionStart, selectionEnd);
      h.id = documentId;
    };
    h.readDocument = () => ({
      text: node().value,
      selectionStart: node().selectionStart,
      selectionEnd: node().selectionEnd,
      documentId: h.id ?? 0,
    });
    h.setChips = () => {};
    h.measurePlaceholder = (_placeholder, _hint, width) => ({
      width,
      height: p.lineHeight + 2 * p.contentInsetVertical,
    });
  });
  useLayoutEffect(() => {
    const editor = ref.current;
    const measure = () => {
      if (!editor.clientWidth) return;
      const size = editor.style.height;
      editor.style.height = "0";
      const height = editor.scrollHeight - 2 * p.contentInsetVertical;
      editor.style.height = size;
      const context = document.createElement("canvas").getContext("2d");
      context.font = getComputedStyle(editor).font;
      const width = context.measureText(editor.value).width;
      h.OnContentSizeChange?.(width, height, editor.clientWidth);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(editor);
    editor.addEventListener("input", measure);
    return () => {
      observer.disconnect();
      editor.removeEventListener("input", measure);
    };
  }, [ref, h, p.contentInsetVertical]);
  return (
    <textarea
      data-testid="composer"
      placeholder={p.placeholder}
      ref={ref}
      style={{
        ...css(p),
        color: p.textColor,
        fontSize: p.fontSize,
        lineHeight: p.lineHeight + "px",
        paddingBlock: p.contentInsetVertical,
      }}
      onKeyDown={(e) => {
        if (
          e.key === "Enter" &&
          !e.shiftKey &&
          (p.enterBehavior === "send" || e.metaKey || e.ctrlKey)
        ) {
          e.preventDefault();
          h.OnSubmit?.(e.altKey);
        }
      }}
      onChange={() => h.OnChange?.(h.readDocument())}
      onSelect={() => h.OnSelectionChange?.(h.readDocument())}
      onFocus={() => h.OnFocusChange?.(true)}
      onBlur={() => h.OnFocusChange?.(false)}
    />
  );
}
function HoldSlide(p) {
  const [ref, h] = useHandle(p.ref, (_ref, h) => {
    h.tick = () => {};
  });
  const down = (e) => {
    if (!p.canHold) return;
    e.preventDefault();
    const { clientX, clientY } = e;
    let isHeld = false;
    const timer = setTimeout(() => {
      isHeld = true;
      h.OnStart?.(clientX, clientY);
    }, 260);
    const move = (e) => isHeld && h.OnMove?.(e.clientX, e.clientY);
    const up = (e) => {
      clearTimeout(timer);
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", up);
      if (isHeld) h.OnEnd?.(e.clientX, e.clientY, false);
    };
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
  };
  return (
    <div className="box" ref={ref} style={css(p)} onPointerDown={down}>
      {p.children}
    </div>
  );
}
/** The shown text for reading aloud, and the place of each text node in it. */
function shownText(root) {
  const nodes = [];
  const blocks = [];
  let text = "";
  let last;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (!node.data.trim()) continue;
    const parent = node.parentElement.closest("p,li,pre,table,h1,h2,h3,h4,h5,h6") ?? root;
    if (parent !== last) {
      if (text) text += "\n";
      const kind = { PRE: "code", TABLE: "table" }[parent.tagName] ?? "text";
      blocks.push({ start: text.length, end: 0, kind });
      last = parent;
    }
    nodes.push({ node, start: text.length });
    text += node.data;
    blocks.at(-1).end = text.length;
  }
  return { text, blocks, nodes };
}
let tintCount = 0;
/** Tints ranges of the shown text, as the native view does. */
function readsAloud(element, handle) {
  const names = [];
  const sheet = new CSSStyleSheet();
  document.adoptedStyleSheets.push(sheet);
  Object.defineProperties(handle, {
    renderedText: {
      configurable: true,
      value: () => {
        const { text, blocks } = shownText(element.current);
        return JSON.stringify({ text, blocks });
      },
    },
    highlightsJson: {
      configurable: true,
      set(json) {
        for (const name of names.splice(0)) CSS.highlights.delete(name);
        const { nodes } = shownText(element.current);
        const rules = JSON.parse(json || "[]").map(({ start, end, color }) => {
          const name = `aloud-${tintCount++}`;
          const ranges = nodes
            .filter((one) => one.start < end && one.start + one.node.length > start)
            .map(({ node, start: at }) => {
              const range = new Range();
              range.setStart(node, Math.max(0, start - at));
              range.setEnd(node, Math.min(node.length, end - at));
              return range;
            });
          names.push(name);
          const highlight = new Highlight(...ranges);
          highlight.priority = names.length;
          CSS.highlights.set(name, highlight);
          return `::highlight(${name}) { background-color: ${color} }`;
        });
        sheet.replaceSync(rules.join("\n"));
      },
    },
  });
}
function Markdown(p) {
  const [ref, h] = useHandle(p.ref, readsAloud);
  const style = JSON.parse(p.styleJson || "{}");
  const page = purify.sanitize(marked.parse(p.markdown ?? "", { breaks: p.preserveSoftBreaks }), {
    FORBID_TAGS: ["img", "svg", "style"],
    FORBID_ATTR: ["style"],
    ALLOWED_URI_REGEXP: /^(?:https?|mailto|t3-[a-z]+):|^[^:]*(?::\d+)?$/i,
    RETURN_DOM: true,
  });
  const looks = JSON.parse(p.linksJson || "[]");
  for (const link of page.querySelectorAll("a[href]")) {
    const url = link.getAttribute("href");
    const look = looks.find((entry) => entry.url === url);
    link.removeAttribute("href");
    link.dataset.url = url;
    link.style.color = look?.color ?? style.linkColor;
    if (look?.pill) link.textContent = look.pill.label;
  }
  const html = page.innerHTML;
  return (
    <div
      className="markdown"
      ref={ref}
      style={{
        ...css(p),
        color: style.paragraphColor,
        fontSize: style.paragraphFontSize,
        lineHeight: style.paragraphLineHeight + "px",
        "--link": style.linkColor,
      }}
      onClick={(e) => {
        const link = e.target.closest("[data-url]");
        if (!link) return;
        e.stopPropagation();
        h.OnLinkPress?.(link.dataset.url);
      }}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
export const controls = {
  NavigationBarItems: NavigationBar,
  ComposerEditorView: Composer,
  T3MarkdownView: Markdown,
  HoldSlideView: HoldSlide,
  ContextMenuView: MenuView,
  HoldDragView: HoldDrag,
  KeyboardInsetView: View,
  SwipeActionsView: View,
  ShimmerView: View,
  MenuButton: (p) => <MenuView {...p} overlay />,
  SymbolIconView: (p) => (
    <View {...p}>
      <SymbolIcon {...p} />
    </View>
  ),
  WorkingDotsView: WorkingDots,
  OutputTextView: OutputText,
  ActivityIndicatorView: View,
  SwitchView: Switch,
  SecureTextFieldView: SecureField,
  SegmentedControlView: Segments,
};
