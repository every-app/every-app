#!/usr/bin/env node
// Screenshot a set of app states at several widths and both themes.
//
//   node .agents/skills/design-pass/scripts/shoot.mjs --set .agents/skills/design-pass/scripts/sets/onboarding.mjs \
//     --base http://localhost:3261 --out ~/.cache/gateway-design/r1 \
//     [--only name,name] [--widths 1280,390] [--themes dark,light] [--scale 2]
//     [--prefix empty-] [--auth dir | --storage state.json]
//
// A set is a module whose default export is an array of shots:
//   { name, path, wait?: selector | ms, run?: async (page) => void,
//     full?: boolean, widths?: number[], themes?: string[], as?: role }
// `as` picks the signed-in person: `<--auth dir>/<role>.json`. `full` grows
// the window to the page's inner scroller, since the app shell scrolls
// inside itself.
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => {
    if (a.startsWith("--"))
      acc.push([
        a.slice(2),
        all[i + 1]?.startsWith("--") ? "1" : (all[i + 1] ?? "1"),
      ]);
    return acc;
  }, []),
);
const base = args.base ?? "http://localhost:3261";
const out = path.resolve(args.out ?? "shots");
const widths = (args.widths ?? "1280,390").split(",").map(Number);
const themes = (args.themes ?? "dark,light").split(",");
// A theme is part of each file name too, so only the two there are.
const badTheme = themes.find((theme) => theme !== "dark" && theme !== "light");
if (badTheme !== undefined) {
  console.error(
    `--themes takes dark and light, not ${JSON.stringify(badTheme)}`,
  );
  process.exit(1);
}
const scale = Number(args.scale ?? 1);
const only = args.only ? new Set(args.only.split(",")) : null;
// `as` on a shot picks the signed-in person: `<--auth dir>/<role>.json`
// (owner when left out, "none" for a signed-out visitor).
const storageFor = (as = "owner") => {
  if (as === "none") return undefined;
  const file = args.auth ? path.join(args.auth, `${as}.json`) : args.storage;
  return file && fs.existsSync(file) ? file : undefined;
};

const set = (await import(pathToFileURL(path.resolve(args.set)).href)).default;
// Shot names and --prefix become file names in --out: letters, digits, dots,
// dashes and underscores only, so a set can't write outside it.
const names = set.map((shot) => shot.name);
if (args.prefix) names.push(args.prefix);
const unsafe = names.find(
  (name) =>
    typeof name !== "string" || !/^[\w.-]+$/.test(name) || name.includes(".."),
);
if (unsafe !== undefined) {
  console.error(`Unsafe shot name or --prefix: ${JSON.stringify(unsafe)}`);
  process.exit(1);
}
// Every page stays on --base: a shot path must start with "/" and resolve to
// the same origin, and the page must still be there after redirects and the
// shot's own steps, so a set can't point the browser (and the signed-in
// session) at another site.
const origin = new URL(base).origin;
function pageUrl(shotPath) {
  const url =
    typeof shotPath === "string" && shotPath.startsWith("/")
      ? new URL(base + shotPath)
      : null;
  if (url?.origin !== origin)
    throw new Error(`Shot path leaves ${origin}: ${JSON.stringify(shotPath)}`);
  return url.href;
}
const onBase = (page) => new URL(page.url()).origin === origin;
function assertOnBase(page) {
  if (!onBase(page)) throw new Error(`Left ${origin} for ${page.url()}`);
}
try {
  for (const shot of set) pageUrl(shot.path);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
fs.mkdirSync(out, { recursive: true });

/** The app shell scrolls inside itself: make the window as tall as its content. */
async function growToContent(page) {
  const size = page.viewportSize();
  const extra = await page.evaluate(() => {
    let most = 0;
    for (const el of document.querySelectorAll("*")) {
      const s = getComputedStyle(el);
      if (
        /(auto|scroll)/.test(s.overflowY) &&
        el.scrollHeight > el.clientHeight + 1
      )
        most = Math.max(most, el.scrollHeight - el.clientHeight);
    }
    return most;
  });
  if (extra > 0) {
    await page.setViewportSize({
      width: size.width,
      height: Math.min(size.height + extra + 8, 6000),
    });
    await page.waitForTimeout(300);
  }
}

const failures = [];
const browser = await chromium.launch();
try {
  for (const theme of themes) {
    // One desktop and one phone context per signed-in person. Phone widths
    // render as a phone: touch, coarse pointer, mobile viewport, so
    // touch-only rules (16px inputs, larger hit areas) show in the shots.
    const contexts = new Map();
    const contextFor = async (as, phone) => {
      const key = `${as ?? "owner"}:${phone}`;
      if (!contexts.has(key))
        contexts.set(
          key,
          await browser.newContext({
            colorScheme: theme,
            deviceScaleFactor: scale,
            viewport: phone
              ? { width: 390, height: 844 }
              : { width: 1280, height: 860 },
            isMobile: phone,
            hasTouch: phone,
            storageState: storageFor(as),
            reducedMotion: "reduce",
          }),
        );
      return contexts.get(key);
    };
    for (const shot of set) {
      if (only && !only.has(shot.name)) continue;
      if (shot.themes && !shot.themes.includes(theme)) continue;
      for (const width of shot.widths ?? widths) {
        const page = await (await contextFor(shot.as, width < 600)).newPage();
        await page.setViewportSize({
          width,
          height: width < 600 ? 844 : (shot.height ?? 860),
        });
        const file = path.join(
          out,
          `${args.prefix ?? ""}${shot.name}-${width}-${theme}.png`,
        );
        try {
          await page.goto(pageUrl(shot.path), {
            waitUntil: "networkidle",
            timeout: 45000,
          });
          assertOnBase(page);
          if (typeof shot.wait === "string")
            await page.waitForSelector(shot.wait, { timeout: 15000 });
          else await page.waitForTimeout(shot.wait ?? 600);
          // The app renders on the client after its code loads (slow under the
          // dev server): wait for a heading before judging the page.
          await page
            .waitForFunction(() => document.querySelector("h1, h2"), null, {
              timeout: 15000,
            })
            .catch(() => {});
          // Let first loads settle: wait (up to 12s) until no skeleton is showing.
          await page
            .waitForFunction(
              () =>
                !document.querySelector(
                  ".o-skeleton, .o-skel, .o-ghost, .animate-pulse, [data-slot=skeleton], [aria-busy=true]",
                ),
              null,
              { timeout: 12000 },
            )
            .catch(() => {});
          // And (up to 8s) until every image has loaded or failed, so a shot
          // never catches an icon mid-load.
          await page
            .waitForFunction(
              () => [...document.images].every((image) => image.complete),
              null,
              { timeout: 8000 },
            )
            .catch(() => {});
          if (shot.run) await shot.run(page, { width, theme });
          assertOnBase(page);
          await page.waitForTimeout(250);
          if (shot.full) await growToContent(page);
          await page.screenshot({ path: file, fullPage: shot.full ?? false });
          process.stdout.write(`ok   ${path.basename(file)}\n`);
        } catch (err) {
          failures.push(
            `${shot.name}-${width}-${theme}: ${err.message.split("\n")[0]}`,
          );
          if (onBase(page))
            await page.screenshot({ path: file }).catch(() => {});
          process.stdout.write(
            `FAIL ${path.basename(file)} ${err.message.split("\n")[0]}\n`,
          );
        }
        await page.close();
      }
    }
    for (const context of contexts.values()) await context.close();
  }
} finally {
  await browser.close();
}
if (failures.length) {
  console.log(`\n${failures.length} failed:\n` + failures.join("\n"));
  process.exitCode = 1;
}
