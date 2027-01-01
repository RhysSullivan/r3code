import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";

import { claimsLive } from "./liveClaim.ts";

const today = DateTime.toParts(DateTime.makeUnsafe("2026-12-29T14:30:00Z"));

// Each stands for a kind of message that captains send.
it.each([
  // Once refused, for nothing.
  "- **Before vs. after the filter** (went live Dec 28 9:00 PM): fell from **8/100** before to 1/200 after.",
  "Tonight is the first frost of the winter. The live camera stayed up throughout.",
  "Both lists are deleted. I had it checked that your live page still has every recipe. Most of the photos were shared with the live one.",
  "All nine beds are in.\n\n![All nine beds](/home/user/pictures/live-drawing.png)",
  "It now looks like this.\n\n![Beds side by side](/home/user/beds/6-live-list.png)",
  "Yellow all over could tire people, and a live page needs a lighter version of the picture.",
  // Not said to be live now.
  "It is tested but not live yet.",
  "Nothing here is live.",
  "The fix isn't live on your phone.",
  "I'll tell you once it is live.",
  "It goes live tomorrow, and will be live on both machines.",
  'You asked for “live scores” and "is it live".',
  "> The page is live.\n\nThat was the wrong page.",
  "On Monday, the old page went live. It went live 2 days ago.",
  "I'll put the finished version live today, and aim to have it live before noon.",
  "Is the page live?",
  "You said 'the page is live', and then ‘it’s live’.",
  "The page went live on 12/28. The other became live on Dec 27.",
  "I don't claim the page is live. It went live on 12/29/2025, or on Dec 29, 2025, or on 12/29/25.",
  "That is where they live today, and you can live with it.",
  "See https://example.com/live and `live now`.",
])("lets through what does not say something is live now: %s", (message) => {
  expect(claimsLive(message, today)).toBe(false);
});

it.each([
  // Once refused, rightly.
  "The new garden plan is live, with beds that look like the real thing.",
  // Once sent, with proof.
  "It works on the live page in Chromium. I haven't tested it in Safari.",
  "**Already live:** the list and the reminders.",
  "It's live.",
  "The fix shows up live in production.",
  "The boats' page isn't old, and the cars' page is live.",
  "It went live on 12/29.",
  "It went live on 12/29/2026.",
  "It went live on Dec 29, 2026.",
  "Live now on both machines.",
  "The list went live today.",
  "It went live Dec 29.",
  "The page has gone live and works.",
  "It isn't a mock-up anymore, it's live.",
  "The page you couldn't open is live.",
  "Yesterday's crash is fixed and the fix is live.",
  "It went live on Dec 28, and today's fix is live too.",
])("asks for proof where it says something is live now: %s", (message) => {
  expect(claimsLive(message, today)).toBe(true);
});
