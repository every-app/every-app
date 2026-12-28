// Match public/og/home.png, including the app illustrations used on the site.
import { renderToStaticMarkup } from "react-dom/server";
import { appCatalog, starterFor, type Starter } from "../src/home/apps";
import { Print } from "../src/home/print";
import { seeds, type Listing } from "../src/explore/catalog";

const foreground = "#fafbfd";
const paper = "#101216";

function repeat(n: number, draw: (i: number) => string) {
  return Array.from({ length: n }, (_, i) => draw(i)).join("");
}

// Extra subjects use the same coordinates as the homepage prints.
const drawings = {
  plane: `<path d="M-54-9L53-40L17 44L-10 20L-27 33L-24 3Z M-24 3L53-40L-17 14L-27 33 M-17 14L-10 20"/>
    <g stroke="currentColor">
      ${repeat(10, (i) => `<path d="M${-12 + i * 3} ${14 + i * 2.6}L${48 - i * 3.2} ${-32 + i * 7.3}"/>`)}
    </g>`,
  book: [1, -1]
    .map(
      (flip) => `<g transform="scale(${flip} 1)">
    ${repeat(4, (i) => `<path fill="${paper}" d="M0-26 Q22-39 ${52 - i * 3} -34V${34 - i * 3} Q24 ${30 - i * 3} 0 ${42 - i * 3}Z"/>`)}
    <path fill="${paper}" d="M0-26Q20-40 40-40V21Q20 22 0 33Z"/>
    <g stroke="currentColor">
      ${repeat(10, (i) => `<path transform="translate(0 ${i * 4.5})" d="M6-22Q18-29 34-32"/>`)}
    </g></g>`,
    )
    .join(""),
  terminal: `<rect x="-50" y="-38" width="100" height="76" rx="6"/>
    <path d="M-50-22H50 M-43-30h4m4 0h4m4 0h4" stroke-width="2"/>
    <g stroke="currentColor">
      ${repeat(5, (i) => `<path transform="translate(${i * 3} 0)" d="M-32-8L-15 8L-32 24"/>`)}
    </g>
    <path d="M8 17H33M8 20H33M8 23H33"/>`,
  link: `<g transform="rotate(-32)" stroke-linecap="round">
    ${[0, 180]
      .map(
        (
          angle,
        ) => `<g transform="rotate(${angle})" stroke="${angle ? "currentColor" : foreground}">
      ${repeat(5, (i) => {
        const r = 24 - i * 2.7;
        return `<path d="M${r - 6} 0A${r} ${r} 0 0 0 -6 ${-r}H-33a${r} ${r} 0 0 0 0 ${2 * r}H-16"/>`;
      })}
    </g>`,
      )
      .join("")}
  </g>`,
  lock: `<rect x="-35" y="-7" width="70" height="51" rx="6"/>
    <g stroke="currentColor">${repeat(5, (i) => {
      const r = 25 - i * 2.8;
      return `<path d="M${-r}-7V-20a${r} ${r} 0 0 1 ${2 * r} 0V-7"/>`;
    })}</g>
    <circle cy="14" r="6"/><path d="M0 20v11" stroke-width="3"/>`,
};

type Drawing =
  | keyof typeof drawings
  | Starter["id"]
  | "form"
  | "build"
  | "billing"
  | "support";
type Art = Drawing | [Drawing, Drawing, Drawing];

const colors: Record<Drawing, string> = {
  seo: "#7decbb",
  crm: "#92bcff",
  mail: "#ff9f83",
  analytics: "#ffce73",
  hawk: "#ffce73",
  scribe: "#c1a0ff",
  log: "#ff9f83",
  book: "#92bcff",
  plane: "#ff9f83",
  terminal: "#7decbb",
  link: "#c1a0ff",
  lock: "#ffce73",
  build: "#c1a0ff",
  form: "#92bcff",
  billing: "#ffce73",
  support: "#7decbb",
};

