import { personalPairingConfig } from "@t3tools/client-runtime/personal-pairing";

/** Set by `bundler/personalPairing.ts`; a build without it has no list of machines. */
declare const __T3CODE_PERSONAL_PAIRING__: unknown;

export const personalPairing =
  typeof __T3CODE_PERSONAL_PAIRING__ === "undefined"
    ? null
    : personalPairingConfig(__T3CODE_PERSONAL_PAIRING__);
