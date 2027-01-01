import { describe, expect, it, vi } from "vite-plus/test";

import { registerCommands } from "../shortcuts/dispatcher";
import { useUiStateStore } from "../uiStateStore";
import {
  ACTIVITY_FOCUS,
  GROUP_CHATS_FOCUS,
  hasSidebar,
  registerActivityMenu,
  registerSidebarOpener,
  showActivity,
} from "./sidebarActivity";
import { holdSidebarPlace } from "./sidebarScroll";
import { isSectionBelow, scrollToSection } from "./sidebarSections";

const TITLE = 32;
const ROW = 80;

/** The sidebar as one list: projects, then the sections whose titles stay at the edge. */
function layOut(messages: number, threads: number, groups = 0) {
  const area = document.createElement("nav");
  const rows = (name: string, count: number) =>
    Array.from(
      { length: count },
      (_, row) =>
        `<button data-${name}="${row}" style="display: block; height: ${ROW}px">${row}</button>`,
    ).join("");
  const title = (section: string, below: number) =>
    `<div data-title="${section}" style="position: sticky; bottom: ${below * TITLE}px; height: ${TITLE}px"></div>
     <div data-section-start="${section}"></div>`;
  area.innerHTML = `
    <div data-slot="scroll-area-viewport" style="height: 300px; overflow-y: auto">
      <style>[data-content] { overflow-anchor: none }</style>
      <div data-content>
        <div data-projects style="height: 400px">Projects</div>
        ${title("notifications", groups > 0 ? 2 : 1)}
        <div data-messages>${rows("activity", messages)}</div>
        ${title("threads", groups > 0 ? 1 : 0)}
        <div data-threads>${rows("thread", threads)}</div>
        ${groups === 0 ? "" : title("groupChats", 0)}
        <div data-groups>${rows("group-chat", groups)}</div>
      </div>
    </div>`;
  document.body.append(area);
  const viewport = area.querySelector<HTMLElement>("[data-slot]")!;
  const content = area.querySelector<HTMLElement>("[data-content]")!;
  const release = holdSidebarPlace(content);
  const topOf = (selector: string) =>
    area.querySelector(selector)!.getBoundingClientRect().top -
    viewport.getBoundingClientRect().top;
  return {
    area,
    viewport,
    projects: area.querySelector<HTMLElement>("[data-projects]")!,
    messages: area.querySelector<HTMLElement>("[data-messages]")!,
    rows,
    topOf,
    scrollBy: (distance: number) => {
      viewport.scrollTop += distance;
      viewport.dispatchEvent(new Event("scroll"));
    },
    [Symbol.dispose]: () => {
      release();
      area.remove();
    },
  };
}

