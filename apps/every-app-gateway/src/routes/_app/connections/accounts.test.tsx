// @vitest-environment happy-dom
/**
 * Settings → Linked accounts rendered for real with the server functions
 * mocked: one row per connection with its provider and account, what it
 * lets apps do in a few words, and the apps allowed to use it where that
 * says something; a status only on a row that needs something; one app's
 * access taken away from the row's menu or its details, by the
 * connection's id and the app's row id; Disconnect by connection id from
 * the row's menu, saying every app stops; Reconnect on the row where an
 * app needs it, and in every row's menu as a fresh grant; the ones that
 * need reconnecting first; an app's MCP server named after the app; every
 * scope in the details behind the row; no Connect button, no organization
 * connect, no background; no token is ever on the page.
 * Settings → Devices lists native apps and the app each opens.
 * Signing out revokes the connection by id. A connection made through Composio is a row like
 * any other, with its services where another has scopes, and the person's
 * own Composio sits under the accounts (ComposioSection.test.tsx has the
 * linking).
 */
import { act, type ComponentType } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  listMyAppToolGrants: vi.fn(),
  revokeAppTool: vi.fn(),
  listMyConnections: vi.fn(),
  disconnectConnection: vi.fn(),
  removeConnectionApp: vi.fn(),
  reconnectConnection: vi.fn(),
  listMyMcpConnections: vi.fn(),
  revokeMyMcpConnection: vi.fn(),
  getComposioStatus: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute:
    () =>
    (options: Record<string, unknown>): unknown => ({
      options,
    }),
}));
vi.mock("@/client/hooks/useAppLibrary", () => ({
  useAppLibrary: () => ({ apps: [] }),
}));
vi.mock("@/serverFunctions/appToolConsent", () => ({
  listMyAppToolGrants: mocks.listMyAppToolGrants,
  revokeAppTool: mocks.revokeAppTool,
}));
vi.mock("@/serverFunctions/connections", () => ({
  listMyConnections: mocks.listMyConnections,
  disconnectConnection: mocks.disconnectConnection,
  removeConnectionApp: mocks.removeConnectionApp,
  reconnectConnection: mocks.reconnectConnection,
}));
vi.mock("@/serverFunctions/mcpConnections", () => ({
  listMyMcpConnections: mocks.listMyMcpConnections,
  revokeMyMcpConnection: mocks.revokeMyMcpConnection,
}));
vi.mock("@/serverFunctions/composio", () => ({
  getComposioStatus: mocks.getComposioStatus,
  getComposioSwitch: vi.fn(),
  setComposioSwitch: vi.fn(),
  startComposioLink: vi.fn(),
  finishComposioLink: vi.fn(),
  unlinkComposio: vi.fn(),
}));
vi.mock("@/client/auth-client", () => ({
  authClient: { useActiveMemberRole: () => ({ data: { role: "member" } }) },
}));
vi.mock("sonner", () => ({ toast: mocks.toast }));

import { Route } from "./accounts";
import { DeviceApps } from "@/client/components/DeviceApps";

const Page = (Route as unknown as { options: { component: ComponentType } })
  .options.component;

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLElement;

async function settle() {
  for (let tick = 0; tick < 8; tick++) {
    await act(() => new Promise((resolve) => setTimeout(resolve, 5)));
  }
}

async function render(View = Page) {
  await act(async () =>
    root.render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <View />
      </QueryClientProvider>,
    ),
  );
  await settle();
}

