import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type NavigationSplit,
  type SplitView,
  SplitViewContext,
  useRoute,
} from "nitro-ui-navigation";
import {
  type Animator,
  GestureRecognizerState,
  PanGestureRecognizer,
  TapGestureRecognizer,
  useRootContext,
  View,
  type ViewRef,
} from "nitro-ui-renderer";

import { RestWhileHidden } from "../lib/RestWhileHidden.tsx";
import { useIOSChromePosture } from "../ui/chromePosture.ts";
import { useTheme } from "../ui/theme.ts";
import { dismissKeyboard } from "../ui/uikit.ts";
import { useViewControllerSize } from "./createSheetStackNavigator.tsx";
import {
  isSidebarDrag,
  type Movement,
  opensOnRelease,
  shownWhileDragged,
  sidebarWidth,
} from "./sidebarDrag.logic.ts";
import { SidebarDrawerContext, useSplitRole } from "./splitView.ts";

const FILL = { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 } as const;
/** Springs to its place without going past it. */
const SETTLE_SECONDS = 0.35;
/** By then iOS has brought its own sidebar in under this one. */
const HANDOVER_MS = 600;
/** The list is made once the chat has had time to open, so that the first drag finds it ready. */
const MAKE_AFTER_MS = 1500;
const DIM = 0.3;

/** How wide iOS last made the sidebar beside a chat, which follows the fold of the phone. */
let lastBeside: number | undefined;

/** Goes into the sidebar itself, to measure it. */
export function SidebarMeasure() {
  const split = useContext(SplitViewContext);
  const { width } = useViewControllerSize(useRootContext());
  const isBeside = split?.isCollapsed === false && split.displayMode === "sidebarBesideDetail";
  useLayoutEffect(() => {
    if (isBeside && width > 0) lastBeside = width;
  }, [isBeside, width]);
  return null;
}

interface DrawerViews {
  readonly root: ViewRef;
  readonly dim: ViewRef;
  readonly panel: ViewRef;
}

interface Drawer {
  /** Until the returned function is called, which is before the views are gone. */
  readonly attach: (views: DrawerViews) => () => void;
  /** Turning the phone closes it. An open one takes on the width that iOS gives its own. */
  readonly fit: (size: { readonly width: number; readonly dims: boolean }) => void;
  readonly isOpen: () => boolean;
  readonly grab: () => void;
  readonly drag: (by: number) => void;
  /** Opens or closes it, and says which. */
  readonly release: (speed: number) => boolean;
  /** As before the finger came. */
  readonly letBe: () => void;
  readonly close: () => void;
  /** Goes away at once, because iOS shows its own sidebar there. */
  readonly rest: () => void;
}

/** Moves the views straight from the finger: a render for every step would trail behind it. */
function createDrawer(onShown: (isShown: boolean) => void): Drawer {
  let views: DrawerViews | undefined;
  let size = { width: 0, dims: false };
  let shown = 0;
  let from = 0;
  let isVisible = false;
  let running: Animator | undefined;
  let resting: ReturnType<typeof setTimeout> | undefined;

  const place = () => {
    views?.panel.setTranslation(shown - size.width, 0, 0);
    if (views !== undefined) views.dim.opacity = size.dims ? (DIM * shown) / size.width : 0;
  };
  const show = (next: boolean) => {
    views?.root.setHidden(!next);
    if (isVisible === next) return;
    isVisible = next;
    onShown(next);
  };
  const stop = () => {
    clearTimeout(resting);
    running?.stopAnimation(true);
    running = undefined;
  };
  const rest = () => {
    stop();
    shown = 0;
    place();
    show(false);
  };
  const settle = (isOpen: boolean) => {
    stop();
    shown = isOpen ? size.width : 0;
    running = views?.root.animateSpring(SETTLE_SECONDS, 1, place);
    running?.startAnimation();
    if (!isOpen) resting = setTimeout(rest, SETTLE_SECONDS * 1000);
  };
  return {
    attach: (next) => {
      views = next;
      place();
      views.root.setHidden(!isVisible);
      return () => {
        stop();
        views = undefined;
      };
    },
    fit: (next) => {
      if (next.width === size.width && next.dims === size.dims) return;
      const staysOpen = isVisible && shown === size.width && next.dims === size.dims;
      size = next;
      if (!staysOpen) return rest();
      shown = size.width;
      place();
    },
    isOpen: () => isVisible && shown === size.width,
    grab: () => {
      // Caught on its way, it goes on from where the eye sees it.
      if (running !== undefined && views !== undefined) {
        const { x } = views.panel.getFrameInWindow();
        shown = shownWhileDragged(x - views.root.getFrameInWindow().x, size.width, size.width);
      }
      stop();
      from = shown;
      place();
      show(true);
    },
    drag: (by) => {
      shown = shownWhileDragged(from, by, size.width);
      place();
    },
    release: (speed) => {
      const isOpen = opensOnRelease(shown, speed, size.width);
      settle(isOpen);
      return isOpen;
    },
    letBe: () => settle(from > size.width / 2),
    close: () => {
      if (isVisible && shown > 0) settle(false);
    },
    rest,
  };
}

