/** Stands for UIKit's containers: the split with its columns, stacks with their bars, the tab bar. Geometry is read off screenshots of the Duo simulator (iOS 27.1). */
import {
  Children,
  createContext,
  isValidElement,
  useContext,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Pressable, Text, View, TextInput } from "react-native";
import { SymbolView } from "expo-symbols";
import { Image } from "expo-image";
import { Chrome } from "./chrome";
import { usePose } from "./pose";
import { Glass, MenuHost, ink, isLight, useColorScheme } from "./look";
const fill = {
  position: "absolute",
  top: 0,
  left: 0,
  right: 0,
  bottom: 0,
};
/** Beside the Duo's vertical bar, a title stands lower than under a status bar. */
const barHeight = (side) => (side ? 76 : 54);
const barOffset = (side) => (side ? 20 : 0);
const ColumnContext = createContext({
  kind: null,
  collapsed: false,
});
const StackContext = createContext(null);
const ShownContext = createContext(true);
const ScreenContext = createContext(null);
function StackHost(p) {
  const el = useRef(null);
  const [, bump] = useState(0);
  const [store] = useState(() => {
    const screens = new Map();
    return {
      screens,
      top: null,
    };
  });
  const settle = () => {
    const on = [...store.screens]
      .filter(([, s]) => s.attached && s.el)
      .sort((a, b) => (a[1].el.compareDocumentPosition(b[1].el) & 4 ? -1 : 1));
    const top = on.at(-1)?.[0] ?? null;
    if (top !== store.top || on.length !== store.n) {
      store.top = top;
      store.n = on.length;
      bump((n) => n + 1);
    }
  };
  useLayoutEffect(settle);
  return (
    <StackContext
      value={{
        store,
        settle,
        top: store.top,
        depth: store.n ?? 0,
      }}
    >
      <View ref={el} style={{ flex: 1 }}>
        {p.children}
      </View>
    </StackContext>
  );
}
function StackScreen(p) {
  const stack = useContext(StackContext);
  const el = useRef(null);
  const attached = p.activityMode !== "detached";
  const shown = attached && stack.top === p.screenKey;
  const live = useRef(p);
  live.current = p;
  const [bar, setBar] = useState(false);
  const pose = usePose();
  const column = useContext(ColumnContext);
  const parentShown = useContext(ShownContext);
  useLayoutEffect(() => {
    stack.store.screens.set(p.screenKey, {
      el: el.current,
      attached,
    });
    stack.settle();
    return () => {
      stack.store.screens.delete(p.screenKey);
    };
  }, [p.screenKey, attached]);
  // The app counts on UIKit's order: one is leaving, the next is coming, and both are done when the animation is.
  const on = shown && parentShown;
  const was = useRef(false);
  useLayoutEffect(() => {
    if (on === was.current) return;
    was.current = on;
    if (on) live.current.onWillAppear?.();
    else live.current.onWillDisappear?.();
    setTimeout(() => {
      if (was.current !== on) return;
      if (on) live.current.onDidAppear?.();
      else live.current.onDidDisappear?.();
    });
  }, [on]);
  const had = useRef(attached);
  useEffect(() => {
    if (had.current && !attached) live.current.onDismiss?.(p.screenKey);
    had.current = attached;
  }, [attached]);
  const top = pose.insets.top + (bar ? barHeight(pose.edge === "right") : 0);
  return (
    <ScreenContext
      value={{
        setBar,
        dismiss: () => live.current.onNativeDismiss?.(p.screenKey),
        shown,
        column,
      }}
    >
      <Chrome
        value={{
          top,
          bottom: pose.insets.bottom,
          left: 0,
          right: column.kind === "primary" && !column.collapsed ? 0 : pose.insets.right,
          line: top,
        }}
      >
        <View
          ref={el}
          testID={shown ? "screen" : undefined}
          style={[fill, { visibility: on ? undefined : "hidden" }]}
          pointerEvents={on ? "auto" : "none"}
        >
          {p.children}
        </View>
      </Chrome>
    </ScreenContext>
  );
}
const Icon = ({ icon, color, size = 21 }) => {
  if (!icon) return null;
  if (icon.type === "sfSymbol")
    return <SymbolView name={icon.name} size={size} tintColor={color} />;
  const s = icon.imageSource ?? icon.templateSource;
  return s ? (
    <Image
      source={s}
      style={{
        width: size,
        height: size,
      }}
      tintColor={icon.imageSource ? undefined : color}
    />
  ) : null;
};
function Item({ item, size, bare }) {
  const color = item.tintColor && item.variant !== "prominent" ? item.tintColor : ink();
  if (item.render) return <View>{item.render()}</View>;
  const label = item.title ?? item.identifier ?? item.id;
  const face = (
    <View
      style={{
        width: item.icon ? size : undefined,
        minWidth: size,
        height: size,
        alignItems: "center",
        justifyContent: "center",
        paddingHorizontal: item.icon ? 0 : 12,
      }}
    >
      {item.icon ? (
        <Icon icon={item.icon} color={color} />
      ) : (
        <Text
          style={{
            color,
            fontSize: 16,
          }}
        >
          {item.title}
        </Text>
      )}
    </View>
  );
  const body = item.menu ? (
    <MenuHost title={item.menu.title} actions={item.menu.children} label={label}>
      {face}
    </MenuHost>
  ) : (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={item.disabled}
      onPress={() => item.onPress?.()}
      style={{ opacity: item.disabled ? 0.4 : 1 }}
    >
      {face}
    </Pressable>
  );
  return bare ? body : <Glass style={{ borderRadius: size / 2 }}>{body}</Glass>;
}
/** Items without a spacer between them share one piece of glass. */
const groups = (items) => {
  const all = [[]];
  for (const item of items) {
    if (item.type === "spacer") all.push([]);
    else if (item.render || item.hidesSharedBackground) all.push([item], []);
    else all.at(-1).push(item);
  }
  return all.filter((group) => group.length);
};
const Group = ({ items, size, column }) =>
  items[0].render ? (
    <Item item={items[0]} size={size} />
  ) : (
    <Glass
      style={{
        borderRadius: size / 2,
        flexDirection: column ? "column" : "row",
      }}
    >
      {items.map((i) => (
        <Item key={i.id} item={i} size={size} bare />
      ))}
    </Glass>
  );
