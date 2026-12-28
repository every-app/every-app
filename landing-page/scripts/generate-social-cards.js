#!/usr/bin/env node

// Prerendered pages supply the visible heading via og:image:alt. Explore
// routes are served on demand, so generate their cards from the catalog.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BookOpen,
  ChartLine,
  FileText,
  LayoutGrid,
  Mic,
  ShieldCheck,
  SquareTerminal,
  WandSparkles,
} from "lucide-react";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { render } from "takumi-js";
import { Renderer } from "takumi-js/node";
import { runnerImport } from "vite";
import {
  directoryCards,
  directoryImage,
  listingImage,
} from "../src/explore/cards.ts";
import { key, seeds } from "../src/explore/catalog.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DIST_DIR = join(__dirname, "../dist/client");
// Load the site's TSX illustrations without starting the site or its Worker.
const {
  module: { artwork },
} = await runnerImport(join(__dirname, "card-art.tsx"), {
  configFile: false,
  esbuild: { jsx: "automatic" },
});

function readMeta(html, property) {
  const match = html.match(
    new RegExp(`<meta property="${property}" content="([^"]*)"`),
  );
  return match ? decodeEntities(match[1]) : null;
}

// React escapes attribute values with exactly these entities.
function decodeEntities(value) {
  return value
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

const renderer = new Renderer();
for (const font of ["instrument", "geist"]) {
  await renderer.registerFont(
    readFileSync(join(__dirname, `../public/home/${font}.woff2`)),
  );
}

const svgSource = (svg) =>
  "data:image/svg+xml;base64," + Buffer.from(svg).toString("base64");
const tree = svgSource(
  readFileSync(join(__dirname, "../public/home/everyapp.svg"), "utf8").replace(
    "currentColor",
    "#fafbfd",
  ),
);
const sections = {
  apps: ["App directory", LayoutGrid, "build"],
  skills: ["Skill directory", WandSparkles, "terminal"],
  docs: ["Documentation", BookOpen, "book"],
  agent: ["Agent documentation", SquareTerminal, "terminal"],
  blog: ["EveryApp Blog", FileText, "form"],
  privacy: ["How we handle your data", ShieldCheck, "lock"],
  scribe: ["AI meeting notes for Mac", Mic, "scribe"],
  hawk: ["PostHog alternative", ChartLine, "hawk"],
};

function label(text, style) {
  return h(
    "div",
    { style: { position: "absolute", lineHeight: 1, ...style } },
    text,
  );
}

function image(src, left, top, width, height) {
  return h("img", {
    src,
    width,
    height,
    style: { position: "absolute", left, top },
  });
}

async function headline(text) {
  // Size real glyphs so long headings wrap and app names stay in one piece.
  const style = {
    width: 668,
    fontFamily: "Instrument Sans",
    fontWeight: 650,
    lineHeight: 1,
    textWrap: "balance",
    overflowWrap: "normal",
  };
  for (let size = 102; size >= 40; size -= 2) {
    style.fontSize = size;
    style.letterSpacing = -size * 0.04;
    const { height, runs } = await renderer.measure({
      type: "text",
      text,
      style,
    });
    if (height <= 268 && runs.every((run) => run.width <= style.width)) {
      return label(text, { ...style, left: 60, top: 304 - height / 2 });
    }
  }
  throw new Error("Share card heading is too long: " + text);
}

async function writeCard(pathname, title, section, item) {
  const [footer, Icon, drawing] = sections[section];
  const icon = svgSource(
    renderToStaticMarkup(h(Icon, { color: "#d5dae1", strokeWidth: 1.8 })),
  );
  const card = h(
    "div",
    {
      style: {
        position: "relative",
        width: 1200,
        height: 630,
        backgroundColor: "#080a0d",
        color: "#fafbfd",
        fontFamily: "Instrument Sans",
      },
    },
    image(tree, 62, 53, 36, 51),
    label("EveryApp", {
      left: 109,
      top: 57,
      fontSize: 46,
      fontWeight: 660,
      letterSpacing: -2.1,
    }),
    label("everyapp.com", {
      right: 64,
      fontFamily: "Geist",
      top: 65,
      fontSize: 33,
      letterSpacing: -1.1,
      color: "#c9cfd8",
    }),
    h("div", {
      style: {
        position: "absolute",
        left: 64,
        top: 139,
        width: 1072,
        height: 2,
        backgroundColor: "#2b3037",
      },
    }),
    await headline(title),
    image(artwork(pathname, title, drawing, item), 738, 171, 400, 360),
    image(icon, 60, 481, 62, 62),
    label(footer, {
      left: 140,
      top: 489,
      fontSize: 46,
      fontWeight: 540,
      letterSpacing: -1.7,
      color: "#d5dae1",
    }),
  );
  const png = await render(card, {
    renderer,
    width: 1200,
    height: 630,
    format: "png",
    emoji: "from-font",
  });
  const outFile = join(DIST_DIR, pathname);
  mkdirSync(dirname(outFile), { recursive: true });
  writeFileSync(outFile, png);
}

for (const name of Object.keys(directoryCards)) {
  const { path, alt } = directoryImage(name);
  const skill = name === "skills" || name === "submit-skill";
  await writeCard(path, alt, skill ? "skills" : "apps");
}
for (const item of seeds) {
  const { path, alt } = listingImage(key(item), item);
  await writeCard(path, alt, item.kind, item);
}

function sectionFor(path) {
  if (path === "/og/privacy.png") return "privacy";
  if (path === "/og/openscribe.png") return "scribe";
  if (path === "/og/openhawk.png") return "hawk";
  if (path === "/og/blogs.png" || path.startsWith("/og/blogs/")) return "blog";
  if (path === "/og/docs/agent.png" || path.startsWith("/og/docs/agent/"))
    return "agent";
  return "docs";
}

const cards = new Map();
for (const file of readdirSync(DIST_DIR, { recursive: true })) {
  if (!file.endsWith(".html")) continue;
  const html = readFileSync(join(DIST_DIR, file), "utf8");
  const image = readMeta(html, "og:image");
  const title = readMeta(html, "og:image:alt");
  if (!image || !title) continue;
  const { pathname } = new URL(image);
  // The original homepage card ships unchanged from public/og/.
  if (pathname.startsWith("/og/") && pathname !== "/og/home.png") {
    cards.set(pathname, title);
  }
}

for (const [pathname, title] of cards) {
  await writeCard(pathname, title, sectionFor(pathname));
}

console.log(
  `Generated ${Object.keys(directoryCards).length + seeds.length} directory and ${cards.size} title cards`,
);
