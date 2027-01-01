import { describe, expect, it } from "@effect/vitest";

import {
  isSidebarDrag,
  opensOnRelease,
  shownWhileDragged,
  sidebarWidth,
} from "./sidebarDrag.logic.ts";

describe("a finger that pulls the sidebar in", () => {
  it("leaves a slanted scroll alone, and every drag the other way", () => {
    expect(isSidebarDrag({ x: 300, y: 40 }, "open")).toBe(true);
    expect(isSidebarDrag({ x: 300, y: -260 }, "open")).toBe(false);
    expect(isSidebarDrag({ x: 20, y: 500 }, "open")).toBe(false);
    expect(isSidebarDrag({ x: -300, y: 40 }, "open")).toBe(false);
    expect(isSidebarDrag({ x: -300, y: 40 }, "close")).toBe(true);
    expect(isSidebarDrag({ x: -300, y: 40 }, "either")).toBe(true);
    expect(isSidebarDrag({ x: 0, y: 0 }, "either")).toBe(false);
  });

  it("has the sidebar under it, and not further than it is wide", () => {
    expect(shownWhileDragged(0, 120, 350)).toBe(120);
    expect(shownWhileDragged(350, -120, 350)).toBe(230);
    expect(shownWhileDragged(0, 500, 350)).toBe(350);
    expect(shownWhileDragged(0, -50, 350)).toBe(0);
  });

  it("opens it past the middle or with a flick, and closes it the same way", () => {
    expect(opensOnRelease(200, 0, 350)).toBe(true);
    expect(opensOnRelease(150, 0, 350)).toBe(false);
    expect(opensOnRelease(40, 1200, 350)).toBe(true);
    expect(opensOnRelease(200, -400, 350)).toBe(false);
    expect(opensOnRelease(320, -1200, 350)).toBe(false);
  });
});

describe("sidebarWidth", () => {
  it("is the one of iOS, which beside a chat can end at the fold", () => {
    expect(sidebarWidth({ floats: true, window: 669, lastBeside: 475 })).toBe(350);
    expect(sidebarWidth({ floats: false, window: 951, lastBeside: undefined })).toBe(304);
    expect(sidebarWidth({ floats: false, window: 951, lastBeside: 475 })).toBe(475);
  });
});
