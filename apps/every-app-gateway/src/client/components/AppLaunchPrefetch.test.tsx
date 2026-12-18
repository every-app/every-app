// @vitest-environment happy-dom
/**
 * The speculation rules the signed-in layout mounts: one script in the
 * head naming the apps that open, replaced when that list changes and
 * removed with the component.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { UserAccessApp } from "@/types/app";
import { resetWarmedAppsForTests } from "@/client/lib/appLaunchPrefetch";
import { AppLaunchPrefetch } from "./AppLaunchPrefetch";

// The library hook's collections reach the server's Worker bindings; the
// component reads only `apps` from it.
const library = vi.hoisted(() => ({
  apps: [] as UserAccessApp[],
  organizationId: "org-acme" as string | null,
}));
vi.mock("@/client/hooks/useAppLibrary", () => ({
  useAppLibrary: () => ({ apps: library.apps }),
}));
vi.mock("@/client/hooks/useSession", () => ({
  useSession: () => ({
    data: library.organizationId
      ? { session: { activeOrganizationId: library.organizationId } }
      : null,
  }),
}));

function app(overrides: Partial<UserAccessApp> = {}): UserAccessApp {
  return {
    id: "row-seo",
    organizationId: "org-acme",
    scope: "org",
    appId: "seo",
    name: "OpenSEO",
    description: "Keyword research.",
    hostname: "seo.apps.example.com",
    tier: "service_binding",
    status: "active",
    everyone: true,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    grantedAt: new Date(0),
    via: null,
    icon: null,
    setup: null,
    connections: [],
    paused: false,
    ...overrides,
  };
}

const UNREADY: UserAccessApp["setup"] = {
  ready: false,
  settings: [],
  unmet: [],
  features: [],
  command: { command: "pnpm everyapp secret set DATAFORSEO_API_KEY" },
};

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLElement;
const fetchMock = vi.fn<typeof fetch>();
/** The hosts asked for the warm-up path, in order. */
const warmed = () =>
  fetchMock.mock.calls.map(([url]) => {
    const { hostname, pathname } = new URL(String(url));
    expect(pathname).toBe("/__everyapp/warm");
    return hostname;
  });

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  window.localStorage.clear();
  resetWarmedAppsForTests();
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(new Response(null));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function render(apps: UserAccessApp[]) {
  library.apps = apps;
  act(() => root.render(<AppLaunchPrefetch site="apps.example.com" />));
}

const scripts = () =>
  document.head.querySelectorAll('script[type="speculationrules"]');
const urls = () => {
  const script = scripts()[0];
  if (!script) throw new Error("no speculation rules");
  return (
    JSON.parse(script.textContent ?? "") as { prefetch: { urls: string[] }[] }
  ).prefetch[0]?.urls;
};

it("mounts one speculation rules script naming the apps that open", () => {
  render([
    app(),
    app({ id: "row-crm", appId: "crm", hostname: "crm.apps.example.com" }),
    app({
      id: "row-setup",
      appId: "setup",
      hostname: "setup.apps.example.com",
      setup: UNREADY,
    }),
  ]);
  expect(scripts()).toHaveLength(1);
  expect(urls()).toEqual([
    "https://seo.apps.example.com/",
    "https://crm.apps.example.com/",
  ]);
  expect(container.innerHTML).toBe("");
});

it("replaces the script when the list of hosts changes, and removes it on unmount", () => {
  render([app()]);
  expect(urls()).toEqual(["https://seo.apps.example.com/"]);
  render([
    app(),
    app({ id: "row-crm", appId: "crm", hostname: "crm.apps.example.com" }),
  ]);
  expect(scripts()).toHaveLength(1);
  expect(urls()).toEqual([
    "https://seo.apps.example.com/",
    "https://crm.apps.example.com/",
  ]);
  act(() => root.unmount());
  expect(scripts()).toHaveLength(0);
});

it("mounts no script when nothing opens", () => {
  render([app({ setup: UNREADY })]);
  expect(scripts()).toHaveLength(0);
});

it("never prefetches a shared hostname, even in its owning organization", () => {
  render([app({ scope: "shared" })]);
  expect(scripts()).toHaveLength(0);
  expect(warmed()).toEqual([]);
});

it("drops the previous organization's hosts until the new library arrives", () => {
  render([app()]);
  const before = scripts()[0];
  library.organizationId = "org-other";
  try {
    act(() => root.render(<AppLaunchPrefetch site="apps.example.com" />));
    expect(scripts()).toHaveLength(0);
    expect(before?.isConnected).toBe(false);
    render([
      app({ organizationId: "org-other", hostname: "other.apps.example.com" }),
    ]);
    expect(scripts()).toHaveLength(1);
    expect(scripts()[0]?.textContent).toContain("other.apps.example.com");
  } finally {
    library.organizationId = "org-acme";
  }
});

it("lists no app on another site", () => {
  render([
    app({
      id: "row-third",
      appId: "third",
      hostname: "third-acme.apps-of-others.example",
    }),
  ]);
  expect(scripts()).toHaveLength(0);
});

const CRM = app({
  id: "row-crm",
  appId: "crm",
  hostname: "crm.apps.example.com",
});

