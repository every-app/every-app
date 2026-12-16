import { appStatus } from "@/client/lib/appStatus";
import type { UserAccessApp } from "@/types/app";

/**
 * Warming an app before the click. Opening an app is a navigation to
 * https://<hostname>/ through the gateway Worker and then the app's own
 * Worker, and each of those is cold on the first visit (tens of
 * milliseconds for the gateway, up to a second for a big app). The
 * browser can start that work while the pointer rests on the card:
 *
 * - Chrome (121+) reads a `<script type="speculationrules">` listing the
 *   apps' URLs with `"eagerness": "moderate"`, and prefetches the document
 *   when a link to one of them is hovered for ~200 ms or pressed. The
 *   prefetch is the same credentialed same-site GET the click makes (the
 *   gateway and the apps share everyapp.team), so the click lands on warm
 *   isolates and, often, an already-fetched page.
 * - Every browser gets `<link rel="preconnect">` for the host on hover,
 *   focus or touch: DNS, TCP and TLS are done before the click.
 * - Every browser also wakes the apps before any pointer moves (warmApp):
 *   when the launcher loads, when its tab is shown again, when the person
 *   stirs on the home page and when a link to an app is pointed at, it
 *   asks each app's host for the perimeter's warm-up path. That one small request opens the connection the click
 *   will use, and starts the gateway's isolate for that host and the app's
 *   own Worker, without running any of the app's code. Measured on
 *   everyapp.team, a Worker that has to start costs a page load 200 to
 *   500 ms at the gateway and 100 to 300 ms at the app (more for a big
 *   one), and at a quiet location most first clicks found both cold.
 *
 * Only apps that open are listed: an app that needs setup, is deploying or
 * is a provider has no page to warm. Only first-party apps are listed for
 * the prefetch and the warm-up (isSameSite): a third-party host is another
 * site, where the browser would ask without cookies and be refused. The
 * preconnect on hover applies to every app link.
 */

/** The last two labels: the platform's own rule for "the same site" (server/app-hosts.ts). */
function lastTwoLabels(hostname: string): string {
  return hostname.toLowerCase().split(".").slice(-2).join(".");
}

/**
 * Whether an app's host is on the launcher's site. The gateway and its
 * first-party apps share one registrable domain (and the session cookie),
 * so Chrome prefetches them with credentials; a third-party app lives on a
 * separate domain by construction, where a prefetch would go without
 * cookies and be thrown away, so it is not listed.
 */
export function isSameSite(hostname: string, site: string): boolean {
  const host = hostname.toLowerCase();
  const page = site.toLowerCase();
  return (
    host === page ||
    host.endsWith(`.${page}`) ||
    lastTwoLabels(host) === lastTwoLabels(page)
  );
}

/**
 * Whether the launcher runs on this machine (`cf dev`, `everyapp dev`'s
 * mirror mode): the apps its list names are not served there, or not by a
 * gateway that knows this launcher, so nothing is warmed and no request
 * fails in the console of someone working on the Gateway.
 */
export function isLocalSite(site: string): boolean {
  const host = site.toLowerCase();
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "[::1]" ||
    /^\d+\.\d+\.\d+\.\d+$/.test(host)
  );
}

/**
 * The hostnames of the apps the launcher opens on its own site (`site`, the
 * page's hostname), each once.
 */
export function openableHosts(
  apps: readonly Pick<
    UserAccessApp,
    "hostname" | "status" | "setup" | "tier"
  >[],
  site: string,
): string[] {
  const hosts = new Set<string>();
  for (const app of apps) {
    if (
      app.hostname &&
      appStatus(app).opens &&
      isSameSite(app.hostname, site)
    ) {
      hosts.add(app.hostname);
    }
  }
  return [...hosts];
}

/**
 * The speculation rules JSON for the given hosts: a list-source prefetch
 * of each host's root, at moderate eagerness (hover or pointerdown).
 */
export function speculationRulesFor(hosts: readonly string[]): string {
  const urls = [...new Set(hosts)].map((host) => `https://${host}/`);
  return JSON.stringify({
    prefetch: [{ source: "list", urls, eagerness: "moderate" }],
  });
}

/**
 * Browsers close an unused preconnected socket after about ten seconds, so
 * a hover older than that asks for a fresh one.
 */
const PRECONNECT_FRESH_MS = 10_000;
const preconnected = new Map<string, { link: HTMLLinkElement; at: number }>();

/**
 * Open the connection to an app's host ahead of the navigation, once per
 * host per ten seconds. No `crossorigin`: the click is a navigation, not a
 * CORS fetch, so the credentialed connection is the one to reuse.
 */
export function preconnectTo(hostname: string, now = Date.now()): void {
  const previous = preconnected.get(hostname);
  if (previous && now - previous.at < PRECONNECT_FRESH_MS) return;
  previous?.link.remove();
  const link = document.createElement("link");
  link.rel = "preconnect";
  link.href = `https://${hostname}`;
  document.head.appendChild(link);
  preconnected.set(hostname, { link, at: now });
}

/**
 * The perimeter's warm-up path (`WARM_PATH` in @every-app/perimeter; a
 * test holds the two together).
 */
export const APP_WARM_PATH = "/__everyapp/warm";

/**
 * How long a warm-up counts. Two clocks run out after one. A Worker stays
 * loaded for a while (on everyapp.team, more than two minutes and less
 * than five). The connection goes sooner: a browser closes an idle HTTP/3
 * connection after about thirty seconds, and a click on a new connection
 * can land on another of Cloudflare's machines, where the app has not
 * been woken. Measured on everyapp.team after five idle minutes: the
 * three requests that followed the first on its own connection all found
 * the app warm (0 to 1 ms), and of the three sent right after on new
 * connections two found it cold (289 and 502 ms). So a host is asked
 * again once the last warm-up is this old, which keeps the connection the
 * click will use open while someone is around.
 */
