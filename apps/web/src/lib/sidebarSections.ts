import { LOWER_HOME_SECTIONS, type LowerHomeSection } from "@t3tools/client-runtime/home-sections";

export type SidebarSectionName = LowerHomeSection;

/**
 * The titles of these sections stay at the lower edge of the sidebar until the user gets to them,
 * so a title says nothing about where its section begins. A marker does.
 */
export const SECTION_START = "data-section-start";

const sectionStart = (within: ParentNode, section: SidebarSectionName) =>
  within.querySelector<HTMLElement>(`[${SECTION_START}="${section}"]`);

/** How far a section begins below the top of what the sidebar shows, or null without it. */
export function sectionTop(viewport: HTMLElement, section: SidebarSectionName): number | null {
  const start = sectionStart(viewport, section);
  return start && start.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
}

/**
 * The section the user is in: the last one that begins in the upper part of what they see. At the
 * top they are in none, even when all of them fit or the lists before them are still loading.
 */
export const sectionInSight = (
  viewport: HTMLElement,
  /** How much of the height counts as its upper part. */
  part: number,
): SidebarSectionName | null =>
  viewport.scrollTop <= 0
    ? null
    : (LOWER_HOME_SECTIONS.findLast((section) => {
        const top = sectionTop(viewport, section);
        return top !== null && top < viewport.clientHeight * part;
      }) ?? null);

export const isSidebarSection = (name: unknown): name is SidebarSectionName =>
  LOWER_HOME_SECTIONS.some((section) => section === name);

/** The title of a section stays at the lower edge, because the section is further down. */
export function isSectionBelow(start: HTMLElement, section: SidebarSectionName): boolean {
  const viewport = start.closest<HTMLElement>("[data-slot=scroll-area-viewport]");
  const title = start.previousElementSibling?.getBoundingClientRect();
  if (viewport === null || title === undefined) return false;
  const top = sectionTop(viewport, section);
  // At its own place a title ends where its section begins.
  return top !== null && top > title.bottom - viewport.getBoundingClientRect().top + 1;
}

/** Scrolls the sidebar so that a section begins at its top, under its title. */
export function scrollToSection(within: ParentNode, section: SidebarSectionName): boolean {
  const start = sectionStart(within, section);
  const viewport = start?.closest<HTMLElement>("[data-slot=scroll-area-viewport]");
  if (!start || !viewport) return false;
  const title = start.previousElementSibling?.getBoundingClientRect().height ?? 0;
  viewport.scrollTop +=
    start.getBoundingClientRect().top - viewport.getBoundingClientRect().top - title;
  return true;
}
