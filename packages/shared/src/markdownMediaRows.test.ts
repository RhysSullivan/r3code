import { expect, it } from "vite-plus/test";

import { splitMarkdownMediaRows } from "./markdownMediaRows.ts";

it("takes out paragraphs of several pictures and leaves every other text as written", () => {
  expect(
    splitMarkdownMediaRows(
      'Look:\n\n![Before](/a.png) ![After](</b c.png> "Now")\n\nAnd ![one](/d.png) in a line.',
    ),
  ).toEqual([
    { kind: "markdown", offset: 0, markdown: "Look:\n" },
    {
      kind: "row",
      offset: 7,
      media: [
        { alt: "Before", href: "/a.png", offset: 7 },
        { alt: "After", href: "/b c.png", offset: 25 },
      ],
    },
    { kind: "markdown", offset: 52, markdown: "\nAnd ![one](/d.png) in a line." },
  ]);
  for (const text of [
    "![only one](/a.png)",
    "![a](/a.png) and ![b](/b.png)",
    "```md\n\n![a](/a.png) ![b](/b.png)\n\n```",
    "Text\n![a](/a.png) ![b](/b.png)",
  ]) {
    expect(splitMarkdownMediaRows(text)).toEqual([{ kind: "markdown", offset: 0, markdown: text }]);
  }
});
