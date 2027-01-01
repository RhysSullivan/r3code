import { describe, expect, it } from "vite-plus/test";

import { formatAssistantCitationHref } from "@t3tools/shared/assistantCitations";

import { userMessageMarkdown, withoutAssistantCitations } from "./userMessageText.ts";

const markdown = (text: string) => userMessageMarkdown(text, text);

const citation = (text: string, comment?: string) =>
  `[Assistant quote](${formatAssistantCitationHref({
    version: 1,
    environmentId: "env" as never,
    threadId: "thread" as never,
    messageId: "message" as never,
    text,
    start: 0,
    end: text.length,
    prefix: "",
    suffix: "",
    ...(comment === undefined ? {} : { comment }),
  })})`;

describe("withoutAssistantCitations", () => {
  it("keeps only the typed text, because the bubble shows each citation as a chip", () => {
    expect(withoutAssistantCitations(`${citation("fixture")} next`)).toBe("next");
    expect(
      withoutAssistantCitations(`first ${citation("a")} then ${citation("b", "why")} last`),
    ).toBe("first then last");
    expect(withoutAssistantCitations(citation("only"))).toBe("");
    expect(withoutAssistantCitations("no [link](https://example.com) here")).toBe(
      "no [link](https://example.com) here",
    );
  });

  it("leaves no empty first line where a chip had a line to itself", () => {
    expect(withoutAssistantCitations(`${citation("a")} \nwhy?`)).toBe("why?");
    expect(withoutAssistantCitations(`${citation("a")}\n\n  indented`)).toBe("  indented");
    expect(withoutAssistantCitations(`first\n${citation("a")}\nlast`)).toBe("first\n\nlast");
  });

  it("is what a markdown bubble renders too", () => {
    const source = `${citation("fixture")} see https://example.com`;
    expect(userMessageMarkdown(source, "see https://example.com")).toBe("see https://example.com");
  });
});

describe("userMessageMarkdown", () => {
  it("leaves text without links or markdown to the plain text node", () => {
    expect(markdown("fix the build, then run it again\n\nthanks")).toBeNull();
  });

  it("renders links, bare URLs and file code spans as markdown", () => {
    expect(markdown("see https://example.com/a")).toBe("see https://example.com/a");
    expect(markdown("open `src/app.ts`")).toBe("open `src/app.ts`");
    expect(markdown("[docs](https://example.com)")).toBe("[docs](https://example.com)");
  });

  it("keeps a context reference as a link whose label is literal", () => {
    expect(
      userMessageMarkdown("look at [a_b*.ts](t3-context://v1/mention/ctx1)", "look at a_b*.ts"),
    ).toBe("look at [a\\_b\\*.ts](t3-context://v1/mention/ctx1)");
  });

  it("links a saved key by its name, never its path", () => {
    const file = `/home/me/.t3/secrets/files/${"0".repeat(32)}`;
    const saved = `STRIPE_KEY (saved in \`${file}\`; read it inside commands and never print it)`;
    const drawn = userMessageMarkdown(`use ${saved} here`, "use STRIPE_KEY here");
    expect(drawn).toBe("use [STRIPE_KEY](t3-context://v1/secret/0) here");
  });
});
