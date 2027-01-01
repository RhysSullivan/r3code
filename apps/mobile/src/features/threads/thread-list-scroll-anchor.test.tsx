import { act, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vite-plus/test";

import type { LowerHomeSection } from "@t3tools/client-runtime/home-sections";

import { type SectionItem, withSections } from "@t3tools/client-runtime/home-section-items";
import { useThreadListScrollAnchor } from "./thread-list-scroll-anchor";
import type { ThreadListShowMoreItem } from "./threadList";

type Item = SectionItem | ThreadListShowMoreItem;

it("holds the section the user reads in place, whatever changes above it", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  let section: LowerHomeSection | null = null;
  let isEnabled = true;
  let scroll = 900;
  let kept: ReadonlyArray<string> = [];
  function List(props: { readonly items: ReadonlyArray<Item> }) {
    const { bindContainer, maintainVisibleContentPosition } = useThreadListScrollAnchor(
      props.items,
      isEnabled,
      () => ({ isAtStart: scroll === 0, scroll }),
      () => section,
    );
    return (
      <div ref={bindContainer}>
        <Rows items={props.items} holds={maintainVisibleContentPosition.shouldRestorePosition} />
      </div>
    );
  }
  /** Asks like the list itself, before its new rows count as the ones on screen. */
  function Rows(props: {
    readonly items: ReadonlyArray<Item>;
    readonly holds: (item: Item, index: number, items: ReadonlyArray<Item>) => boolean;
  }) {
    const { items, holds } = props;
    useLayoutEffect(() => {
      kept = items.filter((item, index) => holds(item, index, items)).map(({ key }) => key);
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
  const rowsOf = (keys: ReadonlyArray<string>) => keys.map((key) => ({ key, type: "row" }));
  const listOf = (
    notifications: ReadonlyArray<string>,
    groupChats: ReadonlyArray<string> = ["g", "h"],
  ): ReadonlyArray<Item> =>
    withSections<ThreadListShowMoreItem>({
      notifications: rowsOf(notifications),
      // Stands for the threads, which stay as they are.
      threads: [{ type: "list-show-more", key: "list-show-more" }],
      groupChats: rowsOf(groupChats),
      folded: [],
    });
  /** The rows that keep their place when a message comes in. */
  const held = async (after = listOf(["new", "a"])) => {
    await act(() => root.render(<List items={listOf(["a"])} />));
    await act(() => root.render(<List items={after} />));
    return kept;
  };
  const threads = "list-show-more";
  // Up at the projects, a new message moves what is below it.
  expect((await held()).filter((key) => key !== threads)).toEqual([]);
  section = "threads";
  expect(await held()).toEqual(["title:threads", threads]);
  // At the top, Threads is all there is until the lists before it are loaded.
  scroll = 0;
  expect(await held()).toEqual([]);
  scroll = 900;
  section = "groupChats";
  expect(await held()).toEqual([threads, "title:groupChats", "groupChats:g", "groupChats:h"]);
  // One that was written in moves to the top of its own section, without the user.
  expect(await held(listOf(["a"], ["h", "g"]))).toEqual([threads, "title:groupChats"]);
  section = "notifications";
  // Also while a dragged thread is on its way.
  isEnabled = false;
  expect(await held()).toEqual(["title:notifications", "notifications:new", "notifications:a"]);
});
