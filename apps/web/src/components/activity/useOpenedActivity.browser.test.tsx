import type { ActivityItem } from "@t3tools/client-runtime/activity";
import { useEffect, useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";
import { registerActivityMenu } from "../../lib/sidebarActivity";
import { registerCommands } from "../../shortcuts/dispatcher";
import { useOpenedActivity, type WayBack } from "./useOpenedActivity";

const item = (id: string, project: string) =>
  ({ id, key: id, project, state: "active" }) as ActivityItem;
const LIST = [
  item("a", "shop"),
  item("b", "garden"),
  item("c", "shop"),
  item("d", "trip"),
  item("e", "trip"),
];

/** The list and the page beside it, on which a chat comes up only when the test says so. */
async function setUp(list: ReadonlyArray<ActivityItem> = LIST) {
  const settled: string[] = [];
  const waiting: string[] = [];
  const settleChat = vi.fn();
  let api!: ReturnType<typeof useOpenedActivity> & {
    readonly items: ReadonlyArray<ActivityItem>;
    readonly setItems: (items: ReadonlyArray<ActivityItem>) => void;
    readonly setChat: (chat: string) => void;
    readonly settle: (settled: ActivityItem) => ReturnType<typeof api.leave>;
  };
  function Page() {
    const [items, setItems] = useState(list);
    const [chat, setChat] = useState("elsewhere");
    const opened = useOpenedActivity({
      items,
      snoozed: [],
      openChat: chat,
      show: ({ project }) => waiting.push(project),
      onElsewhere: () => {},
    });
    const settle = (gone: ActivityItem) => {
      const comeBack = opened.leave(gone);
      settled.push(gone.id);
      setItems((all) => all.filter(({ id }) => id !== gone.id));
      return comeBack;
    };
    useEffect(() => {
      api = { ...opened, items, setItems, setChat, settle };
      return registerActivityMenu(() => {
        const { openItem } = opened;
        if (openItem === null) return null;
        const isListed = items.some(({ id }) => id === openItem.id);
        const now = isListed ? openItem : { ...openItem, state: "settled" as const };
        const isDone = opened.isDone(now);
        return {
          items: [],
          run: async () => {},
          key: isDone ? null : "settle",
          runKey: () => void (isDone ? opened.leave(now) : settle(now)),
        };
      });
    });
    return null;
  }
  const stack = new AsyncDisposableStack();
  stack.use(await render(<Page />));
  stack.defer(registerCommands({ "thread.settle": settleChat }));
  return {
    settled,
    settleChat,
    api: () => api,
    openId: () => api.openItem?.id ?? null,
    /** One press of the key that settles a thread. The chats need longer than that. */
    press: () =>
      act(() => {
        document.body.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "S",
            code: "KeyS",
            ctrlKey: true,
            shiftKey: true,
            bubbles: true,
            cancelable: true,
          }),
        );
      }),
    /** Every chat asked for comes on screen, one after another. */
    chatsArrive: async () => {
      for (const chat of waiting.splice(0)) await act(() => api.setChat(chat));
    },
    [Symbol.asyncDispose]: () => stack.disposeAsync(),
  };
}

describe("settling the message the user has open", () => {
  it("goes through the list one by one, faster than the chats come on screen", async () => {
    await using page = await setUp();
    await act(() => page.api().open(LIST[0]!));
    for (const next of ["b", "c", "d"]) {
      await page.press();
      expect(page.openId()).toBe(next);
    }
    expect(page.settled).toEqual(["a", "b", "c"]);
    await page.chatsArrive();
    expect(page.openId()).toBe("d");
    await page.press();
    expect(page.settled).toEqual(["a", "b", "c", "d"]);
    // The key is for the message alone, whatever chat was on screen.
    expect(page.settleChat).not.toHaveBeenCalled();
  });

  it("opens the one below it on screen, though something newer came in", async () => {
    await using page = await setUp();
    await act(() => page.api().open(LIST[1]!));
    await page.chatsArrive();
    await act(() => page.api().setItems([item("new", "shop"), ...LIST]));
    await page.press();
    expect(page.openId()).toBe("c");
  });

  it("opens the one above at the end, and stays once there is nothing left", async () => {
    await using page = await setUp(LIST.slice(0, 2));
    await act(() => page.api().open(LIST[1]!));
    await page.chatsArrive();
    await page.press();
    expect(page.openId()).toBe("a");
    await page.chatsArrive();
    await page.press();
    await page.press();
    expect(page.openId()).toBe("a");
    expect(page.settled).toEqual(["b", "a"]);
    expect(page.settleChat).not.toHaveBeenCalled();
  });

  it("does not move on when a reply settles it, but does with the key after that", async () => {
    await using page = await setUp();
    await act(() => page.api().open(LIST[2]!));
    await page.chatsArrive();
    await act(() => page.api().setItems(LIST.filter(({ id }) => id !== "c")));
    expect(page.openId()).toBe("c");
    await page.press();
    expect(page.openId()).toBe("d");
    expect(page.settled).toEqual([]);
  });

  it("leaves the open one alone when another is settled, and goes back on undo", async () => {
    await using page = await setUp();
    await act(() => page.api().open(LIST[0]!));
    await page.chatsArrive();
    await act(() => {
      expect(page.api().settle(LIST[3]!)).toBeNull();
    });
    expect(page.openId()).toBe("a");
    const settleOpen = async () => {
      let wayBack: WayBack | null = null;
      await act(() => {
        wayBack = page.api().settle(LIST[0]!);
      });
      return wayBack as WayBack | null;
    };
    const undone = await settleOpen();
    expect(page.openId()).toBe("b");
    let putBack = () => {};
    await act(() => {
      putBack = undone!.undo();
    });
    expect(page.openId()).toBe("a");
    // Its machine could not take it back.
    await act(() => putBack());
    expect(page.openId()).toBe("b");
  });

  it("goes back when it could not be settled, unless the user went on", async () => {
    await using page = await setUp();
    await act(() => page.api().open(LIST[0]!));
    const settle = async (id: number) => {
      let wayBack: WayBack | null = null;
      await act(() => {
        wayBack = page.api().settle(LIST[id]!);
      });
      return wayBack as WayBack | null;
    };
    const first = await settle(0);
    expect(page.openId()).toBe("b");
    // It is on the list again, where it still belongs.
    await act(() => page.api().setItems(LIST));
    await act(() => first!.stay());
    expect(page.openId()).toBe("a");
    const second = await settle(0);
    await settle(1);
    await act(() => second!.stay());
    expect(page.openId()).toBe("c");
  });

  it("gives the key back to the chat once the user went elsewhere", async () => {
    await using page = await setUp();
    await act(() => page.api().open(LIST[0]!));
    await page.chatsArrive();
    await act(() => page.api().setChat("another thread"));
    expect(page.openId()).toBeNull();
    await page.press();
    expect(page.settled).toEqual([]);
    expect(page.settleChat).toHaveBeenCalledOnce();
  });
});
