import { type HomeSection, withFoldedHomeSection } from "@t3tools/client-runtime/home-sections";
import * as Atom from "effect/reactivity/Atom";

import { preferencesAtom, readPreferences, savePreferences } from "./preferences.ts";

/** The parts of Home that are folded away in the sidebar. */
export const foldedHomeSectionsAtom = Atom.make(
  (get) => get(preferencesAtom).foldedHomeSections,
).pipe(Atom.withLabel("nitro:folded-home-sections"));

export const foldHomeSection = (section: HomeSection, folds: boolean): void =>
  void savePreferences({
    foldedHomeSections: withFoldedHomeSection(readPreferences().foldedHomeSections, section, folds),
  });