it("wakes the apps that open once the list is known, and not again when the same list comes back", () => {
  render([
    app(),
    CRM,
    app({
      id: "row-setup",
      appId: "setup",
      hostname: "setup.apps.example.com",
      setup: UNREADY,
    }),
    app({
      id: "row-third",
      appId: "third",
      hostname: "third-acme.apps-of-others.example",
    }),
  ]);
  expect(warmed()).toEqual(["seo.apps.example.com", "crm.apps.example.com"]);
  // The library refetched: a new array of the same apps.
  render([app(), { ...CRM }]);
  expect(warmed()).toHaveLength(2);
});

it("wakes them again when the tab is shown once the last warm-up is stale, and a page restored by Back", () => {
  vi.useFakeTimers({ now: 1_000_000 });
  render([app(), CRM]);
  expect(warmed()).toHaveLength(2);

  document.dispatchEvent(new Event("visibilitychange"));
  expect(warmed()).toHaveLength(2);

  vi.setSystemTime(1_031_000);
  document.dispatchEvent(new Event("visibilitychange"));
  expect(warmed()).toHaveLength(4);

  vi.setSystemTime(1_062_000);
  window.dispatchEvent(new Event("pageshow"));
  expect(warmed()).toHaveLength(6);
});

it("wakes nothing while the tab is hidden", () => {
  const visibility = vi
    .spyOn(document, "visibilityState", "get")
    .mockReturnValue("hidden");
  render([app()]);
  expect(warmed()).toHaveLength(0);
  visibility.mockReturnValue("visible");
  document.dispatchEvent(new Event("visibilitychange"));
  expect(warmed()).toEqual(["seo.apps.example.com"]);
  visibility.mockRestore();
});

it("wakes an app again when a link to it is pointed at or focused, and no other host", () => {
  vi.useFakeTimers({ now: 1_000_000 });
  render([app(), CRM]);
  const links = document.createElement("div");
  links.innerHTML = `
    <a id="crm" href="//crm.apps.example.com"><span>OpenCRM</span></a>
    <a id="seo" href="https://seo.apps.example.com/">OpenSEO</a>
    <a id="other" href="https://elsewhere.example.net/">Elsewhere</a>
    <p id="text">Not a link</p>`;
  document.body.appendChild(links);
  const over = (selector: string, type = "pointerover") =>
    links
      .querySelector(selector)!
      .dispatchEvent(new Event(type, { bubbles: true }));

  // Just warmed on load: pointing at it now asks for nothing.
  over("#crm span");
  expect(warmed()).toHaveLength(2);

  vi.setSystemTime(1_031_000);
  over("#crm span");
  over("#other");
  over("#text");
  expect(warmed().slice(2)).toEqual(["crm.apps.example.com"]);
  over("#seo", "focusin");
  expect(warmed().slice(2)).toEqual([
    "crm.apps.example.com",
    "seo.apps.example.com",
  ]);

  act(() => root.unmount());
  vi.setSystemTime(1_062_000);
  over("#crm span");
  expect(warmed()).toHaveLength(4);
  links.remove();
  root = createRoot(container);
});

it("asks a host the browser refused again once a link to the app is clicked", async () => {
  vi.useFakeTimers({ now: 1_000_000 });
  // Cloudflare Access's redirect, for an app this browser never opened.
  fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  render([CRM]);
  await act(async () => {
    await Promise.resolve();
  });
  expect(warmed()).toHaveLength(1);

  const link = document.createElement("a");
  link.href = "//crm.apps.example.com";
  // The test page stays where it is.
  link.addEventListener("click", (event) => event.preventDefault());
  document.body.appendChild(link);
  vi.setSystemTime(1_031_000);
  link.dispatchEvent(new Event("pointerover", { bubbles: true }));
  expect(warmed()).toHaveLength(1);

  link.dispatchEvent(new Event("click", { bubbles: true, cancelable: true }));
  vi.setSystemTime(1_062_000);
  link.dispatchEvent(new Event("pointerover", { bubbles: true }));
  expect(warmed()).toHaveLength(2);
  link.remove();
});

it("wakes nothing from a launcher on this machine", () => {
  library.apps = [
    app({ hostname: "seo.everyapp.localhost" }),
    app({ id: "row-crm", appId: "crm", hostname: "crm.everyapp.localhost" }),
  ];
  act(() => root.render(<AppLaunchPrefetch site="everyapp.localhost" />));
  expect(scripts()).toHaveLength(1);
  expect(warmed()).toHaveLength(0);
});

it("wakes the apps again when the person stirs on the home page, and on no other page", () => {
  const happyDOM = (
    window as unknown as { happyDOM: { setURL(url: string): void } }
  ).happyDOM;
  happyDOM.setURL("https://apps.example.com/");
  vi.useFakeTimers({ now: 1_000_000 });
  render([app(), CRM]);
  expect(warmed()).toHaveLength(2);
  const stir = (type = "pointermove") =>
    document.dispatchEvent(new Event(type, { bubbles: true }));

  // Just asked: the pointer moving changes nothing.
  vi.setSystemTime(1_010_000);
  stir();
  expect(warmed()).toHaveLength(2);

  vi.setSystemTime(1_021_000);
  stir();
  stir();
  expect(warmed()).toHaveLength(4);

  vi.setSystemTime(1_042_000);
  stir("keydown");
  expect(warmed()).toHaveLength(6);

  // Manage workspace, Your connections: nobody is about to open an app.
  happyDOM.setURL("https://apps.example.com/admin/users");
  vi.setSystemTime(1_063_000);
  stir();
  stir("keydown");
  expect(warmed()).toHaveLength(6);
  happyDOM.setURL("about:blank");
});
