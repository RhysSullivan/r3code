import { expect, it } from "vite-plus/test";

import {
  NOTIFICATION_TITLE_MAX,
  titleFromQuestion,
  titleFromText,
  titleProblem,
} from "./notificationTitle.ts";

it.each([
  ["Your **lamp** is ready. It took two hours.", "Your lamp is ready"],
  ["![Before](/a.png)\n\nThe site is up. Have a look.", "The site is up"],
  // A dot in a name ends no sentence.
  ["shop.example.com 2.4.1 is live. It is faster.", "shop.example.com 2.4.1 is live"],
  [
    "Your weekly check is set up: every Sunday at 9:30 AM a script looks at all your sensors.",
    "Your weekly check is set up",
  ],
  [
    "When a plant needs water, the panel now says so and explains how much it takes.",
    "When a plant needs water, the panel now says so",
  ],
  [
    "You can now watch the paper boat fold itself step by step in your browser, and step back through it.",
    "You can now watch the paper boat fold itself step by step in your browser",
  ],
  // No shorter part of these would be true, or whole.
  [
    "The backup of your photo library works again, but not for the videos in it.",
    "The backup of your photo library works again, but not for the videos in it",
  ],
  [
    "Beans, Peas, Pumpkins and Radishes got labels in the garden this morning.",
    "Beans, Peas, Pumpkins and Radishes got labels in the garden this morning",
  ],
  [
    "The new beta, beta.12, is out for the sensors, the panel and the weather station.",
    "The new beta, beta.12, is out for the sensors, the panel and the weather station",
  ],
])("takes a title from how a message begins: %s", (text, title) => {
  expect(titleFromText(text)).toBe(title);
});

it("takes a question as its title, unless it says too little alone", () => {
  expect(titleFromQuestion("Can I delete the old photo album?", "Clean up")).toBe(
    "Can I delete the old photo album?",
  );
  expect(titleFromQuestion("Should I?", "Delete the old photo album")).toBe(
    "Delete the old photo album",
  );
  expect(titleFromQuestion("One more click, please", "Hand out the new garden map")).toBe(
    "Hand out the new garden map",
  );
  const long = `Do you want ${"this or ".repeat(20)}that?`;
  expect(titleFromQuestion(long, "Pick one").length).toBeLessThan(NOTIFICATION_TITLE_MAX);
});

it("says what keeps an agent's title from being one", () => {
  const problem = (title?: string) => titleProblem(title, "Evergreen");
  expect(problem("Shed clean-up freed 12 shelves")).toBeUndefined();
  expect(problem("Can I delete the old photo album?")).toBeUndefined();
  expect(problem("Evergreen hedges are trimmed again")).toBeUndefined();
  expect(problem()).toContain("no `title`");
  expect(problem("  ")).toContain("no `title`");
  expect(problem("x".repeat(NOTIFICATION_TITLE_MAX + 1))).toContain("61 characters");
  expect(problem("Update: the server is back")).toContain("label");
  expect(problem("Evergreen: the server is back")).toContain("project's name");
});
