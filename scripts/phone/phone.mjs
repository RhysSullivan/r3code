#!/usr/bin/env node
/**
 * Shows a screen of the phone app in a headless browser, at the sizes of an iPhone Duo.
 * A plain Node script, because it also runs in a copy of the repository without installed dependencies.
 */
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { launch, openPhone, serve } from "./browser.mjs";
import { build } from "./build.mjs";
import { findDeps } from "./deps.mjs";
import * as nitro from "./nitro/screens.mjs";
import { buildNitro } from "./nitro/build.mjs";
import { FLOWS, POSES, SCREENS, sizeOf } from "./screens.mjs";

/** In a checkout with the owner's own scripts, a machine of theirs can do it faster. */
const elsewhere = new URL("../personal/phone-there.mjs", import.meta.url);
const there = NodeFS.existsSync(elsewhere) ? await import(elsewhere.href) : undefined;

const HELP = `node scripts/phone/phone.mjs [--app mobile|nitro] SCREEN [STEP...] [--pose folded,upright,sideways] [--theme dark,light] [--out DIR]
node scripts/phone/phone.mjs [--app nitro] check    opens every screen and plays that app's flows
node scripts/phone/phone.mjs [--app nitro] check groups chat    only these
node scripts/phone/phone.mjs --app nitro chat fold=sideways
node scripts/phone/phone.mjs --app nitro new type="First message"
node scripts/phone/phone.mjs [--app nitro] serve    keeps the page open here for a browser of your own (?open=t3code://threads/studio/thread-0)

node scripts/phone/phone.mjs --app nitro check --build 9 --here    as an app that is installed already, without the native parts that build 9 lacks

${there?.HELP ?? "It runs on this machine, with packages installed here or in a neighbouring copy."}

Mobile (default): ${Object.keys(SCREENS).join(", ")}.
Nitro: ${Object.keys(nitro.SCREENS).join(", ")}. Groups and notifications require a build with those pages.
Without --pose and --theme: every size, dark and light.
A size can also be any other, such as --pose 389x951: how a chat looks that has 389 points beside a list.
Steps are done in every size, each from a fresh start: pick="Recipe Box" (in the list)  tap="Back"  type="Half a reply"
  hold="Recipe Box" (its menu, in the list)  fold=folded  scroll=600  reveal="Recipe Box"
  drag="Lamp 120" (hold it in the list and move it down)  drag="150,60 150,200" (hold, slide and stay,
  counted from the right and the bottom)  drop=now
  finger="200,400 420,410" (touch and slide, counted from the left and the top)  lift=now  flick="200,400 320,405"
  list=open  see="text"  chat="text" (in the chat)  gone="text"  lacks="text" (nowhere on the page)  expect="list closed"  eval="document.title"

Both apps run their own code with a made-up machine. The bars, menus, sheets, switches, icons, text box
and safe areas approximate iOS. Nitro uses CSS flexbox, Inter and browser markdown, and lays out all list rows.
Unsupported native surfaces show their names. It can't show animations, the swipes of rows, the keyboard and
what moves with it, menus as iOS draws them, haptics, the camera, web views, the terminal or code colors.`;

const list = (value, all, what) => {
  const names = value?.split(",") ?? all;
  for (const name of names)
    if (!all.includes(name)) throw new Error(`There is no ${what} "${name}": ${all.join(", ")}.`);
  return names;
};

const describe = ({ list: side, chat, side: extra }, pose) => {
  if (!side) return chat ? `chat alone, ${chat.width} wide` : "one page";
  if (!chat || pose === "folded") return `list alone, ${side.width} wide`;
  const over = chat.left < side.left + side.width;
  return `list ${side.width} wide ${over ? "over" : "beside"} a chat ${chat.width} wide${extra ? `, side panel ${extra.width}` : ""}`;
};