type Follow = NonNullable<PanGestureRecognizer["onPan"]>;
type Touched = Parameters<Follow>[1];

interface SidebarDrag {
  readonly begins: (by: Movement, routeKey: string) => boolean;
  readonly follow: Follow;
  readonly isOpen: () => boolean;
  readonly close: () => void;
}

/** Leads to the drawer of a split navigator, while it has one: a finger on a chat, and its buttons. */
export function createSidebarDrag() {
  let drawer: SidebarDrag | null = null;
  return {
    begins: (by: Movement, routeKey: string) => drawer?.begins(by, routeKey) ?? false,
    follow: ((pan, view) => drawer?.follow(pan, view)) satisfies Follow,
    isOpen: () => drawer?.isOpen() ?? false,
    close: () => drawer?.close(),
    connect: (next: SidebarDrag) => {
      drawer = next;
      return () => {
        drawer = null;
      };
    },
  };
}

/** Null in a split navigator whose sidebar no finger pulls in. */
export const SidebarDragContext = createContext<ReturnType<typeof createSidebarDrag> | null>(null);

/** In the first moment of a drag either can still be zero. */
function movementOf(pan: PanGestureRecognizer, view: Touched): Movement {
  const speed = pan.velocity(view);
  return speed.x === 0 && speed.y === 0 ? pan.translation(view) : speed;
}

function createPan(begins: (by: Movement) => boolean, follow: Follow) {
  const pan = new PanGestureRecognizer();
  pan.maximumNumberOfTouches = 1;
  pan.gestureRecognizerShouldBegin = (recognizer, view) => begins(movementOf(recognizer, view));
  pan.onPan = follow;
  return pan;
}

/**
 * Lets a finger pull the sidebar in from anywhere on the view that gets these. What scrolls
 * sideways in it, selected text and sliders lie deeper, so they get the finger first. Goes on the
 * messages and not on the text box, where a finger moves the cursor.
 */
export function useSidebarDrag(): PanGestureRecognizer[] | undefined {
  const drag = useContext(SidebarDragContext);
  const role = useSplitRole();
  const { key } = useRoute();
  return useMemo(
    () =>
      drag === null || role !== "detail"
        ? undefined
        : [createPan((by) => drag.begins(by, key), drag.follow)],
    [drag, role, key],
  );
}

/**
 * The sidebar as a finger pulls it in over the chat. iOS shows and hides its own in one go, so this
 * is a second one that moves along. Held upright it stays as the open sidebar, otherwise it covers
 * the one of iOS until that is in its place.
 */
