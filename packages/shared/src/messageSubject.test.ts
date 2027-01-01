import { describe, expect, it } from "vite-plus/test";

import { findPassage, passageAbout, questionsIn } from "./messageSubject.ts";

const disk = {
  title: "Clear the shed behind the house",
  note: "Can I throw away the old seed trays, about 40 of them?",
};
const recording = `The picture you sent shows the problem: you tapped "Clear the shed", and nothing happened.

- **Now:** a tap opens the question.

![Before](/tmp/before.png)

The shed question itself: **can I throw away about 40 of the old seed trays behind the house?** I recommend yes.`;

describe("the part of a message that is about an entry", () => {
  it("is the question, also below something else that names the entry", () => {
    const question = questionsIn(recording).at(-1);
    expect(question).toMatch(/can I throw away about 40 of the old seed trays/u);
    const passage = passageAbout(recording, { ...disk, question });
    expect(passage).toMatch(/^The shed question itself: can I/u);
    const shown = `I found it.\n${passage}\nMore`;
    expect(shown.slice(...Object.values(findPassage(shown, passage!)!))).toBe(passage);
  });

  it("is the paragraph closest to it when the question names something else", () => {
    const message = `One thing to settle first: who waters on Sunday?
- [Brighter labels](https://example.com/1). Still being drawn.
- [New watering plan](https://example.com/2): it waters without a timer.

Can I order those two as well?`;
    expect(
      passageAbout(message, {
        title: "Keep the watering going after the timer breaks",
        question: "Can I order those two as well?",
      }),
    ).toBe("New watering plan: it waters without a timer.");
  });

  it("is all of a message that is about nothing else", () => {
    expect(passageAbout("Can I give away the old pots?", disk)).toBeNull();
    expect(
      passageAbout("I sorted 23 of the 26 old photo boxes.\n\n1. Label them by year?", {
        title: "Sort the photo boxes",
        note: "23 old boxes are sorted.",
        question: "Label them by year?",
      }),
    ).toBeNull();
  });

  it("keeps a name with a dot in one question", () => {
    expect(questionsIn("Can you give the key access on `garden.example`?")).toEqual([
      "Can you give the key access on garden.example?",
    ]);
    // A question for somebody else is none for the reader.
    expect(
      questionsIn('Call the bank and ask: "Why was my card declined?" Did "Pay now" work?'),
    ).toEqual(['Did "Pay now" work?']);
  });
});
