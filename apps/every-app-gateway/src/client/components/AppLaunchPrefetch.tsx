import { useEffect, useMemo } from "react";
import { useAppLibrary } from "@/client/hooks/useAppLibrary";
import { useSession } from "@/client/hooks/useSession";
import {
  appOpened,
  cancelWarmUps,
  isLocalSite,
  openableHosts,
  speculationRulesFor,
  WARM_FRESH_MS,
  warmApp,
  warmApps,
} from "@/client/lib/appLaunchPrefetch";

/** The launcher's home page, where the apps are and a click on one comes next. */
const HOME_PATH = "/";

/**
 * Tells Chrome which apps it may prefetch on hover: one
 * `<script type="speculationrules">` in the document head naming every app
 * that opens (see lib/appLaunchPrefetch). The script is created with the
 * DOM rather than JSX so the browser parses it as rules, and is replaced
 * whenever the list of hosts changes, and whenever the person switches
 * organization. A shared URL can serve different organizations under the
 * same address, so we never prefetch its document. Renders nothing.
 *
 * It also wakes those apps, in every browser (lib/appLaunchPrefetch,
 * warmApp): once the list is known, each time the tab is shown again
 * (coming back from an app included), when the person moves the pointer or
 * presses a key on the home page, and when a link to one of them is
 * pointed at or focused, wherever on the page that link is. Each host is
 * asked at most once in twenty seconds, whatever asks.
 */
export function AppLaunchPrefetch({
  site = window.location.hostname,
}: {
  /** The launcher's hostname; only apps on its site are listed. */
  site?: string;
}) {
  const { apps } = useAppLibrary();
  const { data: session } = useSession();
  const organizationId = session?.session.activeOrganizationId ?? null;
  // A string, so the effects below run when the hosts change and not each
  // time the library hands over a new array of the same apps.
  const hostList = useMemo(
    () =>
      openableHosts(
        apps.filter(
          (app) => app.scope === "org" && app.organizationId === organizationId,
        ),
        site,
      ).join(" "),
    [apps, site, organizationId],
  );
  const rules = useMemo(
    () => (hostList ? speculationRulesFor(hostList.split(" ")) : null),
    [hostList],
  );
  useEffect(() => {
    if (!rules) return;
    const script = document.createElement("script");
    script.type = "speculationrules";
    script.textContent = rules;
    document.head.appendChild(script);
    return () => {
      script.remove();
    };
  }, [rules, organizationId]);
  useEffect(() => {
    if (!hostList || isLocalSite(site)) return;
    const hosts = hostList.split(" ");
    const known = new Set(hosts);
    const warmAll = () => {
      if (document.visibilityState === "visible") warmApps(hosts);
    };
    // One listener for every link to an app (a card, a pinned app), so the
    // links themselves carry nothing for it.
    const appLinked = (event: Event): string | null => {
      const link =
        event.target instanceof Element
          ? event.target.closest("a[href]")
          : null;
      return link instanceof HTMLAnchorElement && known.has(link.host)
        ? link.host
        : null;
    };
    const warmPointedAt = (event: Event) => {
      const host = appLinked(event);
      if (host) warmApp(host);
    };
    // Opening an app is what takes the browser through Cloudflare Access
    // for its host: a host whose warm-up was refused is asked again after.
    const opened = (event: Event) => {
      const host = appLinked(event);
      if (host) appOpened(host);
    };
    // On the home page the person's first move after a pause (the pointer
    // on its way to a card, a key) wakes the apps again, a second or so
    // ahead of the click instead of the moment the pointer arrives. The
    // pointer moves many times a second: once the apps were asked, nothing
    // is looked at until that is stale.
    let askedAt = Date.now();
    const warmOnActivity = () => {
      const now = Date.now();
      if (now - askedAt < WARM_FRESH_MS) return;
      if (window.location.pathname !== HOME_PATH) return;
      askedAt = now;
      warmAll();
    };
    warmAll();
    document.addEventListener("pointermove", warmOnActivity, { passive: true });
    document.addEventListener("keydown", warmOnActivity);
    document.addEventListener("visibilitychange", warmAll);
    // A page restored by the Back button from an app.
    window.addEventListener("pageshow", warmAll);
    document.addEventListener("pointerover", warmPointedAt, { passive: true });
    document.addEventListener("focusin", warmPointedAt);
    document.addEventListener("click", opened);
    document.addEventListener("auxclick", opened);
    window.addEventListener("pagehide", cancelWarmUps);
    return () => {
      document.removeEventListener("pointermove", warmOnActivity);
      document.removeEventListener("keydown", warmOnActivity);
      document.removeEventListener("visibilitychange", warmAll);
      window.removeEventListener("pageshow", warmAll);
      document.removeEventListener("pointerover", warmPointedAt);
      document.removeEventListener("focusin", warmPointedAt);
      document.removeEventListener("click", opened);
      document.removeEventListener("auxclick", opened);
      window.removeEventListener("pagehide", cancelWarmUps);
    };
  }, [hostList, site]);
  return null;
}