export function SidebarDrawer(props: {
  readonly drag: ReturnType<typeof createSidebarDrag>;
  readonly split: NavigationSplit;
  readonly splitView: SplitView;
  /** The chat beside the sidebar. On what lies on top of it, a finger goes back instead. */
  readonly chatKey: string | null;
  readonly window: number;
  readonly children: ReactNode;
}) {
  const { drag, split, splitView, chatKey } = props;
  const theme = useTheme();
  const floats = useIOSChromePosture() === "duo-unfolded-portrait";
  const width = sidebarWidth({ floats, window: props.window, lastBeside });
  const isClosed = splitView.displayMode === "detailOnly";
  const canOpen = isClosed && chatKey !== null;
  const [isMade, setMade] = useState(false);
  const [isShown, setShown] = useState(false);
  const [drawer] = useState(() => createDrawer(setShown));
  const root = useRef<ViewRef>(null);
  const dim = useRef<ViewRef>(null);
  const panel = useRef<ViewRef>(null);

  useLayoutEffect(() => drawer.fit({ width, dims: floats }), [drawer, width, floats]);
  useLayoutEffect(() => {
    if (!isMade || root.current === null || dim.current === null || panel.current === null) return;
    return drawer.attach({ root: root.current, dim: dim.current, panel: panel.current });
  }, [drawer, isMade]);

  useEffect(() => {
    if (!canOpen || isMade) return;
    const timer = setTimeout(() => setMade(true), MAKE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [canOpen, isMade]);

  // Whatever opens from it takes its place, and so does the sidebar of iOS.
  const besideChat = useRef(chatKey);
  useEffect(() => {
    if (besideChat.current === chatKey) return;
    besideChat.current = chatKey;
    drawer.close();
  }, [drawer, chatKey]);
  useEffect(() => {
    if (isClosed) return;
    const timer = setTimeout(drawer.rest, HANDOVER_MS);
    return () => clearTimeout(timer);
  }, [drawer, isClosed]);

  const latestFloats = useRef(floats);
  const [follow] = useState((): Follow => (pan, view) => {
    switch (pan.state) {
      case GestureRecognizerState.Began:
        setMade(true);
        drawer.grab();
        drawer.drag(pan.translation(view).x);
        break;
      case GestureRecognizerState.Changed:
        drawer.drag(pan.translation(view).x);
        break;
      case GestureRecognizerState.Ended:
        if (drawer.release(pan.velocity(view).x)) {
          dismissKeyboard();
          if (!latestFloats.current) split.showSidebar();
        }
        break;
      case GestureRecognizerState.Cancelled:
      case GestureRecognizerState.Failed:
        drawer.letBe();
        break;
    }
  });
  useLayoutEffect(() => {
    latestFloats.current = floats;
    return drag.connect({
      begins: (by, routeKey) => canOpen && routeKey === chatKey && isSidebarDrag(by, "open"),
      follow,
      isOpen: drawer.isOpen,
      close: drawer.close,
    });
  }, [drag, drawer, follow, floats, canOpen, chatKey]);

  const closing = useMemo(
    () => [createPan((by) => isSidebarDrag(by, drawer.isOpen() ? "close" : "either"), follow)],
    [drawer, follow],
  );
  const tapping = useMemo(() => {
    const tap = new TapGestureRecognizer();
    tap.onTap = drawer.close;
    return [tap];
  }, [drawer]);
  const { showSidebar, showInspector, hideInspector } = splitView;
  // Its own one, which what happens beside the chat doesn't draw again.
  const ownSplitView = useMemo(
    (): SplitView => ({
      isCollapsed: false,
      displayMode: isShown ? "sidebarOverDetail" : "detailOnly",
      showSidebar,
      hideSidebar: drawer.close,
      isInspectorVisible: false,
      showInspector,
      hideInspector,
    }),
    [isShown, drawer, showSidebar, showInspector, hideInspector],
  );

  if (!isMade) return null;
  return (
    // While it still covers the sidebar of iOS, touches are already for that one and the chat.
    <View ref={root} layout={FILL} isUserInteractionEnabled={isClosed} gestureRecognizers={closing}>
      <View
        ref={dim}
        layout={FILL}
        style={{ background: "#000000", opacity: 0 }}
        gestureRecognizers={tapping}
      />
      <View
        ref={panel}
        layout={{ position: "absolute", top: 0, bottom: 0, left: 0, width }}
        style={{ background: theme.drawer }}
      >
        <SplitViewContext.Provider value={ownSplitView}>
          <SidebarDrawerContext value={isShown ? "open" : "closed"}>
            <RestWhileHidden isHidden={!isShown}>{props.children}</RestWhileHidden>
          </SidebarDrawerContext>
        </SplitViewContext.Provider>
      </View>
    </View>
  );
}