/** All pictures on one, so that one look is enough. */
async function overview(browser, pictures, file) {
  const page = await browser.newPage({ viewport: { width: 1700, height: 800 } });
  const cells = pictures.map(
    ({ name, bytes }) =>
      `<figure><img src="data:image/png;base64,${bytes.toString("base64")}"><figcaption>${name}</figcaption></figure>`,
  );
  await page.setContent(
    `<style>body{margin:16px;background:#777;display:flex;flex-wrap:wrap;gap:16px;align-items:flex-start;font:16px sans-serif}figure{margin:0}img{display:block;height:560px;border-radius:14px}figcaption{padding:6px;color:#fff}</style>${cells.join("")}`,
  );
  await page.screenshot({ path: file, fullPage: true });
  await page.close();
}

async function show(name, steps, options, { browser, url }) {
  const screen = options.screens[name];
  const poses = options.pose?.split(",") ?? Object.keys(POSES);
  poses.forEach(sizeOf);
  const themes = list(options.theme, ["dark", "light"], "theme");
  const { out } = options;
  NodeFS.mkdirSync(out, { recursive: true });
  const shoot = async (pose) => {
    const phone = await openPhone(browser, url, { pose, theme: themes[0] });
    let failure;
    try {
      await phone.show(screen);
      for (const step of steps) await phone.step(step);
      await phone.settle();
    } catch (error) {
      failure = error.message;
    }
    const pictures = [];
    for (const theme of themes) {
      if (theme !== themes[0]) await phone.theme(theme);
      const file = NodePath.join(out, `${name}-${pose}-${theme}.png`);
      pictures.push({ name: `${pose}, ${theme}`, file, bytes: await phone.picture(file) });
    }
    const layout = describe(await phone.layout(), pose);
    const result = {
      pose,
      layout,
      pictures,
      failure,
      errors: phone.errors(),
      unanswered: await phone.unanswered(),
    };
    await phone.close();
    return result;
  };
  const results = await Promise.all(poses.map(shoot));
  for (const { pose, layout, pictures, failure } of results) {
    console.log(`${pose}: ${layout}${failure ? `\n  FAILED ${failure}` : ""}`);
    for (const { file } of pictures) console.log(`  ${file}`);
  }
  const pictures = results.flatMap((result) => result.pictures);
  if (pictures.length > 1) {
    const file = NodePath.join(out, `${name}-all.png`);
    await overview(browser, pictures, file);
    console.log(`all on one: ${file}`);
  }
  const errors = new Set(results.flatMap((result) => result.errors));
  for (const error of errors) console.log(`ERROR in the page: ${error}`);
  if (options.verbose)
    console.log(
      "Asked of the machine, but not made up:",
      [...new Set(results.flatMap((result) => result.unanswered))].join(", "),
    );
  return errors.size === 0 && results.every((result) => !result.failure);
}

async function check({ browser, url, screens, flows, isNitro, only }) {
  const jobs = [
    // One load per screen, folded through every size as in the hand, and it must be there in each.
    ...Object.entries(screens).map(([name, screen]) => ({
      title: name,
      screen,
      pose: "folded",
      steps: ["upright", "sideways", "folded"].flatMap((pose) => [`fold=${pose}`, "there"]),
    })),
    ...flows.map(({ screen, pose, steps }) => ({
      title: `${screen}, ${pose}: ${steps.join(", ")}`,
      screen: screens[screen],
      pose,
      steps,
    })),
  ].filter(({ title }) => only.length === 0 || only.includes(title.split(",")[0]));
  let failed = 0;
  const work = async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) {
      const phone = await openPhone(browser, url, { pose: job.pose, theme: "dark" });
      const problems = [];
      try {
        await phone.show(job.screen);
        for (const step of job.steps) {
          if (step === "there") await phone.expectThere(job.screen);
          else await phone.step(step);
        }
        // On a phone, an update that never reports one is taken back.
        if (isNitro && !(await phone.page.evaluate(() => globalThis.hasReportedScreen)))
          problems.push("the app did not report its first screen, see firstScreen.tsx");
      } catch (error) {
        const { width, height } = phone.page.viewportSize();
        problems.push(`at ${width}x${height}: ${error.message}`);
      }
      problems.push(...phone.errors());
      await phone.close();
      if (problems.length > 0) failed += 1;
      console.log(
        `${problems.length > 0 ? "FAIL" : "ok  "} ${job.title}${problems.map((problem) => `\n     ${problem}`).join("")}`,
      );
    }
  };
  await Promise.all(Array.from({ length: 4 }, work));
  if (failed > 0)
    console.log(
      `\n${failed} failed. See one: node scripts/phone/phone.mjs SCREEN. If the app is right, scripts/phone is what is out of date.`,
    );
  return failed === 0;
}

