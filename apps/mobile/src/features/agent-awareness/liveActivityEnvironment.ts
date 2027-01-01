import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";

/** This fork's chat list has no environment filter to follow: Live Activities cover them all. */
export const liveActivityEnvironmentAtom = Atom.make<EnvironmentId | null | undefined>(null);
