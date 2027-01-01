let pauseCurrent: (() => void) | null = null;

/** Only one clip or video plays at a time: `pause` is called once another one starts. */
export function claimMediaPlayback(pause: () => void): void {
  const previous = pauseCurrent;
  pauseCurrent = pause;
  if (previous !== null && previous !== pause) previous();
}
