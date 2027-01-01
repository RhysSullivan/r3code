import { observeIntersection } from "./observeIntersection";

/** Up to this long a video shows something at a glance, like a moving picture. */
const CLIP_SECONDS = 20;
/** Then it rests, so that a page left open does not go on repainting. */
const PLAYS_FOR_MS = 60_000;

/** Plays a short video by itself, muted and in a loop, while it is in view. Longer ones wait. */
export function playClipInView(video: HTMLVideoElement): () => void {
  const document = video.ownerDocument;
  const motion = document.defaultView?.matchMedia("(prefers-reduced-motion: reduce)");
  let isInView = false;
  let isOurPause = false;
  // The user paused it, or let it sound: from then on it is theirs.
  let isTaken = false;
  let restTimer: ReturnType<typeof setTimeout> | undefined;
  const rest = () => {
    clearTimeout(restTimer);
    if (video.paused) return;
    isOurPause = true;
    video.pause();
  };
  const update = () => {
    if (isTaken || motion?.matches || !(video.duration <= CLIP_SECONDS)) return;
    if (!isInView || document.hidden) {
      rest();
      return;
    }
    video.muted = true;
    video.loop = true;
    clearTimeout(restTimer);
    restTimer = setTimeout(rest, PLAYS_FOR_MS);
    // A browser may refuse, and then its play button is there.
    video.play().catch(() => {});
  };
  const onPause = () => {
    if (!isOurPause && isInView && !document.hidden && !video.ended) isTaken = true;
    isOurPause = false;
  };
  const onVolumeChange = () => {
    if (video.muted) return;
    isTaken = true;
    clearTimeout(restTimer);
  };
  video.addEventListener("loadedmetadata", update);
  video.addEventListener("pause", onPause);
  video.addEventListener("volumechange", onVolumeChange);
  document.addEventListener("visibilitychange", update);
  const stopObserving = observeIntersection(
    video,
    ({ isIntersecting }) => {
      isInView = isIntersecting;
      update();
    },
    { threshold: 0.5 },
  );
  return () => {
    clearTimeout(restTimer);
    stopObserving();
    video.removeEventListener("loadedmetadata", update);
    video.removeEventListener("pause", onPause);
    video.removeEventListener("volumechange", onVolumeChange);
    document.removeEventListener("visibilitychange", update);
  };
}