beforeEach(() => {
  mocks.listMyAppToolGrants.mockResolvedValue({ grants: [] });
  mocks.listMyConnections.mockReset();
  mocks.disconnectConnection.mockReset();
  mocks.removeConnectionApp.mockReset();
  mocks.reconnectConnection.mockReset();
  mocks.reconnectConnection.mockResolvedValue({
    outcome: "allowed",
    provider: "GitHub",
  });
  mocks.toast.success.mockReset();
  mocks.listMyMcpConnections.mockReset();
  mocks.listMyMcpConnections.mockResolvedValue({ connections: [] });
  mocks.revokeMyMcpConnection.mockReset();
  mocks.revokeMyMcpConnection.mockResolvedValue({ ok: true });
  mocks.disconnectConnection.mockResolvedValue({ ok: true, revoked: true });
  mocks.removeConnectionApp.mockResolvedValue({ ok: true });
  mocks.getComposioStatus.mockReset();
  mocks.getComposioStatus.mockResolvedValue({
    composio: "off",
    linked: false,
    account: null,
    providers: null,
  });
  mocks.listMyConnections.mockResolvedValue({
    connections: [
      {
        id: "conn_1",
        providerId: "google-workspace",
        providerName: "Google Workspace",
        userId: "user_1",
        userEmail: "ada@acme.com",
        apps: [
          { rowId: "app_mail", id: "openmail", name: "OpenMail" },
          { rowId: "app_seo", id: "openseo", name: "OpenSEO" },
        ],
        label: "ada@acme.com",
        scopes: ["gmail.modify", "gmail.send", "webmasters.readonly"],
        status: "active",
        needsReconnect: false,
        createdAt: 1,
        lastUsedAt: null,
        expiresAt: null,
      },
      {
        id: "conn_2",
        providerId: "github-oauth",
        providerName: "GitHub",
        userId: "user_1",
        userEmail: "ada@acme.com",
        apps: [],
        label: "ada",
        scopes: ["repo"],
        status: "expired",
        needsReconnect: false,
        permissions: { listed: 2, granted: 1, notGranted: ["workflow"] },
        createdAt: 1,
        lastUsedAt: null,
        expiresAt: null,
      },
      {
        id: "conn_3",
        providerId: "posthog-mcp",
        providerName: "posthog MCP server",
        userId: "user_1",
        userEmail: "ada@acme.com",
        apps: [{ rowId: "app_ph", id: "posthog", name: "PostHog" }],
        label: null,
        scopes: ["a:read", "b:read", "c:read", "d:write"],
        status: "expired",
        needsReconnect: true,
        createdAt: 1,
        lastUsedAt: null,
        expiresAt: null,
      },
    ],
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
});

const body = () => document.body.textContent ?? "";

/** A row's cells, by the provider the account is at. */
function rowFor(provider: string): string[] {
  const row = [...container.querySelectorAll("tbody tr")].find((element) =>
    element.textContent?.includes(provider),
  );
  if (!row) throw new Error(`no row for ${provider}`);
  return [...row.querySelectorAll("td")].map(
    (cell) => cell.textContent?.trim() ?? "",
  );
}

/** Open a row's actions menu and return its items. */
async function openRowMenu(rowLabel: string): Promise<HTMLElement[]> {
  const trigger = document.querySelector<HTMLElement>(
    `[aria-label="Actions for ${rowLabel}"]`,
  );
  if (!trigger) throw new Error(`no actions for ${rowLabel}`);
  await act(async () => {
    trigger.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, button: 0 }),
    );
    trigger.click();
  });
  await settle();
  return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
}

/** Open a row's actions menu and press one of its items. */
async function pressRowAction(rowLabel: string, item: string) {
  const menuItem = (await openRowMenu(rowLabel)).find(
    (element) => element.textContent?.trim() === item,
  );
  if (!menuItem) throw new Error(`no ${item} item`);
  await act(async () => menuItem.click());
  await settle();
}

/** Press the open confirmation's button. */
async function confirm(label: string) {
  // The confirmation, which can sit over an account's open details.
  const dialog = (document.body.querySelector('[role="alertdialog"]') ??
    document.body.querySelector('[role="dialog"]'))!;
  const button = [...dialog.querySelectorAll("button")].find(
    (element) => element.textContent?.trim() === label,
  )!;
  await act(async () => button.click());
  await settle();
}

