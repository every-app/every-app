// @vitest-environment happy-dom
/**
 * The workspace at the top of the sidebar, rendered for real (React in a
 * DOM): a switcher only for someone with something to switch to.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

interface Listed {
  data: Array<{ id: string; name: string }> | null;
  isPending: boolean;
}
const ACME = { id: "org-acme", name: "Acme" };
const GLOBEX = { id: "org-globex", name: "Globex" };

const mocks = vi.hoisted(() => ({
  list: vi.fn<() => Listed>(),
  active:
    vi.fn<
      () => { data: { id: string; name: string } | null; isPending: boolean }
    >(),
}));
vi.mock("@/client/auth-client", () => ({
  authClient: { useListOrganizations: mocks.list },
}));
vi.mock("@/client/hooks/useActiveOrganization", () => ({
  useActiveOrganization: mocks.active,
}));
vi.mock("@/client/hooks/useSetActiveOrganization", () => ({
  useSetActiveOrganization: () => vi.fn(),
}));
// The test has no router.
vi.mock("@tanstack/react-router", () => ({
  Link: ({
    to,
    children,
    ...props
  }: {
    to: string;
    children: React.ReactNode;
  }) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
}));

import { OrganizationSwitcher } from "./OrganizationSwitcher";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLElement;

beforeEach(() => {
  mocks.active.mockReturnValue({ data: ACME, isPending: false });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

/** The header: its element, where it leads, its label, and whether it has arrows. */
function header(list: Listed, canManage: boolean) {
  mocks.list.mockReturnValue(list);
  act(() =>
    root.render(<OrganizationSwitcher signedIn canManage={canManage} />),
  );
  const element = container.querySelector(".o-switcher")!;
  return {
    tag: element.tagName,
    href: element.getAttribute("href"),
    label: element.getAttribute("aria-label"),
    text: element.querySelector(".o-switcher-name")?.textContent,
    arrows: element.querySelector("svg") !== null,
  };
}

const ONLY_ACME: Listed = { data: [ACME], isPending: false };

it("is a link to Workspace settings for an owner or admin of the only organization", () => {
  expect(header(ONLY_ACME, true)).toEqual({
    tag: "A",
    href: "/admin/general",
    label: "Acme, Workspace settings",
    text: "Acme",
    arrows: false,
  });
});

it("is the name alone for a member of the only organization", () => {
  expect(header(ONLY_ACME, false)).toEqual({
    tag: "DIV",
    href: null,
    label: null,
    text: "Acme",
    arrows: false,
  });
});

it.each([
  ["several", { data: [ACME, GLOBEX], isPending: false }],
  ["none", { data: [], isPending: false }],
  ["a list that failed to load", { data: null, isPending: false }],
  ["one that isn't the active one", { data: [GLOBEX], isPending: false }],
] satisfies Array<[string, Listed]>)(
  "stays the switcher with %s",
  (_, list) => {
    expect(header(list, true)).toMatchObject({
      tag: "BUTTON",
      label: "Switch organization",
      text: "Acme",
      arrows: true,
    });
  },
);

it("stays the switcher when the only organization isn't chosen yet", () => {
  mocks.active.mockReturnValue({ data: null, isPending: false });
  expect(header(ONLY_ACME, true)).toMatchObject({
    tag: "BUTTON",
    text: "Select organization",
  });
});

it("shows the name with no arrows while the list loads", () => {
  expect(header({ data: null, isPending: true }, true)).toMatchObject({
    tag: "DIV",
    text: "Acme",
    arrows: false,
  });
});
