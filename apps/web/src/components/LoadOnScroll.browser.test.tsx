import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";
import { LoadOnScroll } from "./LoadOnScroll";

function Pages(props: { readonly rowHeight: number; readonly onLoad: () => boolean }) {
  const [pages, setPages] = useState(1);
  return (
    <div data-testid="scroller" style={{ height: 300, overflowY: "auto" }}>
      {Array.from({ length: pages }, (_, page) => (
        <div key={page} style={{ height: props.rowHeight }} />
      ))}
      <LoadOnScroll page={pages} onLoad={() => props.onLoad() && setPages(pages + 1)} />
    </div>
  );
}

it("loads a page only as the reader nears its end", async () => {
  const onLoad = vi.fn(() => true);
  await using screen = await render(<Pages rowHeight={2_000} onLoad={onLoad} />);
  const scroller = screen.getByTestId("scroller").element();
  await expect.element(screen.getByText("Scroll to load more")).toBeInTheDocument();
  expect(onLoad).not.toHaveBeenCalled();
  scroller.scrollTop = scroller.scrollHeight;
  await vi.waitFor(() => expect(scroller.scrollHeight).toBeGreaterThan(4_000));
  scroller.scrollTop = scroller.scrollHeight;
  await vi.waitFor(() => expect(scroller.scrollHeight).toBeGreaterThan(6_000));
  expect(onLoad).toHaveBeenCalledTimes(2);
});

it("waits for the reader after pages that bring nothing to scroll, or after a failure", async () => {
  const empty = vi.fn(() => true);
  await using pages = await render(<Pages rowHeight={0} onLoad={empty} />);
  await vi.waitFor(() => expect(empty).toHaveBeenCalledTimes(3));
  const scroller = pages.getByTestId("scroller").element();
  await vi.waitFor(() => {
    // The first one can come before the browser has told where the new end is.
    scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: 10 }));
    expect(empty).toHaveBeenCalledTimes(4);
  });

  const failing = vi.fn(() => false);
  await using _failed = await render(<Pages rowHeight={0} onLoad={failing} />);
  await vi.waitFor(() => expect(failing).toHaveBeenCalledTimes(1));
  expect(empty).toHaveBeenCalledTimes(4);
});