describe("App permissions", () => {
  const apps = { fromApp: "signals", toApp: "mail" };
  const names = { ...apps, fromName: "Sales", toName: "OpenMail" };
  const tools = [
    { tool: "get_status", title: "Check status", risk: "read", granted: false },
    { tool: "send_email", title: "Send email", risk: "write", granted: false },
    { tool: "list_drafts", title: "List drafts", risk: "read", granted: true },
  ];
  it("removes only the selected permission after confirming", async () => {
    mocks.revokeAppTool.mockResolvedValue({ ok: true });
    mocks.listMyAppToolGrants.mockResolvedValue({
      grants: [
        ...tools.map((item) => ({
          ...names,
          ...item,
          id: "grant_" + item.tool,
        })),
        {
          ...names,
          ...tools[1],
          fromApp: "workflows",
          fromName: "Workflows",
          id: "second_caller",
        },
        {
          ...names,
          ...tools[0],
          toApp: "reports",
          toName: "Reports",
          id: "second_target",
        },
      ],
    });
    await render();
    const permissions = section("App permissions")!;
    expect(
      [...permissions.querySelectorAll("h3 bdi")].map((el) => el.textContent),
    ).toEqual(["OpenMail", "Reports"]);
    const mail = permissions.querySelector('[aria-label="OpenMail"]')!;
    const callers = [...mail.querySelectorAll<HTMLButtonElement>("h4 button")];
    expect(callers.map((el) => el.querySelector("bdi")?.textContent)).toEqual([
      "Sales",
      "Workflows",
    ]);
    await act(async () => callers[0].click());
    await settle();
    expect(permissions.querySelectorAll('[aria-expanded="true"]')).toHaveLength(
      1,
    );
    const remove = mail.querySelector<HTMLButtonElement>(
      '[aria-label="Remove access to Send email for Sales in OpenMail"]',
    )!;
    await act(async () => remove.click());
    await settle();
    expect(mocks.revokeAppTool).not.toHaveBeenCalled();
    await confirm("Remove access");
    expect(mocks.revokeAppTool).toHaveBeenCalledTimes(1);
    expect(mocks.revokeAppTool.mock.calls[0][0]).toEqual({
      data: { id: "grant_send_email" },
    });
  });
});

