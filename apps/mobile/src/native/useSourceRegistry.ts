import { RegistryContext } from "@effect/atom-react";
import { use } from "react";

import { sourceRegistry } from "@t3tools/client-runtime/resting-registry";

/**
 * The app's registry, for commands, lookups and whatever else must go on while its page is hidden.
 * `RegistryContext` itself holds one that rests with the page (`RestWhileHidden`).
 */
export const useSourceRegistry = () => sourceRegistry(use(RegistryContext));
