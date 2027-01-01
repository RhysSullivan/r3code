import { type ReactNode, useRef } from "react";
import { flushSync } from "react-dom";

import {
  isSectionBelow,
  SECTION_START,
  scrollToSection,
  type SidebarSectionName,
} from "../../lib/sidebarSections";
import { cn } from "../../lib/utils";
import { SidebarSectionTitle } from "./SidebarSectionTitle";

/**
 * How near the end of a section loads more of it, as the root margin of an intersection observer.
 * Not once that end is up at the top: the user is in a section below it then, which more rows
 * would push away.
 */
export const BEFORE_NEXT_SECTION = "-33% 0px 400px 0px";

/** Above the titles below it, in a window with room for all of them. */
const EDGES = [
  "[@media(min-height:36rem)]:sticky [@media(min-height:36rem)]:bottom-0",
  "[@media(min-height:36rem)]:sticky [@media(min-height:36rem)]:bottom-8",
  "[@media(min-height:36rem)]:sticky [@media(min-height:36rem)]:bottom-16",
] as const;

/**
 * The title of a section that can be further down than the sidebar shows. It then stays at the
 * lower edge and leads there. A click on it folds the section only once the user is there.
 */
export function SidebarStickyTitle(props: {
  readonly section: SidebarSectionName;
  /** How many more sections there are after this one. */
  readonly titlesBelow: 0 | 1 | 2;
  readonly isCollapsed: boolean;
  /** There is nothing under it, so it is a name alone. */
  readonly isEmpty?: boolean;
  readonly setCollapsed: (isCollapsed: boolean) => void;
  readonly children: ReactNode;
  readonly count?: string | null;
  readonly label?: string;
  readonly action: ReactNode;
}) {
  const { section, isCollapsed, setCollapsed } = props;
  const startRef = useRef<HTMLDivElement | null>(null);
  const toggle = () => {
    const start = startRef.current;
    if (start === null) return;
    if (!isCollapsed && !isSectionBelow(start, section)) {
      setCollapsed(true);
      return;
    }
    // Out of sight, or folded away: the title leads there.
    flushSync(() => setCollapsed(false));
    if (start.parentElement) scrollToSection(start.parentElement, section);
  };
  return (
    <>
      <div
        className={cn(
          "z-10 bg-sidebar px-(--sidebar-content-inset)",
          // Several would leave little of the list in a low window. There only Threads stays.
          section === "threads" && "sticky bottom-0",
          EDGES[props.titlesBelow],
        )}
      >
        <SidebarSectionTitle
          expanded={props.isEmpty === true ? undefined : !isCollapsed}
          onToggle={toggle}
          count={props.count}
          label={props.label}
          action={props.action}
        >
          {props.children}
        </SidebarSectionTitle>
      </div>
      <div {...{ [SECTION_START]: section }} aria-hidden className="h-px shrink-0" ref={startRef} />
    </>
  );
}
