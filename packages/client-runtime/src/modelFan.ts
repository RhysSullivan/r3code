type Point = { readonly x: number; readonly y: number };

/** The chip can sit against either edge, so measure each sector from the actual touch. */
export function modelFan(origin: Point, windowWidth: number, count: number) {
  const step = Math.min(94, (windowWidth - 16) / count);
  const width = step * count;
  const left = Math.max(8, Math.min(origin.x - width / 2, windowWidth - width - 8));
  const order = count === 4 ? [1, 0, 2, 3] : count === 3 ? [1, 0, 2] : [0, 1];
  const targets = Array.from({ length: count }, (_, index) => {
    const position = order[index] ?? index;
    const offset = position - (count - 1) / 2;
    const x = left + (position + 0.5) * step;
    const y = Math.max(56, origin.y - (Math.abs(offset) >= 1 ? 88 : 144));
    return { x, y, width: step - 5, angle: Math.atan2(x - origin.x, origin.y - y) };
  });
  return { origin, targets };
}

export function modelFanIndex(fan: ReturnType<typeof modelFan>, touch: Point) {
  const dy = fan.origin.y - touch.y;
  if (dy < 24) return -1;
  const angle = Math.atan2(touch.x - fan.origin.x, dy);
  let index = -1;
  let nearest = Infinity;
  for (const [i, target] of fan.targets.entries()) {
    const distance = Math.abs(target.angle - angle);
    if (distance < nearest) {
      index = i;
      nearest = distance;
    }
  }
  return index;
}