/** Set on a build machine: what was asked for in the copy this one is made of. */
const asked =
  process.env.PHONE_ARGS && JSON.parse(Buffer.from(process.env.PHONE_ARGS, "base64").toString());

async function main() {
  const flags = {
    app: { type: "string" },
    pose: { type: "string" },
    theme: { type: "string" },
    out: { type: "string" },
    port: { type: "string" },
    build: { type: "string" },
    here: { type: "boolean" },
    verbose: { type: "boolean" },
    help: { type: "boolean" },
  };
  const { values, positionals } = NodeUtil.parseArgs({
    args: asked || process.argv.slice(2),
    options: flags,
    allowPositionals: true,
  });
  const [requested, ...steps] = positionals;
  if (values.app && !["mobile", "nitro"].includes(values.app))
    throw new Error("Use --app mobile or --app nitro.");
  const isNitro = values.app === "nitro";
  const name = isNitro && requested === "new-chat" ? "new" : requested;
  const screens = isNitro ? { ...nitro.SCREENS } : SCREENS;
  const flows = isNitro ? nitro.FLOWS : FLOWS;
  if (values.help || !(name in screens || name === "check" || name === "serve")) {
    console.log(HELP);
    return values.help === true;
  }
  const start = performance.now();
  const seconds = () => `${((performance.now() - start) / 1000).toFixed(1)} s`;
  const out = asked
    ? "/tmp/out"
    : NodePath.resolve(
        values.out ?? NodePath.join(NodeOS.tmpdir(), `phone-${name}-${process.pid}`),
      );
  if (!asked && !values.here && there?.isWanted() && name !== "serve") {
    const ok = await there.runThere(process.argv.slice(2), out);
    console.log(
      `done in ${seconds()}. ${name === "check" ? "" : "This is not the phone: --help says what it can't show."}`,
    );
    return ok;
  }
  const deps = findDeps();
  const starting = name === "serve" ? undefined : launch(deps);
  starting?.catch(() => {});
  const built = await (isNitro ? buildNitro(deps, values.build) : build(deps));
  if (isNitro) {
    for (const [key, screen] of Object.entries(screens)) {
      // An older build has the screen without that part, and nothing there that would need it.
      if (built.lacks.includes(screen.needs)) screen.steps = screen.without;
      if (!screen.page || built.pages.has(screen.page)) continue;
      const reason = `${key} is unavailable. Nitro does not import ${screen.page} in this checkout.`;
      if (name === key) throw new Error(reason);
      if (name === "check") console.log(reason);
      delete screens[key];
      for (let i = flows.length - 1; i >= 0; i -= 1)
        if (flows[i].screen === key) flows.splice(i, 1);
    }
  }
  if (asked) NodeFS.writeFileSync("/tmp/built", "");
  console.log(
    `built in ${seconds()}: ${built.compiled} files compiled${built.builtLibraries ? ", and the libraries, which every copy shares from now on" : ""}`,
  );
  if (values.verbose && built.took) console.log(built.took);
  const server = await serve(built, Number(values.port ?? 0));
  if (name === "serve") {
    const sizes = Object.entries(POSES).map(
      ([pose, { width, height }]) => `${pose} ${width}x${height}`,
    );
    console.log(`${server.url}/ until you stop this command. Window sizes: ${sizes.join(", ")}`);
    return new Promise(() => {});
  }
  const browser = await starting;
  const ok =
    name === "check"
      ? await check({ browser, url: server.url, screens, flows, isNitro, only: steps })
      : await show(name, steps, { ...values, out, screens }, { browser, url: server.url });
  await browser.close();
  server.close();
  if (!asked)
    console.log(
      `done in ${seconds()}. ${name === "check" ? "" : "This is not the phone: --help says what it can't show."}`,
    );
  return ok;
}

try {
  process.exitCode = (await main()) ? 0 : 1;
} catch (error) {
  console.error(error.message);
  // The browser was started beside the build and would keep this alive.
  process.exit(1);
}