// A group makes sense on a collection or when the page actually uses those apps.
const apps: Art = ["mail", "hawk", "scribe"];
const pages = new Map<string, Art>([
  ["/og/explore/apps.png", apps],
  ["/og/docs/apps.png", apps],
  ["/og/docs/agent/apps.png", apps],
  ["/og/blogs/open-source-backlink-outreach.png", ["seo", "crm", "mail"]],
  ["/og/blogs/composio.png", "link"],
  ["/og/explore/community.png", "crm"],
  ["/og/explore/submit.png", "plane"],
  ["/og/explore/submit-skill.png", "plane"],
  ["/og/explore/status.png", "support"],
  ["/og/docs/create-an-app.png", "build"],
  ["/og/docs/commands.png", "terminal"],
  ["/og/docs/people.png", "crm"],
  ["/og/docs/composio.png", "link"],
  ["/og/docs/connect-oauth.png", "link"],
  ["/og/docs/agent/email.png", "mail"],
  ["/og/docs/agent/secrets.png", "lock"],
  ["/og/docs/agent/security-review.png", "lock"],
  ["/og/docs/agent/repo/threat-model.png", "lock"],
  ["/og/docs/access.png", "lock"],
  ["/og/docs/sign-in.png", "lock"],
  ["/og/docs/agent/access.png", "lock"],
  ["/og/docs/agent/signin.png", "lock"],
  ["/og/docs/providers.png", "link"],
  ["/og/docs/agent/providers.png", "link"],
]);

function subject(
  path: string,
  title: string,
  fallback: Drawing,
  item?: Listing,
): Art {
  if (item?.kind === "apps") return starterFor(item)?.id ?? fallback;
  if (item?.kind === "skills" && item.compatible === "every-app/open-seo") {
    if (item.folder === "skills/money-pages") return "billing";
    if (item.folder === "skills/keyword-gap") return "analytics";
    if (item.folder === "skills/free-tool") return "build";
    return "seo";
  }
  if (path.startsWith("/og/docs/apps/")) {
    return (
      appCatalog(seeds).find((app) => app.item.name === title)?.starter?.id ??
      fallback
    );
  }
  if (path.startsWith("/og/docs/providers/")) return "link";
  return pages.get(path) ?? fallback;
}

function print(id: Drawing, accent: string) {
  if (
    id === "plane" ||
    id === "book" ||
    id === "terminal" ||
    id === "link" ||
    id === "lock"
  )
    return drawings[id].replaceAll("currentColor", accent);
  // Resolve the page's CSS properties for the standalone SVG renderer.
  return renderToStaticMarkup(<Print id={id} />)
    .replace(/^<svg[^>]+>|<\/svg>$/g, "")
    .replaceAll("var(--print-paper)", paper)
    .replaceAll("var(--print-accent, currentColor)", accent)
    .replaceAll("var(--accent-mark)", accent)
    .replaceAll("currentColor", foreground);
}

function tile(id: Drawing, x: number, y: number, angle: number, scale = 1) {
  const accent = colors[id];
  return `<g transform="translate(${x} ${y}) rotate(${angle}) scale(${scale})">
    <defs><radialGradient id="glow${x}" cx="50%" cy="30%" r="72%">
      <stop stop-color="${accent}" stop-opacity=".11"/>
      <stop offset="1" stop-color="${accent}" stop-opacity="0"/>
    </radialGradient></defs>
    <rect x="-89" y="-75" width="178" height="160" rx="13" fill="#373c44"/>
    <rect x="-89" y="-80" width="178" height="160" rx="13" fill="${paper}"/>
    <rect x="-89" y="-80" width="178" height="160" rx="13" fill="url(#glow${x})" stroke="#595f69" stroke-width="${2 / scale}"/>
    <g fill="none" stroke="${foreground}" stroke-width="1.27" stroke-linejoin="round" transform="scale(1.1)">
      ${print(id, accent)}
    </g>
  </g>`;
}

export function artwork(
  path: string,
  title: string,
  fallback: Drawing,
  item?: Listing,
) {
  const art = subject(path, title, fallback, item);
  const tiles = Array.isArray(art)
    ? tile(art[0], 119, 121, -11) +
      tile(art[1], 294, 111, 10) +
      tile(art[2], 210, 258, -3)
    : tile(art, 214, 161, -8, 1.57);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="360">${tiles}</svg>`;
  return "data:image/svg+xml;base64," + Buffer.from(svg).toString("base64");
}
