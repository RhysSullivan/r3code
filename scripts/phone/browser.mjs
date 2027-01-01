/** Opens the page in a headless browser, does what a finger would, and takes pictures. */
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";
import { requireFrom } from "./deps.mjs";
import { sizeOf } from "./screens.mjs";

const TYPES = {
  ".js": "text/javascript",
  ".css": "text/css",
  ".ttf": "font/ttf",
  ".woff2": "font/woff2",
};
const HTML = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<link rel="icon" href="data:,"><style>@layer rnw, properties, theme, base, components, utilities;</style>
<link rel="stylesheet" href="/phone.css"></head><body><div id="root"></div><script type="module" src="/app/main.js"></script></body></html>`;

/** Serves the built page on this machine alone. */
export function serve({ app, vendor, css }, port = 0) {
  const fileOf = (url) => {
    if (url === "/phone.css") return css;
    const [, folder, name] = /^\/(app|v)\/([\w.-]+)$/.exec(url) ?? [];
    return folder && NodePath.join(folder === "app" ? app : vendor, name);
  };
  const server = NodeHttp.createServer((request, response) => {
    const { pathname } = new URL(request.url, "http://phone");
    const file = fileOf(pathname);
    if (!file) return response.writeHead(200, { "content-type": "text/html" }).end(HTML);
    NodeFS.readFile(file, (error, bytes) =>
      error
        ? response.writeHead(404).end()
        : response
            .writeHead(200, { "content-type": TYPES[NodePath.extname(file)] ?? "text/plain" })
            .end(bytes),
    );
  });
  return new Promise((resolve) =>
    server.listen(port, "127.0.0.1", () =>
      resolve({ url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() }),
    ),
  );
}

export const launch = (deps) =>
  requireFrom(deps, "scripts")("playwright-core").chromium.launch({ headless: true });

export const addressOf = (screen) => {
  const query = new URLSearchParams();
  if (screen.prefs) query.set("prefs", JSON.stringify(screen.prefs));
  if (screen.open) query.set("open", `t3code://${screen.open.slice(1)}`);
  return `/?${query}`;
};

/** Runs in the page: what a person sees of it, not what is laid out under something else. */
const inPage = () => {
  const visible = (element) =>
    element.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  /** The topmost thing at the middle of a match, which is what a finger there would hit. */
  const spot = (element) => {
    const box = element.getBoundingClientRect();
    const [left, right] = [Math.max(box.left, 0), Math.min(box.right, innerWidth)];
    const [top, bottom] = [Math.max(box.top, 0), Math.min(box.bottom, innerHeight)];
    if (right - left < 2 || bottom - top < 2) return undefined;
    const point = { x: (left + right) / 2, y: (top + bottom) / 2 };
    const hit = document.elementFromPoint(point.x, point.y);
    return hit && (element.contains(hit) || hit.contains(element)) ? point : undefined;
  };
  /** Everywhere, or only in the part of the page with this test id. */
  const matches = (text, part) =>
    [...document.querySelectorAll(part ? `[data-testid="${part}"] *` : "body *")].filter(
      (element) => {
        if (element.getAttribute("aria-label") === text) return visible(element);
        const own =
          element.matches("input,textarea") && typeof element.value === "string"
            ? element.value
            : [...element.childNodes]
                .filter((node) => node.nodeType === 3)
                .map((node) => node.data)
                .join("");
        return own.includes(text) && visible(element);
      },
    );
  const width = (id) => {
    const element = [...document.querySelectorAll(`[data-testid="${id}"]`)].find(visible);
    const box = element?.getBoundingClientRect();
    return box && { left: Math.round(box.left), width: Math.round(box.width) };
  };
  globalThis.phone = {
    spot: (text, part) => matches(text, part).map(spot).find(Boolean),
    /** Scrolls to what is further down, as a person looking for it would. */
    reveal: (text, part) =>
      matches(text, part).some(spot) ||
      matches(text, part)[0]?.scrollIntoView({ block: "center", behavior: "instant" }),
    exists: (text, part) => matches(text, part).length > 0,
    /** How many pieces of text a person sees, without the clock. */
    texts: () =>
      [...document.querySelectorAll("body *")].filter(
        (element) =>
          [...element.childNodes].some((node) => node.nodeType === 3 && node.data.trim()) &&
          !element.closest('[data-testid="status"]') &&
          visible(element) &&
          spot(element),
      ).length,
    layout: () => ({
      list: width("sidebar-column"),
      chat: width("detail-column"),
      side: width("inspector-column"),
    }),
    quiet: (ms, longest) =>
      new Promise((resolve) => {
        let timer = setTimeout(resolve, ms);
        const observer = new MutationObserver(() => {
          clearTimeout(timer);
          timer = setTimeout(resolve, ms);
        });
        observer.observe(document.body, {
          subtree: true,
          childList: true,
          characterData: true,
          attributes: true,
        });
        setTimeout(resolve, longest);
      }),
  };
};

