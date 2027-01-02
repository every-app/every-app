/**
 * The pages the perimeter answers a person with when it refuses a page
 * load: a browser shows a JSON refusal as raw text, which tells nobody
 * what to do. Scripts keep the JSON (gateway.ts picks by `Accept`), and
 * the status is the same either way.
 *
 * Static HTML with inline CSS and no script, under a CSP that allows
 * nothing else; every value is escaped. A page names the app and its
 * organization only to someone signed in to that organization. Anyone
 * else reads the host they typed and nothing the JSON doesn't already say.
 */
import { withSecurityHeaders } from "./headers";

const PAGE_CSP = [
  "default-src 'none'",
  "style-src 'unsafe-inline'",
  "form-action 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join("; ");

// Optic's status card (the Gateway's design system), as inline CSS: the
// ground, one flat panel with a hairline edge (in dark lifted, with a lit
// top edge and a soft shadow, as Optic's panels), and its ink. No font loads
// under this CSP, so the text is the system font.
const STYLE = [
  ":root{color-scheme:light dark;--g:#dfe6ec;--s:#fff;--e:rgba(20,36,52,.1);--l:transparent;--h:transparent;--i:#0e1318;--i2:#3d4652;--a:#1a5fd8}",
  "@media (prefers-color-scheme:dark){:root{--g:#0e1114;--s:#23282d;--e:rgba(255,255,255,.095);--l:rgba(255,255,255,.06);--h:rgba(0,0,0,.4);--i:#e9edf1;--i2:#a9b3be;--a:#86b4ff}}",
  "body{margin:0;min-height:100vh;background:var(--g);color:var(--i);font:13px/20px system-ui,sans-serif;-webkit-font-smoothing:antialiased}",
  "main{box-sizing:border-box;max-width:448px;margin:clamp(24px,16vh,120px) auto 32px;padding:20px;border-radius:14px;background:var(--s);box-shadow:inset 0 0 0 1px var(--e),inset .62px .79px 0 0 var(--l),1.23px 3.15px 12px -4px var(--h)}",
  "@media (max-width:479px){main{margin:24px 16px}}",
  "h1{margin:0 0 12px;font-size:15px;line-height:22px;font-weight:600}",
  "p{margin:0 0 8px;color:var(--i2)}",
  "p:last-child{margin-bottom:0}",
  "strong{color:var(--i);font-weight:600}",
  "a{color:var(--a)}",
  ".next{margin-top:16px}",
].join("");

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function page(
  status: number,
  title: string,
  body: string,
  options?: { head?: string; headers?: Record<string, string> },
): Response {
  return withSecurityHeaders(
    new Response(
      `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${options?.head ?? ""}<title>${escapeHtml(title)}</title>
<style>${STYLE}</style></head>
<body><main><h1>${escapeHtml(title)}</h1>${body}</main></body></html>`,
      {
        status,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "content-security-policy": PAGE_CSP,
          ...options?.headers,
        },
      },
    ),
    { noStore: true },
  );
}

export interface NoAppAccessPageInput {
  /** The signed-in account's email. */
  email: string;
  /** The host the person asked for. */
  host: string;
  /**
   * The app's name and its organization's, given only when the person is
   * signed in to that organization.
   */
  named?: { appName: string; organizationName?: string };
  /** The launcher, where the person's own apps and Sign out are. */
  launcherUrl?: string;
}

/** 403: signed in, and this account can't open the app. */
export function noAppAccessPage(input: NoAppAccessPageInput): Response {
  const app = input.named
    ? escapeHtml(input.named.appName)
    : `the app at ${escapeHtml(input.host)}`;
  const title = input.named
    ? `You can't open ${input.named.appName}`
    : "You can't open this app";
  const organization = input.named?.organizationName
    ? `<strong>${escapeHtml(input.named.organizationName)}</strong>`
    : "its workspace";
  const launcher = input.launcherUrl
    ? `<p class="next"><a href="${escapeHtml(input.launcherUrl)}">Go to your apps</a></p>` +
      "<p>To use another account, sign out there and sign in again.</p>"
    : "";
  return page(
    403,
    title,
    `<p>You're signed in as <strong>${escapeHtml(input.email)}</strong>. This account doesn't have access to ${app}.</p>` +
      `<p>Ask an owner or admin of ${organization} to give you access.</p>` +
      launcher,
  );
}

/** 403: a server function's address opened as a page (a link or a redirect). */
export function notAPagePage(): Response {
  return page(
    403,
    "This address isn't a page",
    "<p>It is one the app calls for itself, so it doesn't open in a browser.</p>" +
      '<p class="next"><a href="/">Open the app</a></p>',
  );
}

/**
 * 503: an app the Gateway can't reach yet (a Gateway version still rolling
 * out to this isolate, or still activating). Refreshes on its own so a
 * person clicking the link right after deploy lands in the app without
 * reloading by hand, and names neither the app nor its workspace.
 */
export function appStartingPage(retryAfterSeconds = 3): Response {
  return page(
    503,
    "Starting up",
    "<p>This app isn't ready yet. This page refreshes automatically.</p>" +
      '<p class="next">If it stays here, ask an admin to check its status.</p>',
    {
      head: `<meta http-equiv="refresh" content="${retryAfterSeconds}">`,
      headers: { "retry-after": String(retryAfterSeconds) },
    },
  );
}
