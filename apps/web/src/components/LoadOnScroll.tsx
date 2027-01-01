import { T } from "gt-react";
import { useEffect, useRef, type RefObject } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { observeIntersection } from "~/lib/observeIntersection";

import { Spinner } from "./ui/spinner";

function nearestScroller(node: Element): Element | null {
  for (let parent = node.parentElement; parent !== null; parent = parent.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(parent).overflowY)) return parent;
  }
  return null;
}

interface Asked {
  page: string | number | null;
  withoutScrolling: number;
}

function End(props: {
  readonly page: string | number;
  readonly asked: RefObject<Asked>;
  readonly pagesWithoutScrolling: number;
  readonly load: () => void;
}) {
  const { page, asked, pagesWithoutScrolling, load } = props;
  const ref = useRef<HTMLSpanElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- watches where this end is in its scroller
  useEffect(() => {
    const end = ref.current;
    if (end === null) return;
    const scroller = nearestScroller(end);
    let near = false;
    let askedAt = 0;
    const ask = () => {
      askedAt = Date.now();
      asked.current.page = page;
      load();
    };
    const stopObserving = observeIntersection(
      end,
      (entry) => {
        near = entry.isIntersecting;
        if (!near) asked.current.withoutScrolling = 0;
        else if (
          asked.current.page !== page &&
          asked.current.withoutScrolling < pagesWithoutScrolling
        ) {
          asked.current.withoutScrolling += 1;
          ask();
        }
      },
      { root: scroller, rootMargin: "400px 0px" },
    );
    const scrolled = () => {
      if (near && Date.now() - askedAt > 1_000) ask();
    };
    const target = scroller ?? window;
    const events = ["wheel", "touchmove", "keydown"] as const;
    for (const event of events) target.addEventListener(event, scrolled, { passive: true });
    return () => {
      stopObserving();
      for (const event of events) target.removeEventListener(event, scrolled);
    };
  }, [asked, load, page, pagesWithoutScrolling]);
  return (
    <span ref={ref}>
      <T>Scroll to load more</T>
    </span>
  );
}

/**
 * Stands where a "Load more" button would, and loads the next page as it nears the visible part of
 * its scroller. `page` names that page, which is asked for once: after a failure, or after a few
 * pages that brought nothing to scroll, only the reader's own scrolling asks again. Otherwise a
 * filter that hides every row would read a host's whole history.
 */
export function LoadOnScroll(props: {
  readonly page: string | number;
  readonly loading?: boolean;
  /** 1 where the page goes in below this, which then stays in view; 0 where each row costs a read. */
  readonly pagesWithoutScrolling?: number;
  readonly onLoad: () => void;
}) {
  const load = useStableCallback(props.onLoad);
  const asked = useRef<Asked>({ page: null, withoutScrolling: 0 });
  return (
    <div className="flex min-h-9 items-center justify-center gap-2 text-xs text-muted-foreground">
      {props.loading ? (
        <>
          <Spinner aria-hidden size="sm" />
          <T>Loading…</T>
        </>
      ) : (
        <End
          key={props.page}
          page={props.page}
          asked={asked}
          pagesWithoutScrolling={props.pagesWithoutScrolling ?? 3}
          load={load}
        />
      )}
    </div>
  );
}
