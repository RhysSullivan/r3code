/// <reference lib="dom" />
import { expect } from "e2e";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { T3_HOME } from "../e2e.config.ts";
import { runPromise, test, WEB } from "./t3.ts";

const FOLDER = `${T3_HOME}/projects/weather-station`;

test(
  "A project opens at its newest message, another chat where it was left",
  WEB,
  async ({ t3, app, browser }) => {
    const project = await t3.project("demo");
    const messages = (about: string) =>
      Array.from({ length: 8 }, (_, index) =>
        [
          `${about} ${index + 1}.`,
          ...Array.from({ length: 14 }, () => "The sensor sends its data again."),
        ].join("\n\n"),
      );
    const [main, other] = await Promise.all([
      t3.thread({ project, title: "Weather chat", messages: messages("Report") }),
      t3.thread({ project, title: "Another chat", messages: messages("Note") }),
    ]);
    await runPromise(
      FileSystem.FileSystem.use((fs) =>
        fs.makeDirectory(FOLDER, { recursive: true }).pipe(
          Effect.andThen(
            fs.writeFileString(
              `${FOLDER}/project.json`,
              JSON.stringify({
                slug: "weather-station",
                name: "Weather Station",
                coordinatorThreadId: main.threadId,
                threadIds: [main.threadId],
                createdAt: "2026-01-01T00:00:00.000Z",
                updatedAt: "2026-01-01T00:00:00.000Z",
              }),
            ),
          ),
        ),
      ),
    );
    await using _project = {
      [Symbol.asyncDispose]: () =>
        runPromise(
          FileSystem.FileSystem.use((fs) => fs.remove(FOLDER, { recursive: true, force: true })),
        ),
    };
    await t3.open(other);

    /** How far the chat is from its end, once it has stood still for ten frames. */
    const fromEnd = () =>
      browser.evaluate(
        () =>
          new Promise<number>((resolve) => {
            let last = -1;
            let still = 0;
            const look = () => {
              const list = document.querySelector(".messages-timeline-scroll");
              const now = list
                ? Math.round(list.scrollHeight - list.clientHeight - list.scrollTop)
                : -1;
              still = now === last && now >= 0 ? still + 1 : 0;
              last = now;
              if (still === 10) resolve(now);
              else requestAnimationFrame(look);
            };
            requestAnimationFrame(look);
          }),
      );
    const scrollUp = async () => {
      await browser.mouse.move(700, 300);
      for (let step = 0; step < 6; step += 1) await browser.mouse.wheel(0, -400);
      expect(await fromEnd()).toBeGreaterThan(200);
    };
    const row = browser.locator('[data-project-row="weather-station"]');
    const otherRow = browser.locator(`[data-sidebar-row$=":${other.threadId}"]`);

    expect(await fromEnd()).toBeLessThan(5);
    await scrollUp();
    await row.click();
    await expect
      .poll(() => browser.evaluate(() => decodeURIComponent(location.pathname)))
      .toContain(main.threadId);
    expect(await fromEnd()).toBeLessThan(5);

    // Left higher up, and opened again.
    await scrollUp();
    await app.screenshot("project-left-scrolled-up");
    await otherRow.click();
    await expect
      .poll(() => browser.evaluate(() => decodeURIComponent(location.pathname)))
      .toContain(other.threadId);
    expect(await fromEnd()).toBeGreaterThan(200);
    await row.click();
    await expect
      .poll(() => browser.evaluate(() => decodeURIComponent(location.pathname)))
      .toContain(main.threadId);
    expect(await fromEnd()).toBeLessThan(5);

    // The project that is open already.
    await scrollUp();
    await row.click();
    await expect.poll(fromEnd).toBeLessThan(5);
    await app.screenshot("project-opened-again");
  },
);
