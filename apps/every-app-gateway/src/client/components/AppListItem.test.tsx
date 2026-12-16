// @vitest-environment happy-dom
/**
 * The home card rendered for real (React in a DOM): a ready app is a link,
 * an app that needs setup is a button that opens the setup dialog, a paused
 * app opens as it did and says so, and the pin button works on any. The
 * wording of the status is tested on appStatus (lib/appStatus.test.ts).
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AppLibraryLayout } from "@/client/hooks/useAppLibrary";
import type { UserAccessApp } from "@/types/app";
import { DEPLOY_STALL_MS } from "@/client/lib/appStatus";
import {
  AppListItem,
  DEPLOYING_CARD_SENTENCE,
  PAUSED_CARD_SENTENCE,
  STALLED_CARD_SENTENCE,
} from "./AppListItem";

// The card reads only the layout enum from the library hook, whose
// collections reach the server's Worker bindings; keep the test in the DOM.
vi.mock("@/client/hooks/useAppLibrary", () => ({
  AppLibraryLayout: { Grid: "grid", List: "list" },
}));

function app(overrides: Partial<UserAccessApp> = {}): UserAccessApp {
  return {
    id: "row-seo",
    organizationId: "org-acme",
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
  command: { command: "pnpm everyapp configure openseo" },
};

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLElement;
let onOpenSetup: ReturnType<typeof vi.fn>;
let onTogglePin: ReturnType<typeof vi.fn>;

beforeEach(() => {
  onOpenSetup = vi.fn();
  onTogglePin = vi.fn();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function render(
  item: UserAccessApp,
  layout = AppLibraryLayout.Grid,
  pinned = false,
) {
  act(() =>
    root.render(
      <AppListItem
        app={item}
        pinned={pinned}
        onTogglePin={onTogglePin}
        onOpenSetup={onOpenSetup}
        layout={layout}
      />,
    ),
  );
}

const text = () => container.textContent ?? "";
const setupButton = () =>
  container.querySelector<HTMLButtonElement>(
    'button[aria-label="Set up OpenSEO"]',
  );
const openLink = () =>
  container.querySelector<HTMLAnchorElement>('a[aria-label="Open OpenSEO"]');

function press(element: HTMLElement | null) {
  if (!element) throw new Error("nothing to press");
  act(() => element.click());
}

it("opens the setup dialog from the card of an app that needs setup, in both layouts", () => {
  for (const layout of [AppLibraryLayout.Grid, AppLibraryLayout.List]) {
    render(app({ setup: UNREADY }), layout);
    expect(text()).toContain("Needs setup");
    expect(openLink()).toBeNull();
    expect(container.querySelector("a[href]")).toBeNull();
    expect(setupButton()?.getAttribute("aria-haspopup")).toBe("dialog");
    press(setupButton());
    expect(onOpenSetup).toHaveBeenCalledOnce();
    onOpenSetup.mockClear();
  }
});

it("says what a deploying app is waiting on, and links to it: a visit makes it live", () => {
  render(app({ status: "binding", updatedAt: new Date() }));
  expect(text()).toContain("Deploying");
  expect(text()).toContain(DEPLOYING_CARD_SENTENCE);
  expect(text()).not.toContain("Keyword research.");
  expect(openLink()).not.toBeNull();
  expect(setupButton()).toBeNull();
});

it("says a deploy stalled once it has been binding for ten minutes", () => {
  render(
    app({
      status: "binding",
      updatedAt: new Date(Date.now() - DEPLOY_STALL_MS - 1),
    }),
  );
  expect(text()).toContain("Deploy stalled");
  expect(text()).toContain(STALLED_CARD_SENTENCE);
  expect(openLink()).not.toBeNull();
});

it("keeps the pin button pinning, not opening the dialog", () => {
  render(app({ setup: UNREADY }));
  press(container.querySelector('button[aria-label="Pin OpenSEO"]'));
  expect(onTogglePin).toHaveBeenCalledOnce();
  expect(onOpenSetup).not.toHaveBeenCalled();
});

it("says a pinned app is pinned: the pin pressed, its Unpin, and the mark a touch screen shows", () => {
  render(app(), AppLibraryLayout.Grid, true);
  const pin = container.querySelector('button[aria-label="Unpin OpenSEO"]');
  expect(pin?.getAttribute("aria-pressed")).toBe("true");
  expect(container.querySelector(".o-gw-pinned-mark")).not.toBeNull();
  expect(
    container.querySelector('button[aria-label="Actions for OpenSEO"]'),
  ).not.toBeNull();

  render(app());
  expect(
    container
      .querySelector('button[aria-label="Pin OpenSEO"]')
      ?.getAttribute("aria-pressed"),
  ).toBe("false");
  expect(container.querySelector(".o-gw-pinned-mark")).toBeNull();
});

it("links to an app that is ready, with no setup button", () => {
  render(app());
  expect(openLink()?.getAttribute("href")).toBe("//seo.apps.example.com");
  expect(setupButton()).toBeNull();
  expect(text()).not.toContain("Needs setup");
});

it("opens the connection to the app's host when the card is hovered, once", () => {
  render(app({ hostname: "hover.apps.example.com" }));
  const preconnects = () =>
    document.head.querySelectorAll(
      'link[rel="preconnect"][href="https://hover.apps.example.com"]',
    );
  expect(preconnects()).toHaveLength(0);
  const link = openLink();
  if (!link) throw new Error("nothing to hover");
  // React derives onPointerEnter from the pointerover reaching its root.
  const hover = () =>
    act(() => {
      link.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
    });
  hover();
  expect(preconnects()).toHaveLength(1);
  hover();
  expect(preconnects()).toHaveLength(1);
});

it("neither links to an app that isn't deployed nor opens the dialog for it", () => {
  render(app({ hostname: null, setup: UNREADY }));
  expect(text()).toContain("Needs deploy");
  expect(openLink()).toBeNull();
  expect(setupButton()).toBeNull();
});

it("keeps a paused app a link, with the Paused chip and the sentence in place of its description, in both layouts", () => {
  for (const layout of [AppLibraryLayout.Grid, AppLibraryLayout.List]) {
    render(app({ paused: true }), layout);
    expect(openLink()?.getAttribute("href")).toBe("//seo.apps.example.com");
    expect(setupButton()).toBeNull();
    // One beside the name for a phone, one for md up: ahead of the grid
    // card's description, or at the list row's end. CSS shows one.
    const chips = [...container.querySelectorAll('[data-slot="badge"]')];
    expect(chips.map((chip) => chip.textContent)).toEqual(["Paused", "Paused"]);
    expect(text()).toContain(PAUSED_CARD_SENTENCE);
    expect(text()).not.toContain("Keyword research.");
    expect(text()).not.toContain("Open app");
  }
});

it("shows the description and no chip or mark on a ready app, in both layouts", () => {
  for (const layout of [AppLibraryLayout.Grid, AppLibraryLayout.List]) {
    render(app(), layout);
    expect(container.querySelector('[data-slot="badge"]')).toBeNull();
    expect(text()).toContain("Keyword research.");
    expect(text()).not.toContain("Open app");
  }
});

it("says Needs setup, not Paused, on a paused app that isn't set up", () => {
  render(app({ setup: UNREADY, paused: true }));
  expect(text()).toContain("Needs setup");
  expect(text()).not.toContain("Paused");
  expect(text()).toContain("Keyword research.");
  expect(setupButton()).not.toBeNull();
});