describe("Accounts used by your apps", () => {
  it("lists each connection once on one line: its account, the apps that use it, and what it lets them do in plain words", async () => {
    await render();
    const titles = [...container.querySelectorAll("tbody tr")].map(
      (row) => row.querySelector("td p span")?.textContent,
    );
    // The one that needs reconnecting first, then by name.
    expect(titles).toEqual(["PostHog", "GitHub", "Google Workspace"]);
    expect(rowFor("Google Workspace").slice(0, 3)).toEqual([
      "Google Workspaceada@acme.com · Used by OpenMail and OpenSEO",
      "Gmail and Search Console",
      "Never",
    ]);
    // A scope that doesn't say what it is isn't guessed at.
    expect(rowFor("GitHub").slice(0, 2)).toEqual([
      "GitHubExpiredada · No app uses it yet",
      // Granted in part: said beside the access, with no badge for it.
      "1 of 2 permissions",
    ]);
    // Nothing says "Connected": a row says how it stands only when it needs something.
    expect(body()).not.toMatch(/\bConnected\b(?! accounts)/);
    expect(container.querySelector("tbody .font-mono")).toBeNull();
    expect(container.querySelectorAll("a")).toHaveLength(0);
    expect(body()).not.toMatch(/Connect Google|background|organization/i);
  });

  it("names an app's MCP server after the app, without repeating the app as its user", async () => {
    await render();
    expect(rowFor("PostHog").slice(0, 2)).toEqual([
      "PostHogNeeds reconnect",
      "Read and write",
    ]);
    expect(body()).not.toContain("posthog MCP server");
    expect(body()).not.toContain("Used by PostHog");
  });

  it("places Used by in the card details row on mobile without adding a desktop table column", async () => {
    await render();
    expect(container.querySelectorAll("table thead th")).toHaveLength(5);
    const cardFor = (title: string) =>
      [
        ...container.querySelectorAll<HTMLElement>(
          '[data-slot="data-table-card"]',
        ),
      ].find(
        (card) =>
          card.querySelector('[data-slot="data-table-card-primary"] p span')
            ?.textContent === title,
      )!;
    const detailTexts = (card: HTMLElement) =>
      [...card.querySelectorAll('[data-slot="data-table-card-detail"]')]
        .map((el) => el.textContent?.trim() ?? "")
        .filter(Boolean);

    const google = cardFor("Google Workspace");
    expect(
      google.querySelector('[data-slot="data-table-card-primary"]')
        ?.textContent,
    ).toBe("Google Workspaceada@acme.com");
    expect(detailTexts(google)).toContain("Used byOpenMail and OpenSEO");

    const github = cardFor("GitHub");
    expect(
      github.querySelector('[data-slot="data-table-card-primary"]')
        ?.textContent,
    ).toBe("GitHubExpiredada");
    expect(detailTexts(github)).toContain("No app uses it yet");

    const posthog = cardFor("PostHog");
    expect(
      detailTexts(posthog).some(
        (text) =>
          text.startsWith("Used by") || text.includes("No app uses it yet"),
      ),
    ).toBe(false);
  });

  it("opens an account's details from its row: every scope, and each app with the button that takes its access away", async () => {
    await render();
    const row = [...container.querySelectorAll<HTMLElement>("tbody tr")].find(
      (element) => element.textContent?.includes("Google Workspace"),
    )!;
    await act(async () => row.click());
    await settle();
    const sheet = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(
      [...sheet.querySelectorAll('[aria-label="Permissions"] li')].map(
        (item) => item.textContent,
      ),
    ).toEqual(["gmail.modify", "gmail.send", "webmasters.readonly"]);
    const remove = sheet.querySelector<HTMLElement>(
      `[aria-label="Remove OpenMail's access"]`,
    )!;
    await act(async () => remove.click());
    await settle();
    expect(body()).toContain("Remove OpenMail's access to Google Workspace?");
    await confirm("Remove access");
    expect(mocks.removeConnectionApp.mock.calls[0]![0]).toEqual({
      data: { connectionId: "conn_1", appRowId: "app_mail" },
    });
  });

  it("reconnects from the row where an app needs it, without forcing the provider", async () => {
    await render();
    const button = [
      ...container.querySelectorAll<HTMLElement>("tbody button"),
    ].find((element) => element.textContent?.trim() === "Reconnect")!;
    await act(async () => button.click());
    await settle();
    expect(mocks.reconnectConnection).toHaveBeenCalledOnce();
    expect(mocks.reconnectConnection.mock.calls[0]![0]).toEqual({
      data: { providerId: "posthog-mcp", fresh: false },
    });
  });

  it("offers Reconnect in every row's menu, beside Disconnect, as a fresh grant from the provider", async () => {
    await render();
    const items = await openRowMenu("Google Workspace");
    expect(items.map((item) => item.textContent?.trim())).toEqual([
      "View details",
      "Reconnect",
      "Remove OpenMail's access",
      "Remove OpenSEO's access",
      "Disconnect",
    ]);
    await act(async () => items[1]!.click());
    await settle();
    expect(mocks.reconnectConnection).toHaveBeenCalledOnce();
    expect(mocks.reconnectConnection.mock.calls[0]![0]).toEqual({
      data: { providerId: "google-workspace", fresh: true },
    });
  });

  it("takes one app's access away from the row's menu, by the connection's id and the app's row id, then lists again", async () => {
    await render();
    // No bare × on the row: the menu names the app, and the dialog the account.
    expect(container.querySelector('tbody [aria-label^="Remove"]')).toBeNull();
    await pressRowAction("Google Workspace", "Remove OpenSEO's access");
    expect(body()).toContain("Remove OpenSEO's access to Google Workspace?");
    expect(mocks.removeConnectionApp).not.toHaveBeenCalled();
    await confirm("Remove access");
    expect(mocks.removeConnectionApp).toHaveBeenCalledOnce();
    expect(mocks.removeConnectionApp.mock.calls[0]![0]).toEqual({
      data: { connectionId: "conn_1", appRowId: "app_seo" },
    });
    expect(mocks.disconnectConnection).not.toHaveBeenCalled();
    expect(mocks.listMyConnections).toHaveBeenCalledTimes(2);
    expect(mocks.toast.success).toHaveBeenCalledWith("Access removed");
  });

  it("disconnects one connection by its id, and says every app stops", async () => {
    await render();
    await pressRowAction("Google Workspace", "Disconnect");
    expect(body()).toContain("Disconnect Google Workspace?");
    expect(body()).toContain("Every app stops using this account at once.");
    await confirm("Disconnect");
    expect(mocks.disconnectConnection).toHaveBeenCalledOnce();
    expect(mocks.disconnectConnection.mock.calls[0]![0]).toEqual({
      data: { connectionId: "conn_1" },
    });
    expect(mocks.removeConnectionApp).not.toHaveBeenCalled();
  });

  it("says so when there is nothing connected", async () => {
    mocks.listMyConnections.mockResolvedValue({ connections: [] });
    await render();
    expect(body()).toContain("No linked accounts yet");
    expect(body()).toContain("Link an account from inside an app.");
  });
});

