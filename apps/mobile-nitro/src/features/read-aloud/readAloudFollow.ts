import { createReadAloudFollow } from "@t3tools/client-runtime/read-aloud-follow";

const follow = createReadAloudFollow();

/** What a chat's list shows, in the coordinates of its content. */
interface ListView {
  readonly top: number;
  readonly bottom: number;
}

let readView: () => ListView | null = () => null;

/** The list of the chat that is read aloud. */
export function registerReadAloudList(
  view: () => ListView | null,
  scrollBy: (delta: number) => void,
) {
  readView = view;
  return follow.registerReadAloudFeed({
    measure: (callback) => {
      const shown = view();
      if (shown) callback({ top: 0, height: shown.bottom - shown.top });
    },
    offset: () => view()?.top ?? 0,
    scrollBy,
  });
}

/** Keeps the line read in message `id` in view; `y` is its place in the list's content. */
export function followReadAloudLine(id: string, y: number, height: number): void {
  const shown = readView();
  if (shown) follow.followReadAloud(id, { top: y - shown.top, height });
}

export const {
  readAloudFeedScrolled,
  getReadAloudAway,
  subscribeReadAloudAway,
  scrollToReadAloud,
  markReadAloudUserScroll,
} = follow;
