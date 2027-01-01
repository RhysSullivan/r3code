import { createReadAloudFollow } from "@t3tools/client-runtime/read-aloud-follow";

export const {
  registerReadAloudFeed,
  readAloudFeedScrolled,
  getReadAloudAway,
  subscribeReadAloudAway,
  scrollToReadAloud,
  markReadAloudUserScroll,
  followReadAloud,
} = createReadAloudFollow();
