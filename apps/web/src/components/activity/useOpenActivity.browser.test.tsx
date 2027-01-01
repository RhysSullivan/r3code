import type { ActivityItem, ActivityPlace } from "@t3tools/client-runtime/activity";
import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";
import { shownDraftTarget, useComposerDraftStore } from "../../composerDraftStore";
import { closeReply } from "../../lib/placeReply";
import { useOpenActivity } from "./useOpenActivity";

const environmentId = EnvironmentId.make("env-1");
const chatRef = { environmentId, threadId: ThreadId.make("shop") };
const place: ActivityPlace = { key: "env-1:shop", name: "Shop", chatRef };
const row = (fields: Partial<ActivityItem>) =>
  ({
    message: { id: MessageId.make("m1"), text: "" },
    known: { messageId: MessageId.make("m1"), text: "", at: "" },
    ...fields,
  }) as ActivityItem;

/** Clicks a row, and gives where the app is then and what the composer there quotes. */
async function click(item: ActivityItem) {
  // What the last one left in the composer.
  await act(() => closeReply());
  let open!: ReturnType<typeof useOpenActivity>;
  function Rows() {
    open = useOpenActivity();
    return null;
  }
  await using screen = await render(<Rows />, { router: "/somewhere" });
  await act(() => open(item, place));
  await vi.waitFor(() => {
    expect(screen.router?.state.location.pathname).not.toBe("/somewhere");
  });
  const { pathname, search } = screen.router!.state.location;
  const quote = useComposerDraftStore
    .getState()
    .getComposerDraft(shownDraftTarget(chatRef))?.replyTo;
  return { pathname, search, quotes: quote != null };
}

it("opens the chat of a card, which has its own buttons there", async () => {
  for (const card of ["approval", "sign-in", "question", "action", "blocked"] as const) {
    expect(await click(row({ card }))).toEqual({
      pathname: "/env-1/shop",
      search: {},
      quotes: false,
    });
  }
});

it("opens a message with the answer tied to it", async () => {
  const text = "May I file the tax return today?";
  expect(await click(row({ message: { id: MessageId.make("m1"), text } }))).toMatchObject({
    pathname: "/env-1/shop",
    quotes: true,
  });
});

it("opens the run of a workflow, which has no chat", async () => {
  expect(await click(row({ card: "workflow", run: { environmentId, id: "run-1" } }))).toEqual({
    pathname: "/workflows",
    search: { env: "env-1", run: "run-1" },
    quotes: false,
  });
});