describe("the sections below the projects", () => {
  it("are one step away, however much is before them", () => {
    using layout = layOut(500, 10);
    const { area, viewport, topOf } = layout;
    // Both in sight without scrolling, and at the top after going there.
    expect(topOf('[data-title="notifications"]')).toBe(300 - 2 * TITLE);
    expect(topOf('[data-title="threads"]')).toBe(300 - TITLE);
    const isBelow = (section: "notifications" | "threads") =>
      isSectionBelow(area.querySelector(`[data-section-start="${section}"]`)!, section);
    expect([isBelow("notifications"), isBelow("threads")]).toEqual([true, true]);
    expect(scrollToSection(area, "threads")).toBe(true);
    expect([isBelow("notifications"), isBelow("threads")]).toEqual([false, false]);
    expect(topOf('[data-title="threads"]')).toBe(0);
    expect(topOf('[data-thread="0"]')).toBe(TITLE);
    viewport.scrollTop = 0;
    expect(ACTIVITY_FOCUS.find?.(area)?.textContent).toBe("0");
    expect(topOf('[data-title="notifications"]')).toBe(0);
    expect(topOf('[data-title="threads"]')).toBe(300 - TITLE);
  });

  it("stay put under the user while something loads or comes in above", async () => {
    using layout = layOut(20, 30);
    const { area, messages, rows, topOf, scrollBy } = layout;
    scrollToSection(area, "threads");
    scrollBy(200);
    const threadAt = topOf('[data-thread="3"]');
    const threadStays = () => expect.poll(() => topOf('[data-thread="3"]')).toBe(threadAt);
    messages.insertAdjacentHTML("beforeend", rows("older", 15));
    await threadStays();
    messages.insertAdjacentHTML("afterbegin", rows("new", 1));
    await threadStays();
    messages.replaceChildren();
    await threadStays();

    messages.innerHTML = rows("activity", 20);
    await threadStays();
    scrollToSection(area, "notifications");
    scrollBy(200);
    const messageAt = topOf('[data-activity="4"]');
    messages.insertAdjacentHTML("afterbegin", rows("new", 1));
    await expect.poll(() => topOf('[data-activity="4"]')).toBe(messageAt);
  });

  it("stay further down while the projects and messages before them still load", async () => {
    using layout = layOut(0, 30);
    const { viewport, projects, messages, rows, topOf } = layout;
    // Hears of a change after the sidebar does, which began to watch earlier.
    const isLaidOut = () =>
      new Promise<void>((done) => {
        const observer = new ResizeObserver(() => {
          observer.disconnect();
          done();
        });
        observer.observe(viewport.querySelector("[data-content]")!);
      });
    projects.style.height = "0";
    await isLaidOut();
    expect(topOf('[data-thread="0"]')).toBe(2 * TITLE);
    projects.style.height = "400px";
    messages.innerHTML = rows("activity", 20);
    await isLaidOut();
    expect(viewport.scrollTop).toBe(0);
  });

  it("keeps the group chats in place too, and does not follow one to the top", async () => {
    using layout = layOut(20, 30, 12);
    const { area, messages, rows, topOf, scrollBy } = layout;
    // In the order of every client, with the group chats last.
    expect(topOf('[data-title="notifications"]')).toBe(300 - 3 * TITLE);
    expect(topOf('[data-title="threads"]')).toBe(300 - 2 * TITLE);
    expect(topOf('[data-title="groupChats"]')).toBe(300 - TITLE);
    expect(GROUP_CHATS_FOCUS.find?.(area)?.textContent).toBe("0");
    expect(topOf('[data-title="groupChats"]')).toBe(0);
    scrollBy(200);
    const groupAt = topOf('[data-group-chat="4"]');
    messages.insertAdjacentHTML("afterbegin", rows("new", 1));
    await expect.poll(() => topOf('[data-group-chat="4"]')).toBe(groupAt);
    // Older threads load above them.
    area.querySelector("[data-threads]")!.insertAdjacentHTML("beforeend", rows("older", 15));
    await expect.poll(() => topOf('[data-group-chat="4"]')).toBe(groupAt);
    const startAt = topOf('[data-section-start="groupChats"]');
    area.querySelector("[data-groups]")!.prepend(area.querySelector('[data-group-chat="4"]')!);
    messages.insertAdjacentHTML("afterbegin", rows("newer", 1));
    await expect.poll(() => topOf('[data-section-start="groupChats"]')).toBe(startAt);
  });

  it("opens the sidebar and unfolds for a command from outside it", () => {
    using stack = new DisposableStack();
    const ui = useUiStateStore.getState();
    stack.defer(() => useUiStateStore.setState(ui, true));
    useUiStateStore.setState({ sidebarActivityCollapsed: true });
    const open = vi.fn();
    expect(hasSidebar()).toBe(false);
    stack.defer(registerSidebarOpener(open));
    expect(hasSidebar()).toBe(true);
    showActivity();
    expect(useUiStateStore.getState().sidebarActivityCollapsed).toBe(false);
    expect(open).toHaveBeenCalledOnce();
  });

  it("settles the message with the key for threads, and never the chat it is in", () => {
    using stack = new DisposableStack();
    const settleChat = vi.fn();
    stack.defer(registerCommands({ "thread.settle": settleChat }));
    const runKey = vi.fn();
    let isOpen = true;
    stack.defer(
      registerActivityMenu(() =>
        isOpen ? { items: [], run: async () => {}, key: "settle", runKey } : null,
      ),
    );
    const press = () =>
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
    press();
    expect(runKey).toHaveBeenCalledOnce();
    expect(settleChat).not.toHaveBeenCalled();
    isOpen = false;
    press();
    expect(runKey).toHaveBeenCalledOnce();
    expect(settleChat).toHaveBeenCalledOnce();
  });
});
