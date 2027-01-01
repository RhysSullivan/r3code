import { afterEach, expect, it, vi } from "vite-plus/test";

import { isFromUser, USER_INPUTS } from "./userInput";

const windowThat = (hasFocus: boolean, visibilityState = "visible") =>
  ({ document: { visibilityState, hasFocus: () => hasFocus } }) as Window;

afterEach(() => {
  vi.unstubAllGlobals();
});

it("does not listen to the cursor, which moves by itself on a Mac that is kept awake", () => {
  expect(USER_INPUTS).not.toContain("pointermove");
});

it("tells the user from agents and scripts", () => {
  const view = windowThat(true);
  expect(isFromUser({ isTrusted: true, view })).toBe(true);
  expect(isFromUser({ isTrusted: false, view })).toBe(false);
  // An agent in a tab of the user's browser that is not in front, and one on a server.
  expect(isFromUser({ isTrusted: true, view: windowThat(false) })).toBe(false);
  expect(isFromUser({ isTrusted: true, view: windowThat(true, "hidden") })).toBe(false);
  vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 HeadlessChrome/150.0.0.0" });
  expect(isFromUser({ isTrusted: true, view })).toBe(false);
});
