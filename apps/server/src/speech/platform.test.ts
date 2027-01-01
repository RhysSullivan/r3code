import { assert, it } from "@effect/vitest";

import { hasSpeechPackage } from "./platform.ts";

it("offers dictation only where its package is installed", () => {
  assert.isTrue(hasSpeechPackage());
  assert.isFalse(hasSpeechPackage("transcribe-cpp-left-out"));
});