function Search({ el }) {
  const p = el.props;
  return (
    <Glass
      style={{
        borderRadius: 22,
        height: 44,
        flex: 1,
        flexDirection: "row",
        alignItems: "center",
        paddingHorizontal: 12,
        gap: 8,
      }}
    >
      <SymbolView name="magnifyingglass" size={18} tintColor={ink()} />
      <TextInput
        accessibilityLabel="Search"
        placeholder={p.placeholder}
        placeholderTextColor="#8e8e93"
        onFocus={() => p.onFocus?.({ nativeEvent: {} })}
        onBlur={() => p.onBlur?.({ nativeEvent: {} })}
        onChangeText={(text) => p.onChangeText?.({ nativeEvent: { text } })}
        style={{
          flex: 1,
          color: ink(),
          fontSize: 17,
          outlineWidth: 0,
        }}
      />
    </Glass>
  );
}
function HeaderConfig(p) {
  useColorScheme();
  const screen = useContext(ScreenContext);
  const pose = usePose();
  const stack = useContext(StackContext);
  const shown = !p.hidden;
  const ios = p.ios ?? {};
  const [find, setFind] = useState(false);
  useLayoutEffect(() => {
    screen?.setBar(shown);
  }, [shown]);
  if (!shown || !screen) return null;
  const col = screen.column;
  const side =
    pose.edge === "right" &&
    !(col.kind === "primary" && !col.collapsed) &&
    col.kind !== "inspector";
  const back = (stack.depth > 1 || (col.kind === "detail" && col.collapsed)) && !p.backButtonHidden;
  const backItem = {
    type: "item",
    id: "back",
    title: "Back",
    icon: {
      type: "sfSymbol",
      name: "chevron.left",
    },
    onPress: () =>
      col.kind === "detail" && col.collapsed && stack.depth <= 1
        ? screen.column.back?.()
        : screen.dismiss(),
  };
  const lead = [...(ios.leadingItems ?? [])],
    trail = [...(ios.trailingItems ?? [])];
  const search = ios.searchBar;
  const bottom = ios.toolbarItems ?? [];
  const searchable = isValidElement(search);
  const bottomSearch = searchable && bottom.some((i) => i.searchBarPlacement);
  const topSearch = searchable && !bottomSearch && !trail.some((i) => i.searchBarPlacement);
  const swap = (items) =>
    items.map((i) =>
      i.searchBarPlacement
        ? {
            ...i,
            title: "Search",
            icon: {
              type: "sfSymbol",
              name: "magnifyingglass",
            },
            onPress: () => setFind(true),
          }
        : i,
    );
  const color = ink();
  const a = ios.standardAppearance ?? {};
  const solid = !p.transparent && a.backgroundColor;
  const title = ios.titleItem ? (
    ios.titleItem.render()
  ) : (
    <View>
      <Text
        numberOfLines={1}
        style={{
          color: a.titleFontColor ?? color,
          fontSize: a.titleFontSize ?? 17,
          fontWeight: "600",
          fontFamily: a.titleFontFamily,
        }}
      >
        {p.title}
      </Text>
      {p.subtitle ? (
        <Text
          numberOfLines={1}
          style={{
            color: a.subtitleFontColor ?? "#8e8e93",
            fontSize: a.subtitleFontSize ?? 12,
          }}
        >
          {p.subtitle}
        </Text>
      ) : null}
    </View>
  );
  const bg = isLight() ? "255,255,255" : "10,10,10";
  const vertical = side
    ? [
        ...(back
          ? [
              backItem,
              {
                type: "spacer",
                id: "b",
              },
            ]
          : []),
        ...swap(trail).reverse(),
      ]
    : [];
  return (
    <>
      <View
        testID="native-bar"
        pointerEvents="box-none"
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          right: side ? pose.insets.right : 0,
          height: pose.insets.top + barHeight(pose.edge === "right"),
          paddingTop: pose.insets.top + barOffset(pose.edge === "right"),
          zIndex: 20,
          flexDirection: "row",
          alignItems: "center",
          paddingHorizontal: 16,
          gap: 10,
          ...(solid ? { backgroundColor: a.backgroundColor } : {}),
        }}
      >
        {solid ? null : (
          <View
            pointerEvents="none"
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              backdropFilter: "blur(10px)",
              maskImage: "linear-gradient(#000 75%, transparent)",
              backgroundImage: `linear-gradient(rgba(${bg},.92) 40%, rgba(${bg},.55))`,
            }}
          />
        )}
        {back && !side ? <Item item={backItem} size={44} /> : null}
        {groups(lead).map((g, i) => (
          <Group key={i} items={g} size={44} />
        ))}
        <View
          style={{
            flex: 1,
            minWidth: 0,
          }}
          pointerEvents="box-none"
        >
          {find && searchable ? <Search el={search} /> : title}
        </View>
        {find ? (
          <Item
            item={{
              id: "x",
              title: "Close search",
              icon: {
                type: "sfSymbol",
                name: "xmark",
              },
              onPress: () => {
                search?.props.onCancelButtonPress?.({ nativeEvent: {} });
                setFind(false);
              },
            }}
            size={44}
          />
        ) : null}
        {!find && topSearch ? (
          <Item
            item={{
              id: "s",
              title: "Search",
              icon: {
                type: "sfSymbol",
                name: "magnifyingglass",
              },
              onPress: () => setFind(true),
            }}
            size={44}
          />
        ) : null}
        {side ? null : groups(swap(trail)).map((g, i) => <Group key={i} items={g} size={44} />)}
      </View>
      {vertical.length ? (
        <View
          pointerEvents="box-none"
          style={{
            position: "absolute",
            top: pose.h > pose.w ? 174 : 124,
            right: 24,
            width: 48,
            gap: 12,
            zIndex: 21,
            alignItems: "center",
          }}
        >
          {groups(vertical).map((g, i) => (
            <Group key={i} items={g} size={48} column />
          ))}
        </View>
      ) : null}
      {bottom.length && !find ? (
        <View
          pointerEvents="box-none"
          style={{
            position: "absolute",
            left: 16,
            right: 16 + (side ? pose.insets.right : 0),
            bottom: 24,
            height: 48,
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            zIndex: 20,
          }}
        >
          {groups(bottom).map((g, i) =>
            g.some((x) => x.searchBarPlacement) && searchable ? (
              <Search key={i} el={search} />
            ) : (
              <Group key={i} items={g} size={48} />
            ),
          )}
        </View>
      ) : null}
    </>
  );
}
export const Stack = {
  Host: StackHost,
  Screen: StackScreen,
  HeaderConfig,
};
function SplitHost(p) {
  useColorScheme();
  const pose = usePose();
  const collapsed = pose.w < 600 || !pose.duo;
  const parts = Children.toArray(p.children).filter(isValidElement);
  const columns = parts.filter((c) => c.type === Column),
    inspector = parts.find((c) => c.type === Inspector);
  const [front, show] = useState(p.topColumnForCollapsing);
  const live = useRef(p);
  live.current = p;
  const portrait = pose.h > pose.w;
  useImperativeHandle(
    p.ref,
    () => ({
      show: (c) => show(c),
      hide() {},
    }),
    [],
  );
  const was = useRef(collapsed);
  if (was.current !== collapsed && collapsed) {
    was.current = collapsed;
    show(p.topColumnForCollapsing);
  }
  // UIKit tells a tab's split only while the tab shows, and tells of an expansion only after a collapse.
  const shown = useContext(ShownContext);
  const told = useRef(false);
  useEffect(() => {
    was.current = collapsed;
    if (!shown || told.current === collapsed) return;
    told.current = collapsed;
    if (collapsed) live.current.onCollapse?.({ nativeEvent: {} });
    else live.current.onExpand?.({ nativeEvent: {} });
  }, [collapsed, shown]);
  const mode = (portrait && p.portraitPreferredDisplayMode) || p.preferredDisplayMode;
  const behavior = (portrait && p.portraitPreferredSplitBehavior) || p.preferredSplitBehavior;
  const [hidden, setHidden] = useState(null);
  const visible = mode !== "secondaryOnly" && hidden !== mode;
  const over = mode === "oneOverSecondary" || behavior === "overlay";
  useEffect(() => setHidden(null), [mode]);
  const w = p.columnMetrics?.preferredPrimaryColumnWidthOrFraction ?? 320;
  const iw = p.showInspector ? p.columnMetrics?.preferredInspectorColumnWidthOrFraction || 320 : 0;
  const away = () => {
    live.current.onDisplayModeWillChange?.({
      nativeEvent: {
        currentDisplayMode: mode,
        nextDisplayMode: "secondaryOnly",
      },
    });
    setHidden(mode);
  };
  const one = collapsed ? front === "primary" : visible,
    two = collapsed ? front !== "primary" : true;
  const line = isLight() ? "#d8d8dc" : "#2c2c2e";
  return (
    <View
      testID={p.testID}
      style={{
        flex: 1,
        overflow: "hidden",
      }}
    >
      <View
        testID="detail-column"
        style={[
          fill,
          {
            left: !collapsed && visible && !over ? w : 0,
            right: collapsed ? 0 : iw ? iw + pose.insets.right : 0,
            visibility: two ? undefined : "hidden",
          },
        ]}
        pointerEvents={two ? "auto" : "none"}
      >
        <ShownContext value={two && shown}>
          <ColumnContext
            value={{
              kind: "detail",
              collapsed,
              back: () => show("primary"),
            }}
          >
            {columns[1]}
          </ColumnContext>
        </ShownContext>
      </View>
      {!collapsed && visible && over ? (
        <Pressable
          accessibilityLabel="Outside the sidebar"
          onPress={away}
          style={[
            fill,
            {
              left: w,
              backgroundColor: "rgba(0,0,0,.28)",
              zIndex: 30,
              cursor: "default",
            },
          ]}
        />
      ) : null}
      <View
        testID={one ? "sidebar-column" : undefined}
        className="bg-drawer"
        style={[
          collapsed
            ? fill
            : {
                position: "absolute",
                top: 0,
                bottom: 0,
                left: 0,
                width: w,
                borderRightWidth: 1,
                borderColor: line,
              },
          {
            zIndex: 31,
            visibility: one ? undefined : "hidden",
          },
        ]}
        pointerEvents={one ? "auto" : "none"}
      >
        <ShownContext value={one && shown}>
          <ColumnContext
            value={{
              kind: "primary",
              collapsed,
            }}
          >
            {columns[0]}
          </ColumnContext>
        </ShownContext>
      </View>
      {!collapsed && iw ? (
        <View
          testID="inspector-column"
          style={{
            position: "absolute",
            top: 0,
            bottom: 0,
            right: pose.insets.right,
            width: iw,
            borderLeftWidth: 1,
            borderColor: line,
          }}
        >
          <ColumnContext
            value={{
              kind: "inspector",
              collapsed: false,
            }}
          >
            {inspector}
          </ColumnContext>
        </View>
      ) : null}
    </View>
  );
}
const Column = (p) => p.children,
  Inspector = (p) => p.children;
