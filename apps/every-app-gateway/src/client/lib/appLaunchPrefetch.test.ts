// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WARM_PATH } from "@every-app/perimeter";
import type { UserAccessApp } from "@/types/app";
import {
  APP_WARM_PATH,
  appOpened,
  cancelWarmUps,
  isLocalSite,
  isSameSite,
  openableHosts,
  preconnectTo,
  resetWarmedAppsForTests,
  speculationRulesFor,
  warmApp,
  warmApps,
} from "./appLaunchPrefetch";

const UNREADY: UserAccessApp["setup"] = {
  ready: false,
  settings: [],
  unmet: [],
  features: [],
  command: { command: "pnpm everyapp secret set DATAFORSEO_API_KEY" },
};

function app(
  overrides: Partial<
    Pick<UserAccessApp, "hostname" | "status" | "setup" | "tier">
  > = {},
) {
  return {
    hostname: "seo.apps.example.com",
    tier: "service_binding",
    status: "active",
    setup: null,
    ...overrides,
  };
}

const SITE = "apps.example.com";

describe("isSameSite", () => {
  it("takes the gateway's own subdomains and its registrable domain", () => {
    expect(isSameSite("crm.apps.example.com", "apps.example.com")).toBe(true);
    expect(isSameSite("crm.example.com", "gateway.example.com")).toBe(true);
    expect(isSameSite("CRM.Apps.Example.com", "apps.example.com")).toBe(true);
    expect(isSameSite("todo.localhost", "localhost")).toBe(true);
  });

  it("refuses another site, a third-party app's home", () => {
    expect(isSameSite("crm-acme.apps-of-others.example", SITE)).toBe(false);
    expect(isSameSite("example.com.evil.test", SITE)).toBe(false);
    expect(isSameSite("notapps.example.net", SITE)).toBe(false);
  });
});

describe("isLocalSite", () => {
  it("is a launcher on this machine, by name or address", () => {
    for (const site of [
      "localhost",
      "everyapp.localhost",
      "Gateway.LOCALHOST",
      "127.0.0.1",
      "192.168.1.20",
      "[::1]",
    ]) {
      expect(isLocalSite(site)).toBe(true);
    }
    for (const site of ["everyapp.team", "apps.example.com", "localhost.io"]) {
      expect(isLocalSite(site)).toBe(false);
    }
  });
});

describe("openableHosts", () => {
  it("lists only the apps that open on the launcher's site, each host once", () => {
    expect(
      openableHosts(
        [
          app(),
          app({ hostname: "crm.apps.example.com" }),
          // The same host twice (two grants to one app) is one entry.
          app({ hostname: "crm.apps.example.com" }),
          app({ hostname: "setup.apps.example.com", setup: UNREADY }),
          // A deploying app opens too: a visit is what makes it live.
          app({ hostname: "deploying.apps.example.com", status: "binding" }),
          app({ hostname: "off.apps.example.com", status: "disabled" }),
          app({ hostname: "pending.apps.example.com", status: "pending" }),
          app({ hostname: null }),
          app({ hostname: "tools.apps.example.com", tier: "provider" }),
          // A third-party app: another site, prefetched without cookies.
          app({ hostname: "third-acme.apps-of-others.example" }),
        ],
        SITE,
      ),
    ).toEqual([
      "seo.apps.example.com",
      "crm.apps.example.com",
      "deploying.apps.example.com",
    ]);
  });

  it("is empty when nothing opens", () => {
    expect(openableHosts([], SITE)).toEqual([]);
    expect(openableHosts([app({ setup: UNREADY })], SITE)).toEqual([]);
  });
});

describe("speculationRulesFor", () => {
  it("is a list-source prefetch of each host's root at moderate eagerness", () => {
    const json = speculationRulesFor([
      "seo.apps.example.com",
      "crm.apps.example.com",
    ]);
    expect(JSON.parse(json)).toEqual({
      prefetch: [
        {
          source: "list",
          urls: [
            "https://seo.apps.example.com/",
            "https://crm.apps.example.com/",
          ],
          eagerness: "moderate",
        },
      ],
    });
  });

  it("lists a host once however many times it is given", () => {
    const rules = JSON.parse(
      speculationRulesFor(["seo.apps.example.com", "seo.apps.example.com"]),
    ) as { prefetch: { urls: string[] }[] };
    expect(rules.prefetch[0]?.urls).toEqual(["https://seo.apps.example.com/"]);
  });

  it("names the apps that open, from the library's list", () => {
    const rules = JSON.parse(
      speculationRulesFor(
        openableHosts(
          [app(), app({ hostname: "setup.apps.example.com", setup: UNREADY })],
          SITE,
        ),
      ),
    ) as { prefetch: { urls: string[] }[] };
    expect(rules.prefetch[0]?.urls).toEqual(["https://seo.apps.example.com/"]);
  });
});

