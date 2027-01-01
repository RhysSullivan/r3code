import { setMessageOpenings, openingFromRow } from "@t3tools/client-runtime/message-openings";
import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useRef } from "react";
import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";
import { useOpenedRows } from "./useOpenedRows";

it("keeps what the reader sees until the chat goes back as far", async () => {
  const ref = {
    environmentId: EnvironmentId.make("environment-local"),
    threadId: ThreadId.make("thread-short"),
  };
  const chat = Array.from(
    { length: 6 },
    (_, index) =>
      openingFromRow(ref.threadId, {
        messageId: MessageId.make(`said-${index}`),
        text: `Message ${index}`,
        at: "2026-12-29T20:43:30.000Z",
      }).rows[0]!,
  );
  const messageId = MessageId.make("said-3");
  setMessageOpenings(ref, [[messageId, { rows: chat.slice(1, 5) }]]);
  const loadEarlier = vi.fn<() => Promise<unknown>>();
  const page = Promise.withResolvers<unknown>();
  loadEarlier.mockReturnValue(page.promise);
  function Opened({ from, at }: { from: number; at: string }) {
    const { rows } = useOpenedRows(
      { key: at, citation: { ...ref, messageId } },
      chat.slice(from),
      chat.slice(from),
      loadEarlier,
      useRef(null),
    );
    return <p>{rows === null ? "the chat" : `kept, ${rows.length} rows`}</p>;
  }
  await using screen = await render(<Opened at="first" from={2} />, { router: false });
  await expect.element(screen.getByText("kept, 4 rows")).toBeInTheDocument();
  expect(loadEarlier).toHaveBeenCalledTimes(1);
  await screen.rerender(<Opened at="first" from={0} />);
  await expect.element(screen.getByText("the chat")).toBeInTheDocument();

  // A page that did not come, or brought too little, is not waited for forever.
  await screen.rerender(<Opened at="second" from={2} />);
  await expect.element(screen.getByText("kept, 4 rows")).toBeInTheDocument();
  await act(async () => page.resolve({ _tag: "Failure" }));
  await expect.element(screen.getByText("the chat")).toBeInTheDocument();
  expect(loadEarlier).toHaveBeenCalledTimes(2);
});