export const Split = {
  Host: SplitHost,
  Column,
  Inspector,
};
function TabsHost(p) {
  useColorScheme();
  const pose = usePose();
  const slots = Children.toArray(p.children).filter(isValidElement);
  const now = p.navStateRequest.selectedScreenKey;
  const parent = useContext(ShownContext);
  const side = pose.edge === "right";
  const press = (key) =>
    p.onTabSelected?.({
      nativeEvent: {
        selectedScreenKey: key,
        provenance: (p.navStateRequest.baseProvenance ?? 0) + 1,
        actionOrigin: "user",
      },
    });
  return (
    <View style={{ flex: 1 }}>
      {slots.map((s) => {
        const on = s.props.screenKey === now;
        return (
          <View
            key={s.props.screenKey}
            style={[fill, { visibility: on ? undefined : "hidden" }]}
            pointerEvents={on ? "auto" : "none"}
          >
            <ShownContext value={on && parent}>{s.props.children}</ShownContext>
          </View>
        );
      })}
      {p.tabBarHidden ? null : (
        <View
          testID="tab-bar"
          pointerEvents="box-none"
          style={
            side
              ? {
                  position: "absolute",
                  right: 24,
                  bottom: 24,
                  width: 48,
                  zIndex: 40,
                }
              : {
                  position: "absolute",
                  left: 0,
                  right: 0,
                  bottom: 21,
                  alignItems: "center",
                  zIndex: 40,
                }
          }
        >
          <Glass
            accessibilityRole="tablist"
            style={{
              borderRadius: 24,
              padding: 2,
              flexDirection: side ? "column" : "row",
            }}
          >
            {slots.map((s) => {
              const on = s.props.screenKey === now;
              const color = on ? (p.ios?.tabBarTintColor ?? "#4569f5") : ink();
              return (
                <Pressable
                  key={s.props.screenKey}
                  accessibilityRole="tab"
                  accessibilityLabel={s.props.tabBarItemAccessibilityLabel}
                  accessibilityState={{ selected: on }}
                  onPress={() => press(s.props.screenKey)}
                  style={{
                    width: side ? 44 : 64,
                    height: side ? (slots.length > 4 ? 46 : 50) : 44,
                    borderRadius: 22,
                    alignItems: "center",
                    justifyContent: "center",
                    backgroundColor: on ? (isLight() ? "#e2e2e6" : "#111113") : undefined,
                  }}
                >
                  <Icon
                    icon={(on && s.props.ios?.selectedIcon) || s.props.ios?.icon}
                    color={color}
                    size={23}
                  />
                  {s.props.badgeValue !== undefined ? (
                    <View
                      style={{
                        position: "absolute",
                        top: 6,
                        right: 6,
                        width: 10,
                        height: 10,
                        borderRadius: 5,
                        backgroundColor: "#ff453a",
                      }}
                    />
                  ) : null}
                </Pressable>
              );
            })}
          </Glass>
        </View>
      )}
      {side ? (
        <View
          pointerEvents="none"
          testID="status"
          style={{
            position: "absolute",
            right: 24,
            width: 48,
            top: pose.h > pose.w ? 82 : 30,
            alignItems: "center",
            zIndex: 41,
          }}
        >
          <Text
            style={{
              color: ink(),
              fontWeight: "700",
              fontSize: 15,
            }}
          >
            9:41
          </Text>
        </View>
      ) : (
        <View
          pointerEvents="none"
          testID="status"
          style={{
            position: "absolute",
            right: 28,
            top: 26,
            zIndex: 41,
          }}
        >
          <Text
            style={{
              color: ink(),
              fontWeight: "700",
              fontSize: 16,
            }}
          >
            9:41
          </Text>
        </View>
      )}
    </View>
  );
}
export const Tabs = {
  Host: TabsHost,
  Screen: () => null,
};
// ── The rest
const Pass = ({ children, style }) => <View style={[{ flex: 1 }, style]}>{children}</View>;
export const ScrollViewMarker = Pass,
  FullWindowOverlay = (p) => (
    <View pointerEvents="box-none" style={[fill, { zIndex: 60 }]}>
      {p.children}
    </View>
  ),
  Screen = Pass,
  ScreenStack = Pass,
  ScreenContainer = Pass,
  ScreenStackItem = Pass,
  ScreenContentWrapper = Pass,
  ScreenFooter = Pass;
export const ScreenStackHeaderConfig = () => null,
  ScreenStackHeaderRightView = () => null,
  ScreenStackHeaderLeftView = () => null,
  ScreenStackHeaderCenterView = () => null,
  ScreenStackHeaderSubview = () => null,
  SearchBar = () => null;
export const FormSheet = Object.assign((p) => (p.isOpen === false ? null : p.children), {
  Host: Pass,
});
export const featureFlags = {
  experiment: {},
  stable: {},
};
export const enableScreens = () => {},
  enableFreeze = () => {},
  screensEnabled = () => true,
  isSearchBarAvailableForCurrentPlatform = true,
  compatibilityFlags = {},
  useTransitionProgress = () => ({}),
  executeNativeBackPress = () => false;
export const ScreenContextNative = createContext(null);
