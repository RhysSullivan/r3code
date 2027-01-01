import type { ListedAgentGroup } from "@t3tools/client-runtime/agent-groups";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { useUiStateStore } from "../../uiStateStore";
import { GroupChatsSection } from "./GroupChatsSection";

const environmentId = EnvironmentId.make("server");
const group = (name: string, fields: Partial<ListedAgentGroup> = {}): ListedAgentGroup => ({
  environmentId,
  threadId: ThreadId.make(`group:${name}`),
  name,
  purpose: `About ${name}`,
  private: false,
  createdAt: "2026-12-29T08:00:00.000Z",
  lastPostAt: "2026-12-29T09:00:00.000Z",
  lastPost: { from: "updater", text: `News of ${name}` },
  closed: false,
  members: [],
  ...fields,
});
const feed = (items: ReadonlyArray<ListedAgentGroup>) => ({
  items,
  hasMore: false,
  isLoading: false,
  showMore: vi.fn(),
});

describe("the group chats in the sidebar", () => {
  it("are listed under a title like the others, which folds them", async () => {
    using stack = new DisposableStack();
    const ui = useUiStateStore.getState();
    stack.defer(() => useUiStateStore.setState(ui, true));
    useUiStateStore.setState({ sidebarGroupsCollapsed: false });
    const onOpen = vi.fn();
    const items = [
      group("Release"),
      group("Old plan", { closed: true, outcome: "Went with the second" }),
    ];
    await using screen = await render(
      <GroupChatsSection feed={feed(items)} chatRef={null} onOpen={onOpen} />,
    );
    const title = screen.getByRole("button", { name: "Group chats" });
    await expect.element(title).toHaveAttribute("aria-expanded", "true");
    const rows = screen.container.querySelectorAll("[data-group-chat]");
    expect([...rows].map((row) => row.querySelector("[dir=auto]")?.textContent)).toEqual([
      "updater: News of Release",
      "Closed · Went with the second",
    ]);
    await screen.getByText("updater: News of Release").click();
    expect(onOpen).toHaveBeenCalledOnce();
    await title.click();
    await expect.element(title).toHaveAttribute("aria-expanded", "false");
    expect(screen.container.querySelector("[data-group-chat]")).toBeNull();
    expect(useUiStateStore.getState().sidebarGroupsCollapsed).toBe(true);
  });

  it("leave nothing behind while there are none", async () => {
    await using screen = await render(
      <GroupChatsSection feed={feed([])} chatRef={null} onOpen={() => {}} />,
    );
    expect(screen.container.textContent).toBe("");
  });
});
