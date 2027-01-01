import * as Atom from "effect/reactivity/Atom";

import type { HomeSection } from "./homeSections.ts";

/** The row at the top of what the user sees of Home. */
export interface HomePlace {
  readonly page: HomeSection;
  /** Null before the first row, where the name of the page is. */
  readonly row: string | null;
  /** How far the user has scrolled past where that begins. */
  readonly by: number;
}

/**
 * Where the user is on Home, so that folding and unfolding the phone shows the same rows. The
 * sidebar and the pages list the same ones, each in a list of its own.
 */
let place: HomePlace = { page: "projects", row: null, by: 0 };

export const readHomePlace = () => place;

export function rememberHomePlace(next: HomePlace) {
  place = next;
}

/** Counts how often the user asked for a part of Home, for a sidebar that is already there. */
export const homeVisitsAtom = Atom.make(0).pipe(Atom.keepAlive, Atom.withLabel("home-visits"));