describe("a connection made through Composio", () => {
  const viaComposio = {
    id: "conn_c",
    providerId: "google-workspace",
    providerName: "Google Workspace",
    userId: "user_1",
    userEmail: "ada@acme.com",
    apps: [{ rowId: "app_mail", id: "openmail", name: "OpenMail" }],
    label: "ada@gmail.com",
    via: "composio",
    scopes: [],
    services: [
      { name: "Gmail", account: "ada@gmail.com" },
      { name: "Search Console", account: "ada@work.com" },
    ],
    status: "active",
    needsReconnect: false,
    createdAt: 1,
    lastUsedAt: null,
    expiresAt: null,
  };

  it("shows its services under Access, where another row shows what its scopes allow", async () => {
    mocks.listMyConnections.mockResolvedValue({ connections: [viaComposio] });
    await render();
    expect(rowFor("Google Workspace").slice(0, 3)).toEqual([
      "Google Workspaceada@gmail.com · Used by OpenMail",
      "Gmail and Search Console",
      "Never",
    ]);
  });

  it("lists each service with its account in the row's details, in place of permissions", async () => {
    mocks.listMyConnections.mockResolvedValue({ connections: [viaComposio] });
    await render();
    const row = container.querySelector<HTMLElement>("tbody tr")!;
    await act(async () => row.click());
    await settle();
    const sheet = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(
      [...sheet.querySelectorAll('[aria-label="From Composio"] li')].map(
        (item) => item.textContent,
      ),
    ).toEqual(["Gmailada@gmail.com", "Search Consoleada@work.com"]);
    expect(sheet.textContent).toContain(
      "Apps can do whatever these accounts allow in Composio.",
    );
    expect(sheet.textContent).not.toContain("Permissions");
    expect(sheet.textContent).not.toContain("holds no permissions");
  });

  it("reads Needs reconnect and reconnects exactly as another row does, to the Gateway's own page", async () => {
    mocks.listMyConnections.mockResolvedValue({
      connections: [{ ...viaComposio, needsReconnect: true }],
    });
    mocks.reconnectConnection.mockResolvedValue({
      outcome: "provider",
      url: "/oauth/composio?state=s1",
    });
    const assign = vi
      .spyOn(window.location, "assign")
      .mockImplementation(() => undefined);
    await render();
    expect(rowFor("Google Workspace")[0]).toContain("Needs reconnect");
    const reconnect = [
      ...container.querySelectorAll<HTMLElement>("tbody button"),
    ].find((element) => element.textContent?.trim() === "Reconnect")!;
    await act(async () => reconnect.click());
    await settle();
    expect(mocks.reconnectConnection.mock.calls[0]![0]).toEqual({
      data: { providerId: "google-workspace", fresh: false },
    });
    // A path on this Gateway: the browser follows it from where it is.
    expect(assign).toHaveBeenCalledWith("/oauth/composio?state=s1");
    assign.mockRestore();
  });
});

