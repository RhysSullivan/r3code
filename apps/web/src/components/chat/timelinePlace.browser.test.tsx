import type { LegendListRef } from "@legendapp/list/react";
import { useRef, useState } from "react";
import { expect, it, vi } from "vite-plus/test";

import { act, fakeTimers, render } from "../../../test/render";
import { type TimelinePlace, readTimelinePlace, useKeepTimelinePlace } from "./timelinePlace";

interface Chat {
  readonly openingKey?: string;
  readonly rows: ReadonlyArray<string>;
  readonly isLoadingAbove: boolean;
  readonly replaced: TimelinePlace | null;
}

function Timeline({ rows, isLoadingAbove, replaced, openingKey = "chat" }: Chat) {
  const [node, setNode] = useState<HTMLElement | null>(null);
  const listRef = useRef<LegendListRef | null>(null);
  const place = useKeepTimelinePlace({
    replaced,
    openingKey,
    listRef,
    viewport: node && ({ scrollNode: node, holdProgrammaticScroll: () => () => {} } as never),
    isLoadingAbove,
  });
  return (
    <div
      data-kept={place !== null}
      data-testid="timeline"
      ref={(element) => {
        listRef.current = {
          getScrollableNode: () => element,
          getState: () => ({ listen: () => () => {} }),
        } as never;
        setNode(element);
      }}
      style={{ height: 300, overflowY: "scroll", overflowAnchor: "none" }}
    >
      <div>
        {rows.map((id) => (
          <div data-timeline-row-id={id} key={id} style={{ height: 100 }} />
        ))}
      </div>
    </div>
  );
}

const ids = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, index) => `row-${from + index}`);
const pass = (ms: number) => act(async () => void vi.advanceTimersByTime(ms));

async function renderTimeline(rows: ReadonlyArray<string>) {
  const screen = await render(<Timeline isLoadingAbove={false} replaced={null} rows={rows} />, {
    router: false,
  });
  const timeline = screen.getByTestId("timeline").element() as HTMLElement;
  return {
    screen,
    timeline,
    place: () => readTimelinePlace({ getScrollableNode: () => timeline } as never),
    topOf: (id: string) =>
      timeline.querySelector(`[data-timeline-row-id="${id}"]`)!.getBoundingClientRect().top -
      timeline.getBoundingClientRect().top,
    [Symbol.asyncDispose]: () => screen[Symbol.asyncDispose](),
  };
}

it("keeps the place of each load, not the one of a load before it", async () => {
  using _timers = fakeTimers();
  await using view = await renderTimeline(ids(20, 50));
  const { screen, timeline, topOf } = view;
  const settled = async () => {
    await pass(2_000);
    expect(timeline.dataset.kept).toBe("false");
  };

  timeline.scrollTop = 1_050;
  await screen.rerender(<Timeline isLoadingAbove replaced={null} rows={ids(20, 50)} />);
  await screen.rerender(<Timeline isLoadingAbove replaced={null} rows={ids(10, 50)} />);
  await pass(50);
  expect(topOf("row-30")).toBe(-50);
  await screen.rerender(<Timeline isLoadingAbove={false} replaced={null} rows={ids(10, 50)} />);
  await settled();

  timeline.scrollTop = 520;
  const replaced = view.place();
  await screen.rerender(<Timeline isLoadingAbove={false} replaced={replaced} rows={ids(0, 50)} />);
  await pass(50);
  expect(topOf("row-15")).toBe(-20);
  await settled();

  // Older rows asked for once more, with the same rows having been replaced before.
  timeline.scrollTop = 730;
  await screen.rerender(<Timeline isLoadingAbove replaced={replaced} rows={ids(0, 50)} />);
  await screen.rerender(
    <Timeline isLoadingAbove replaced={replaced} rows={["older", ...ids(0, 50)]} />,
  );
  await pass(50);
  expect(topOf("row-7")).toBe(-30);
});

it("leaves the reader alone who scrolls away from an end that cut a correction short", async () => {
  using _timers = fakeTimers();
  await using view = await renderTimeline(ids(0, 20));
  const { screen, timeline, topOf } = view;
  timeline.scrollTop = 1_700;
  const replaced = view.place();
  // Two rows more above and three less below: the chat ends 100 px too early for all of it.
  await screen.rerender(
    <Timeline
      isLoadingAbove={false}
      replaced={replaced}
      rows={["older-1", "older-2", ...ids(0, 19)]}
    />,
  );
  expect(topOf("row-17")).toBe(100);
  timeline.scrollTop -= 60;
  await pass(16);
  expect(topOf("row-17")).toBe(160);
  timeline.scrollTop -= 60;
  await pass(1_000);
  expect(topOf("row-17")).toBe(220);
});

it("starts over when another message is opened in the same chat", async () => {
  using _timers = fakeTimers();
  await using view = await renderTimeline(ids(20, 50));
  const { screen, timeline } = view;
  timeline.scrollTop = 1_050;
  const replaced = view.place();
  await screen.rerender(<Timeline isLoadingAbove={false} replaced={replaced} rows={ids(10, 50)} />);
  expect(timeline.dataset.kept).toBe("true");
  await screen.rerender(
    <Timeline isLoadingAbove={false} openingKey="next" replaced={null} rows={ids(10, 50)} />,
  );
  expect(timeline.dataset.kept).toBe("false");
});

it("holds on to what most rows do when one of them changes places", async () => {
  using _timers = fakeTimers();
  await using view = await renderTimeline(["said", "worked", ...ids(0, 20)]);
  const { screen, timeline, topOf } = view;
  timeline.scrollTop = 110;
  await screen.rerender(
    <Timeline isLoadingAbove replaced={null} rows={["said", "worked", ...ids(0, 20)]} />,
  );
  await screen.rerender(
    <Timeline
      isLoadingAbove
      replaced={null}
      rows={["older-1", "older-2", "worked", "said", ...ids(0, 20)]}
    />,
  );
  await pass(50);
  expect(topOf("row-0")).toBe(90);
  expect(timeline.scrollTop).toBe(310);
});
