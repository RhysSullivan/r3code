/// <reference lib="dom" />
import { expect } from "e2e";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { T3_HOME } from "../e2e.config.ts";
import { runPromise, test, WEB } from "./t3.ts";

const NAMES = ["Apple", "Berry", "Cherry", "Date"] as const;
const slugOf = (name: string) => `drag-${name.toLowerCase()}`;
const folderOf = (name: string) => `${T3_HOME}/projects/${slugOf(name)}`;

const makeProjects = FileSystem.FileSystem.use((fs) =>
  Effect.forEach(NAMES, (name) =>
    fs.makeDirectory(folderOf(name), { recursive: true }).pipe(
      Effect.andThen(
        fs.writeFileString(
          `${folderOf(name)}/project.json`,
          JSON.stringify({
            slug: slugOf(name),
            name,
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
          }),
        ),
      ),
    ),
  ),
);
const removeProjects = FileSystem.FileSystem.use((fs) =>
  Effect.forEach(
    [...NAMES.map(folderOf), `${T3_HOME}/userdata/topic-project-order.json`],
    (path) => fs.remove(path, { recursive: true, force: true }),
    { discard: true },
  ),
);

test("A dragged project stays where it was dropped", WEB, async ({ t3, app, browser }) => {
  await t3.project("demo");
  await runPromise(makeProjects);
  await using _projects = { [Symbol.asyncDispose]: () => runPromise(removeProjects) };
  await t3.open("/");

  const row = (name: string) => browser.locator(`[data-project-row="${slugOf(name)}"]`);
  const names = () =>
    browser.evaluate(() =>
      [...document.querySelectorAll("[data-project-row]")].map((item) => item.textContent),
    );
  const slot = browser.locator("[data-project-drop-slot]");
  const topOf = (selector: string) =>
    browser.evaluate(
      (query) => document.querySelector(query)!.getBoundingClientRect().top,
      selector,
    );
  /** Holds one project over another, and answers with how far the marked slot is from it. */
  const hold = async (name: string, over: string) => {
    const from = await topOf(`[data-project-row="${slugOf(name)}"]`);
    const to = await topOf(`[data-project-row="${slugOf(over)}"]`);
    await browser.mouse.move(80, from + 14);
    await browser.mouse.down();
    for (let step = 1; step <= 8; step += 1) {
      await browser.mouse.move(80, from + 14 + ((to - from) * step) / 8);
    }
    await slot.waitFor();
    return Math.abs((await topOf("[data-project-drop-slot]")) - to);
  };
  await row("Date").waitFor();
  expect(await names()).toEqual(["Apple", "Berry", "Cherry", "Date"]);

  const atRest = await topOf(`[data-project-row="${slugOf("Date")}"]`);
  expect(await hold("Date", "Berry")).toBeLessThan(1);
  await app.screenshot("project-held-over-its-new-place");
  await browser.keyboard.press("Escape");
  await slot.waitFor({ state: "detached" });
  await browser.mouse.up();
  expect(await names()).toEqual(["Apple", "Berry", "Cherry", "Date"]);
  // Rows glide back, and one picked up on the way would be measured where it is not.
  await expect.poll(() => topOf(`[data-project-row="${slugOf("Date")}"]`)).toBe(atRest);

  await hold("Date", "Berry");
  await browser.mouse.up();
  await slot.waitFor({ state: "detached" });
  await expect.poll(names).toEqual(["Apple", "Date", "Berry", "Cherry"]);
  // The drop did not also open the project.
  expect(await browser.evaluate(() => location.pathname)).not.toContain("topic-projects");
  await t3.open("/");
  await row("Date").waitFor();
  expect(await names()).toEqual(["Apple", "Date", "Berry", "Cherry"]);
  await app.screenshot("order-after-reload");

  await row("Cherry").tap();
  await expect
    .poll(() => browser.evaluate(() => location.pathname))
    .toContain(`/${slugOf("Cherry")}`);
});