export const WARM_FRESH_MS = 20_000;
/**
 * How many apps are warmed when the launcher loads, in the order it lists
 * them. The rest are warmed when pointed at.
 */
const WARM_ON_LOAD_MAX = 12;
const warmedAt = new Map<string, number>();

/**
 * Hosts whose warm-up didn't get through, by when: kept in localStorage so
 * a host is not asked again on every page load. The usual reason is an app
 * this browser has never opened: Cloudflare Access answers for it with a
 * redirect to its login, which the browser reports as a blocked request in
 * the console. Such a host is left alone until the person opens the app
 * (appOpened), which is what takes the browser through Access, or a week
 * has passed.
 */
const UNWARMABLE_KEY = "everyapp.launcher.unwarmable";
const UNWARMABLE_FOR_MS = 7 * 24 * 60 * 60 * 1000;
// What localStorage holds, and all there is where it can't be used.
let unwarmable: Map<string, number> | null = null;

function unwarmableHosts(): Map<string, number> {
  if (unwarmable) return unwarmable;
  unwarmable = new Map();
  try {
    const stored: unknown = JSON.parse(
      window.localStorage.getItem(UNWARMABLE_KEY) ?? "{}",
    );
    if (stored && typeof stored === "object") {
      for (const [host, at] of Object.entries(stored)) {
        if (typeof at === "number") unwarmable.set(host, at);
      }
    }
  } catch {
    // No storage, or not ours: start empty.
  }
  return unwarmable;
}

function storeUnwarmable(hosts: Map<string, number>): void {
  try {
    window.localStorage.setItem(
      UNWARMABLE_KEY,
      JSON.stringify(Object.fromEntries(hosts)),
    );
  } catch {
    // Private browsing: remembered for this page only.
  }
}

function isUnwarmable(hostname: string, now: number): boolean {
  const at = unwarmableHosts().get(hostname);
  return at !== undefined && now - at < UNWARMABLE_FOR_MS;
}

function markUnwarmable(hostname: string, now: number): void {
  const hosts = unwarmableHosts();
  hosts.set(hostname, now);
  storeUnwarmable(hosts);
}

/**
 * The person is opening this app (a click on a link to it): whatever kept
 * its warm-up from getting through, the visit is what settles it, so the
 * host is asked again next time.
 */
export function appOpened(hostname: string): void {
  const hosts = unwarmableHosts();
  if (hosts.delete(hostname)) storeUnwarmable(hosts);
}

function savesData(): boolean {
  const connection = (navigator as { connection?: { saveData?: boolean } })
    .connection;
  return connection?.saveData === true;
}

/**
 * Wake an app before the click, at most once per host per twenty seconds: a
 * GET of the warm-up path on the app's host, which the perimeter answers
 * itself with an empty 204 for someone who may open the app
 * (packages/perimeter, gateway.ts `warmApp`), having woken the app's
 * Worker. Sent like the click will be: with the cookies for that host (the
 * hosts share a site, so the browser sends them), on the connection a
 * navigation reuses.
 *
 * In CORS mode, with `redirect: "manual"`: a host this browser hasn't
 * passed Cloudflare Access on answers with a redirect to Access's login,
 * and signing in there is the click's to do, never a background request's
 * (the other mode, `no-cors`, must follow redirects). The perimeter lets
 * the launcher's origin read its empty answer; Access's redirect allows
 * nothing, so the browser refuses it, and the host is then left alone
 * (see UNWARMABLE_KEY). A plain GET with no header of ours, so the browser
 * asks no preflight. A person who asked their browser to save data is not
 * sent it.
 */
export function warmApp(hostname: string, now = Date.now()): void {
  const last = warmedAt.get(hostname);
  if (last !== undefined && now - last < WARM_FRESH_MS) return;
  if (savesData() || isUnwarmable(hostname, now)) return;
  warmedAt.set(hostname, now);
  const controller = new AbortController();
  unanswered.add(controller);
  fetch(`${window.location.protocol}//${hostname}${APP_WARM_PATH}`, {
    mode: "cors",
    credentials: "include",
    redirect: "manual",
    priority: "low",
    signal: controller.signal,
  })
    .then(
      (response) => {
        // Anything but the perimeter's own answer: a redirect it could read.
        if (!response.ok) markUnwarmable(hostname, now);
      },
      () => {
        // Dropped by us (cancelWarmUps): it says nothing about the host.
        if (controller.signal.aborted) return;
        // Nor does being offline: the next try is not held back.
        if (navigator.onLine === false) warmedAt.delete(hostname);
        else markUnwarmable(hostname, now);
      },
    )
    .finally(() => unanswered.delete(controller));
}

// Warm-ups whose answer hasn't come yet.
const unanswered = new Set<AbortController>();

/**
 * Stop waiting for warm-ups still unanswered, as the page is left: a page
 * with a request in flight may not be kept for the Back button, and the
 * launcher is where Back from an app lands. The request itself has reached
 * the app's host by then, so the app is woken all the same.
 */
export function cancelWarmUps(): void {
  for (const controller of unanswered) controller.abort();
  unanswered.clear();
}

/** Warm the first apps of the list (see WARM_ON_LOAD_MAX). */
export function warmApps(hosts: readonly string[], now = Date.now()): void {
  for (const host of hosts.slice(0, WARM_ON_LOAD_MAX)) warmApp(host, now);
}

export function resetWarmedAppsForTests(): void {
  warmedAt.clear();
  unwarmable = null;
}