describe("preconnectTo", () => {
  const links = (host: string) =>
    document.head.querySelectorAll(
      `link[rel="preconnect"][href="https://${host}"]`,
    );

  it("adds one preconnect link per host, without crossorigin", () => {
    preconnectTo("seo.apps.example.com");
    preconnectTo("crm.apps.example.com");
    expect(links("seo.apps.example.com")).toHaveLength(1);
    expect(links("crm.apps.example.com")).toHaveLength(1);
    expect(links("seo.apps.example.com")[0]?.hasAttribute("crossorigin")).toBe(
      false,
    );
  });

  it("does nothing the second time for the same host, within ten seconds", () => {
    preconnectTo("again.apps.example.com", 1_000);
    preconnectTo("again.apps.example.com", 2_000);
    preconnectTo("again.apps.example.com", 9_000);
    expect(links("again.apps.example.com")).toHaveLength(1);
  });

  it("asks for a fresh connection once the last one has gone stale", () => {
    preconnectTo("stale.apps.example.com", 1_000);
    const first = links("stale.apps.example.com")[0];
    preconnectTo("stale.apps.example.com", 12_000);
    const fresh = links("stale.apps.example.com");
    expect(fresh).toHaveLength(1);
    expect(fresh[0]).not.toBe(first);
    expect(first?.isConnected).toBe(false);
  });
});

describe("warmApp", () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    window.localStorage.clear();
    resetWarmedAppsForTests();
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(new Response(null));
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("asks for the path the perimeter answers", () => {
    expect(APP_WARM_PATH).toBe(WARM_PATH);
  });

  it("asks the app's host for the warm-up path, with its cookies and reading nothing back", () => {
    warmApp("seo.apps.example.com", 1_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(
      `${window.location.protocol}//seo.apps.example.com/__everyapp/warm`,
    );
    // No header of ours: a preflight would be one more request, and
    // Cloudflare Access answers a preflight itself.
    expect(init).toEqual({
      mode: "cors",
      credentials: "include",
      redirect: "manual",
      priority: "low",
      signal: expect.any(AbortSignal),
    });
  });

  it("asks a host once in twenty seconds", () => {
    warmApp("seo.apps.example.com", 1_000);
    warmApp("seo.apps.example.com", 2_000);
    warmApp("seo.apps.example.com", 20_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    warmApp("seo.apps.example.com", 21_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    warmApp("crm.apps.example.com", 21_000);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  const settled = async () => {
    await Promise.resolve();
    await Promise.resolve();
  };
  const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

  it("leaves a host alone for a week once the browser refused its warm-up, across page loads", async () => {
    // What Cloudflare Access's redirect to its login looks like to fetch.
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    warmApp("fresh.apps.example.com", 1_000);
    await settled();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    warmApp("fresh.apps.example.com", 60_000);
    // A new page load reads what the last one stored.
    resetWarmedAppsForTests();
    warmApp("fresh.apps.example.com", 120_000);
    warmApp("fresh.apps.example.com", WEEK_MS);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // Other hosts are asked as ever.
    warmApp("seo.apps.example.com", 120_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    warmApp("fresh.apps.example.com", WEEK_MS + 2_000);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("asks such a host again once the person has opened the app", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    warmApp("fresh.apps.example.com", 1_000);
    await settled();
    warmApp("fresh.apps.example.com", 60_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    appOpened("fresh.apps.example.com");
    resetWarmedAppsForTests();
    warmApp("fresh.apps.example.com", 120_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("leaves a host alone when its answer is a redirect it could read", async () => {
    const redirect = new Response(null);
    Object.defineProperty(redirect, "ok", { value: false });
    fetchMock.mockResolvedValueOnce(redirect);
    warmApp("moved.apps.example.com", 1_000);
    await settled();
    warmApp("moved.apps.example.com", 60_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("stops waiting when the page is left, and holds that against no host", async () => {
    // A fetch that ends the way an aborted one does.
    fetchMock.mockImplementationOnce(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          );
        }),
    );
    warmApp("seo.apps.example.com", 1_000);
    const signal = fetchMock.mock.calls[0]?.[1]?.signal;
    expect(signal?.aborted).toBe(false);

    cancelWarmUps();
    expect(signal?.aborted).toBe(true);
    await settled();
    // Back on the page a while later: the host is asked as ever.
    warmApp("seo.apps.example.com", 30_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("holds nothing against a host while the browser is offline", async () => {
    vi.stubGlobal("navigator", { onLine: false });
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    warmApp("seo.apps.example.com", 1_000);
    await settled();
    vi.stubGlobal("navigator", { onLine: true });
    warmApp("seo.apps.example.com", 2_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("sends nothing for a person who asked their browser to save data", () => {
    vi.stubGlobal("navigator", { connection: { saveData: true } });
    warmApp("seo.apps.example.com", 1_000);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("warms the first twelve apps of a list", () => {
    const hosts = Array.from(
      { length: 15 },
      (_, index) => `app${index}.apps.example.com`,
    );
    warmApps(hosts, 1_000);
    expect(fetchMock).toHaveBeenCalledTimes(12);
    expect(fetchMock.mock.calls.at(-1)?.[0]).toContain(
      "app11.apps.example.com",
    );
  });
});
