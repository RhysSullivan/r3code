import { expect, it } from "vite-plus/test";
import { modelFan, modelFanIndex } from "./modelFan.ts";

it("keeps every favorite reachable from either side, including a short directional flick", () => {
  for (const width of [320, 390, 768]) {
    for (const x of [32, width / 2, width - 36]) {
      for (const count of [1, 2, 3, 4]) {
        const origin = { x, y: 460 };
        const fan = modelFan(origin, width, count);
        expect(modelFanIndex(fan, origin)).toBe(-1);
        expect(modelFanIndex(fan, { x: x + 10, y: origin.y - 12 })).toBe(-1);
        for (const [index, point] of fan.targets.entries()) {
          expect(point.x - point.width / 2).toBeGreaterThanOrEqual(8);
          expect(point.x + point.width / 2).toBeLessThanOrEqual(width - 8);
          expect(modelFanIndex(fan, point)).toBe(index);
          expect(modelFanIndex(fan, { x: (point.x + x) / 2, y: (point.y + origin.y) / 2 })).toBe(
            index,
          );
        }
      }
    }
  }
});