/** How long a page may take to open on a busy machine, and what comes after on an open one. */
const SLOWEST = 30_000;
const SLOW = 10_000;
/** The column with the list, also where it is the whole page. */
const LIST = "sidebar-column";

export async function openPhone(browser, url, { pose, theme }) {
  const context = await browser.newContext({
    viewport: sizeOf(pose),
    deviceScaleFactor: 2,
    hasTouch: true,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  await context.addInitScript(inPage);
  // A notice such as Undo hides itself after five seconds. A busy machine takes longer for the steps
  // up to the tap on it, so here it stays for a minute.
  await context.addInitScript(() => {
    const later = window.setTimeout.bind(window);
    window.setTimeout = (run, ms, ...rest) => later(run, ms === 5000 ? 60_000 : ms, ...rest);
  });
  // The made-up pictures of page/chats.js, as large as their name says.
  await context.route("http://phone.invalid/api/assets/**", (route) => {
    const name = decodeURIComponent(new URL(route.request().url()).pathname.split("/").pop());
    const [, width = 1200, height = 900] = /-(\d+)x(\d+)/.exec(name) ?? [];
    const hue = [...name].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) % 360, 7);
    return route.fulfill({
      contentType: "image/svg+xml",
      headers: { "access-control-allow-origin": "*" },
      body: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="hsl(${hue} 45% 55%)"/><circle cx="50%" cy="50%" r="25%" fill="hsl(${hue} 60% 80%)"/></svg>`,
    });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(SLOWEST);
  const errors = new Set();
  let isOpen = false;
  page.on("pageerror", (error) =>
    errors.add(
      String(error.stack || error.message || error)
        .split("\n")
        .slice(0, 4)
        .join("\n"),
    ),
  );
  page.on(
    "console",
    (message) =>
      message.type() === "error" &&
      errors.add(message.text().split("\n").slice(0, 4).join("\n").slice(0, 700)),
  );
  const session = await context.newCDPSession(page);
  const settle = () =>
    page.evaluate(
      async () => (await phone.quiet(250, 3000), await document.fonts.ready, undefined),
    );
  /** Waits for `test` in the page. A page that has thrown gets a few seconds more, not all of them. */
  const wait = async (test, ...values) => {
    const start = Date.now();
    while (Date.now() - start < (errors.size > 0 ? 4000 : isOpen ? SLOW : SLOWEST)) {
      if (await page.evaluate(test, values)) return true;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return false;
  };
  const until = async (text, wanted, part) => {
    if (await wait(([t, w, p]) => Boolean(phone.spot(t, p)) === w, text, wanted, part)) return;
    const shown = (await page.evaluate(() => document.body.innerText))
      .replace(/\s+/g, " ")
      .slice(0, 300);
    throw new Error(
      `"${text}" ${wanted ? "never showed" : "stayed on the screen"}. The page says: ${shown || "nothing"}`,
    );
  };
  const listState = async () =>
    (await page.evaluate(() => phone.layout().list)) ? "open" : "closed";
  const tap = async (text, part, options) => {
    await wait(([t, p]) => phone.exists(t, p), text, part);
    await page.evaluate(([t, p]) => void phone.reveal(t, p), [text, part]);
    await until(text, true, part);
    await settle();
    const point = await page.evaluate(([t, p]) => phone.spot(t, p), [text, part]);
    if (!point) throw new Error(`"${text}" went away before it could be tapped.`);
    await page.mouse.click(point.x, point.y, options);
  };
  const touch = (type, point, seconds) =>
    session.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: point ? [point] : [],
      ...(seconds === undefined ? {} : { timestamp: seconds }),
    });
  const slide = async (value, { steps: count, every }) => {
    const points = value.split(" ").map((point) => point.split(",").map(Number));
    if (points.length !== 2 || points.flat().some((number) => !Number.isFinite(number)))
      throw new Error('It takes two points, such as "40,300 240,300".');
    const [[fromX, fromY], [toX, toY]] = points;
    // Its own clock, so that a busy machine doesn't make the finger slow.
    const start = Date.now() / 1000;
    const end = start + (count * every) / 1000;
    await touch("touchStart", { x: fromX, y: fromY }, start);
    for (let step = 1; step <= count; step += 1) {
      await new Promise((resolve) => setTimeout(resolve, every));
      const x = fromX + ((toX - fromX) * step) / count;
      const y = fromY + ((toY - fromY) * step) / count;
      await touch("touchMove", { x, y }, start + (step * every) / 1000);
    }
    return end;
  };
  const steps = {
    tap: (text) => tap(text),
    reveal: async (text) => {
      await page.evaluate((t) => void phone.reveal(t), text);
      await until(text, true);
    },
    // The chat beside the list can show the same words.
    pick: (text) => tap(text, LIST),
    // A right click stands in for the long press.
    hold: (text) => tap(text, LIST, { button: "right" }),
    // "Lamp 120" holds it and moves it 120 down. "60,40 60,200" goes from one point to another,
    // counted from the right and the bottom. Both stay there until `drop=1`.
    drag: async (value) => {
      if (/^\d+,\d+ \d+,\d+$/.test(value)) {
        const { width, height } = page.viewportSize();
        const [from, to] = value.split(" ").map((point) => point.split(",").map(Number));
        await page.mouse.move(width - from[0], height - from[1]);
        await page.mouse.down();
        await new Promise((resolve) => setTimeout(resolve, 400));
        await page.mouse.move(width - to[0], height - to[1]);
        return;
      }
      const [, text, by] = /^(.*) (-?\d+)$/.exec(value);
      await tap(text, LIST, { button: "middle" });
      const point = await page.evaluate(([t, p]) => phone.spot(t, p), [text, LIST]);
      await page.mouse.move(point.x, point.y);
      await page.mouse.down();
      await new Promise((resolve) => setTimeout(resolve, 600));
      await page.mouse.move(point.x, point.y + Number(by), { steps: 12 });
    },
    drop: () => page.mouse.up(),
    // A finger goes down on one point, slides to the other and stays there until `lift=1`. Both are
    // counted from the left and the top: "40,300 240,300".
    finger: async (value) => void (await slide(value, { steps: 12, every: 16 })),
    lift: () => touch("touchEnd"),
    flick: async (value) => {
      await touch("touchEnd", undefined, await slide(value, { steps: 4, every: 12 }));
    },
    type: async (text) => {
      if (!(await page.evaluate(() => document.activeElement?.matches("textarea,input"))))
        await page.locator('[data-testid="composer"]:visible').first().click();
      await page.keyboard.type(text);
    },
    fold: async (to) => {
      await page.setViewportSize(sizeOf(to));
    },
    see: (text) => until(text, true),
    chat: (text) => until(text, true, "detail-column"),
    gone: (text) => until(text, false),
    /** Nowhere on the page, further down included. */
    lacks: async (text) => {
      if (await page.evaluate((t) => phone.exists(t), text)) throw new Error(`"${text}" is there.`);
    },
    scroll: async (by) => {
      const { width, height } = page.viewportSize();
      await page.mouse.move(width / 4, height / 2);
      await page.mouse.wheel(0, Number(by));
    },
    eval: async (code) => console.log(JSON.stringify(await page.evaluate(code), null, 1)),
    list: async (wanted) => {
      if ((await listState()) !== wanted)
        await steps.tap(wanted === "open" ? "Show sidebar" : "Hide sidebar");
    },
    expect: async (wanted) => {
      if (!/^list (open|closed)$/.test(wanted))
        throw new Error('It can be "list open" or "list closed".');
      const state = await listState();
      if (wanted !== `list ${state}`) throw new Error(`The list is ${state}.`);
    },
  };
  const unfolded = () => page.viewportSize().width >= 600;
  /** Whether the page has all this, further down counts too. Throws when it doesn't come. */
  const expectAll = async (texts = [], part) => {
    for (const text of texts)
      if (!(await wait(([t, p]) => phone.exists(t, p), text, part))) await until(text, true, part);
  };
  return {
    page,
    errors: () => [...errors],
    async show(named) {
      const screen = { ...named, ...(unfolded() ? named.unfolded : {}) };
      await page.goto(url + addressOf(screen), { waitUntil: "commit" });
      await expectAll(screen.see);
      isOpen = true;
      if (unfolded() && named.unfolded) return this.expectInList(named);
      for (const step of screen.steps ?? []) await this.step(step);
    },
    /**
     * Brings the list to what the screen is about. The app may be on its way there by itself, and
     * then a tap on the section's title folds it away: so this looks first, and once more after it.
     */
    async expectInList({ see, unfolded: { way } }) {
      await this.step("list=open");
      const inSight = () => page.evaluate(([t, p]) => Boolean(phone.spot(t, p)), [see[0], LIST]);
      for (let left = 3; left > 0 && way && !(await inSight()); left -= 1) {
        // An open section whose title is already in sight does not move: a person scrolls down.
        if (left < 3 && (await page.evaluate(([t, p]) => phone.exists(t, p), [see[0], LIST])))
          await page.evaluate(([t, p]) => void phone.reveal(t, p), [see[0], LIST]);
        else await this.step(way);
      }
      await expectAll(see, LIST);
    },
    /** After folding once more: what the screen is about must show. */
    async expectThere(screen) {
      if (!screen.unfolded) return expectAll(screen.see);
      if (unfolded()) return this.expectInList(screen);
      if (screen.refolded) return expectAll(screen.refolded);
      // Folded again, the app opens the page with the row that was at the top, so any will do.
      if (!(await wait(() => phone.texts() > 4))) throw new Error("The page is as good as empty.");
    },
    async step(text) {
      const [, name, value] = /^(\w+)=([\s\S]+)$/.exec(text) ?? [];
      if (!steps[name])
        throw new Error(
          `"${text}" is no step. Steps are ${Object.keys(steps).join(", ")}, such as tap="Recipe Box".`,
        );
      try {
        await steps[name](value);
      } catch (error) {
        throw new Error(`${text}: ${error.message}`, { cause: error });
      }
      await settle();
    },
    settle,
    layout: () => page.evaluate(() => phone.layout()),
    unanswered: () => page.evaluate(() => [...(globalThis.phoneMissing ?? [])]),
    theme: async (to) => {
      await page.emulateMedia({ colorScheme: to });
      await settle();
    },
    async picture(file) {
      const { data } = await session.send("Page.captureScreenshot", { format: "png" });
      const bytes = Buffer.from(data, "base64");
      NodeFS.writeFileSync(file, bytes);
      return bytes;
    },
    close: () => context.close(),
  };
}