describe("the person's own Composio", () => {
  it("sits under the accounts once Composio is on, and adds no row to them", async () => {
    mocks.getComposioStatus.mockResolvedValue({
      composio: "on",
      linked: true,
      account: "ada@composio.example",
      providers: null,
    });
    await render();
    const composio = section("Composio")!;
    expect(composio.textContent).toContain("Linked as ada@composio.example.");
    expect(
      [...composio.querySelectorAll("button")].map((button) =>
        button.textContent?.trim(),
      ),
    ).toEqual(["Unlink"]);
    expect(container.querySelectorAll("tbody tr")).toHaveLength(3);
    expect(
      section("Accounts used by your apps")!.compareDocumentPosition(composio) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("is absent for a member while Composio is off", async () => {
    await render();
    expect(section("Composio")).toBeNull();
  });
});

const OPENZEN = {
  id: "mcpc_openzen",
  kind: "native",
  app: { name: "OpenZen", hostname: "openzen.example.com" },
  organizationName: "Acme",
  clientName: "OpenZen for Mac",
  clientDomain: null,
  redirectHost: "127.0.0.1",
  apps: ["OpenZen"],
  access: "write",
  createdAt: "2026-10-25T10:00:00.000Z",
  lastUsedAt: "2026-10-26T10:00:00.000Z",
};

const CLAUDE = {
  ...OPENZEN,
  id: "mcpc_claude",
  kind: "mcp",
  app: null,
  clientName: "Claude",
  clientDomain: "claude.ai",
  redirectHost: "claude.ai",
  apps: "all",
};

/** The section under a heading. */
function section(title: string): HTMLElement | null {
  return (
    [...document.querySelectorAll<HTMLElement>("section")].find(
      (element) => element.querySelector("h2")?.textContent === title,
    ) ?? null
  );
}

describe("Apps on your devices", () => {
  it("lists native apps on their own page, with the app each opens, and no AI apps", async () => {
    mocks.listMyMcpConnections.mockResolvedValue({
      connections: [CLAUDE, OPENZEN],
    });
    await render(DeviceApps);
    const devices = section("Apps on your devices");
    expect(devices).not.toBeNull();
    const text = devices!.textContent ?? "";
    expect(text).toContain("OpenZen for Mac");
    expect(text).toContain("OpenZen");
    // An app on the person's own device isn't a warning, and one
    // organization isn't a column.
    expect(text).not.toMatch(/Unverified|127\.0\.0\.1|Organization/);
    expect(body()).not.toContain("Claude");
  });

  it("explains the empty state until a native app has signed in", async () => {
    mocks.listMyMcpConnections.mockResolvedValue({ connections: [CLAUDE] });
    await render(DeviceApps);
    expect(body()).toContain("No apps signed in yet");
  });

  it("signs a native app out by revoking its connection", async () => {
    mocks.listMyMcpConnections.mockResolvedValue({ connections: [OPENZEN] });
    await render(DeviceApps);
    await pressRowAction("OpenZen for Mac", "Sign out");
    expect(body()).toContain("Sign OpenZen for Mac out?");
    await confirm("Sign out");
    expect(mocks.revokeMyMcpConnection).toHaveBeenCalledTimes(1);
    expect(mocks.revokeMyMcpConnection.mock.calls[0]![0]).toEqual({
      data: { connectionId: "mcpc_openzen" },
    });
    expect(mocks.toast.success).toHaveBeenCalledWith("Signed out");
  });
});
