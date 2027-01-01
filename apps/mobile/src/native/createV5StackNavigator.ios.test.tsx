import type { ParamListBase, StackNavigationState } from "@react-navigation/native";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { act, createContext, type ComponentProps, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { Stack as NativeStack } from "react-native-screens";
import { expect, it, vi } from "vite-plus/test";

type ScreenProps = ComponentProps<typeof NativeStack.Screen>;
const screens = vi.hoisted(() => new Map<string, ScreenProps>());

vi.mock("react-native", () => ({
  StyleSheet: { flatten: (style: unknown) => style },
  View: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("react-native-screens", () => ({
  Stack: {
    Host: ({ children }: { children?: ReactNode }) => children,
    Screen: (props: ScreenProps) => {
      screens.set(props.screenKey, props);
      return props.children;
    },
  },
}));
vi.mock("@react-navigation/native", () => ({
  NavigationContext: createContext(undefined),
  NavigationRouteContext: createContext(undefined),
  usePreventRemoveContext: () => ({ preventedRoutes: {} }),
}));
vi.mock("@react-navigation/native-stack", () => ({ NativeStackView: () => null }));
vi.mock("./V5StackHeader.ios", () => ({ V5StackHeader: () => null }));
vi.mock("./NativeColumnContent.ios", () => ({
  NativeColumnContent: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("./NativeScrollViewMarker", () => ({
  NativeScrollEdgeEffectsContext: createContext(undefined),
}));

import { V5CardStackView, type V5StackViewProps } from "./createV5StackNavigator.ios";
import { NativeWorkspaceTabActivityContext } from "./v5-workspace-context";
import { createDeferredNavigation } from "../features/layout/deferred-navigation";

const home = { key: "home", name: "Home" };
const thread = { key: "thread", name: "Thread" };
const other = { key: "other", name: "Thread" };

function fire(
  key: string,
  event:
    | "onWillAppear"
    | "onDidAppear"
    | "onWillDisappear"
    | "onDidDisappear"
    | "onDismiss"
    | "onNativeDismiss",
) {
  // Dismissal handlers take the screen key; the appearance handlers ignore it.
  const handler = screens.get(key)?.[event] as ((screenKey: string) => void) | undefined;
  if (!handler) throw new Error(`No ${event} for ${key}`);
  act(() => handler(key));
}

function renderThreadStack(
  tabActive?: boolean,
  followNativePop?: (key: string | null) => void,
  page: (route: typeof home) => ReactNode = () => null,
  registry = AtomRegistry.make(),
) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  screens.clear();
  let state: StackNavigationState<ParamListBase> = {
    key: "stack",
    type: "stack",
    stale: false,
    index: 1,
    routeNames: ["Home", "Thread"],
    routes: [home, thread],
    preloadedRoutes: [],
  };
  type Transition = { type: string; target: string; data: { closing: boolean } };
  const listeners = new Set<{ route: string; type: string; run: (event: Transition) => void }>();
  const emit = vi.fn((event: Transition) => {
    for (const { route, type, run } of listeners) {
      if (route === event.target && type === event.type) run(event);
    }
  });
  const navigation = { getState: () => state, emit, dispatch: vi.fn() };
  const navigations = new Map<string, object>();
  const navigationOf = (route: string) => {
    const known = navigations.get(route) ?? {
      ...navigation,
      addListener: (type: string, run: (event: Transition) => void) => {
        const listener = { route, type, run };
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    navigations.set(route, known);
    return known;
  };
  const descriptor = (route: typeof home) => ({
    route,
    navigation: navigationOf(route.key),
    options: {},
    render: () => page(route),
  });
  const onRootVisibilityChange = vi.fn();
  const onNativePopChange = vi.fn(followNativePop);
  const container = document.createElement("div");
  const root = createRoot(container);
  const render = () => {
    const stack = (
      <V5CardStackView
        {...({
          state,
          navigation,
          descriptors: Object.fromEntries(
            state.routes.map((route) => [route.key, descriptor(route)]),
          ),
          describe: () => descriptor(home),
        } as unknown as V5StackViewProps)}
        onRootVisibilityChange={onRootVisibilityChange}
        onNativePopChange={onNativePopChange}
      />
    );
    act(() =>
      root.render(
        <RegistryContext value={registry}>
          {tabActive === undefined ? (
            stack
          ) : (
            <NativeWorkspaceTabActivityContext
              value={{ active: tabActive, isActive: () => tabActive }}
            >
              {stack}
            </NativeWorkspaceTabActivityContext>
          )}
        </RegistryContext>,
      ),
    );
  };
  render();
  return {
    container,
    navigation,
    onRootVisibilityChange,
    onNativePopChange,
    /** Renders the stack after the router moves to `routes`. */
    showRoutes(routes: (typeof home)[]) {
      state = { ...state, index: routes.length - 1, routes };
      render();
    },
    unmount: () => act(() => root.unmount()),
    [Symbol.dispose]() {
      act(() => root.unmount());
      vi.unstubAllGlobals();
    },
  };
}

it("hides the root when a detail card appears, including after a cancelled back swipe", () => {
  using stack = renderThreadStack(true);

  // Cold-start deep link: Home's initial willAppear arrives before the thread's.
  fire("home", "onWillAppear");
  fire("thread", "onWillAppear");
  expect(stack.onRootVisibilityChange).toHaveBeenLastCalledWith(false);

  fire("home", "onWillAppear");
  fire("thread", "onDidAppear");
  expect(stack.onRootVisibilityChange).toHaveBeenLastCalledWith(false);
});

// regression: #59101 a thread tapped while native Back popped a card opened alone, with no Back
it("opens a thread selected during native Back only after UIKit removes the popped card", async () => {
  const selection = createDeferredNavigation();
  using stack = renderThreadStack(undefined, (key) => selection.hold(key !== null));
  const log: string[] = [];
  stack.navigation.dispatch.mockImplementation((action: { type: string; source?: string }) =>
    log.push(`${action.type} ${action.source}`),
  );

  fire("thread", "onWillDisappear");
  fire("home", "onWillAppear");
  selection.run(() => log.push("select other"));
  // UIKit already removed the card, so committing the selection now would drop Home instead.
  expect(log).toEqual([]);

  fire("thread", "onNativeDismiss");
  expect(log).toEqual(["POP thread"]);
  await Promise.resolve();
  expect(log).toEqual(["POP thread", "select other"]);

  screens.clear();
  stack.showRoutes([home, other]);
  expect([...screens.keys()]).toEqual(["home", "other"]);
  expect(screens.get("other")?.activityMode).toBe("attached");
});

// A held selection waits for the pop's end, also when no native dismissal reports it.
it.each<[string, (stack: ReturnType<typeof renderThreadStack>) => void]>([
  [
    "the router drops the card before UIKit removes it",
    (stack) => {
      stack.showRoutes([home]);
      fire("thread", "onDismiss");
    },
  ],
  ["the stack unmounts", (stack) => stack.unmount()],
])("reports the end of a native Back pop when %s", (_, end) => {
  using stack = renderThreadStack();
  fire("thread", "onWillDisappear");
  fire("home", "onWillAppear");
  expect(stack.onNativePopChange).toHaveBeenLastCalledWith("thread");

  end(stack);
  expect(stack.onNativePopChange).toHaveBeenLastCalledWith(null);
});

it("a chat covered by another one draws nothing until it starts to show again", () => {
  const registry = AtomRegistry.make();
  const steps = Atom.make(0);
  const draws: Record<string, number> = {};
  const Page = ({ name }: { readonly name: string }) => {
    draws[name] = (draws[name] ?? 0) + 1;
    return <p>{`${name}:${useAtomValue(steps)} `}</p>;
  };
  using stack = renderThreadStack(true, undefined, ({ key }) => <Page name={key} />, registry);
  const step = (value: number) => act(() => registry.set(steps, value));
  const shows = () => stack.container.textContent;

  // While the new chat slides in, the one below is still in view.
  stack.showRoutes([home, thread, other]);
  fire("thread", "onWillDisappear");
  step(1);
  expect(shows()).toBe("home:1 thread:1 other:1 ");
  fire("thread", "onDidDisappear");
  fire("other", "onDidAppear");
  const covered = draws.thread;
  for (let value = 2; value <= 20; value += 1) step(value);
  expect(draws.thread).toBe(covered);
  expect(shows()).toBe("home:20 thread:1 other:20 ");

  // A back swipe shows it before the router moves, and rests it again if the user lets go.
  fire("thread", "onWillAppear");
  expect(shows()).toBe("home:20 thread:20 other:20 ");
  expect(draws.thread).toBe(covered! + 1);
  fire("thread", "onWillDisappear");
  fire("thread", "onDidDisappear");
  step(21);
  expect(shows()).toBe("home:21 thread:20 other:21 ");

  // The page on top draws, whatever UIKit reported last: a full-screen page hides it as well.
  stack.showRoutes([home, thread]);
  expect(shows()).toContain("thread:21 ");
  fire("thread", "onDidDisappear");
  step(22);
  expect(shows()).toContain("thread:22 ");
});
