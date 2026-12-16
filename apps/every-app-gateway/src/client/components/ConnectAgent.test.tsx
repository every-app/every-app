// @vitest-environment happy-dom
/**
 * "Connect your agent", rendered for real (React in a DOM): a tab per client
 * with its own numbered steps, each command carrying the gateway's own /mcp
 * address, a tokens line under Other that fits the reader's role (members
 * cannot open /admin), and the dialog's way to the connections list and the
 * docs.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONNECT_AGENT_COPY } from "@/client/lib/connectAgentCopy";
import { ConnectAgentDialog, ConnectAgentSteps } from "./ConnectAgent";

// The links are router Links; the test has no router.
vi.mock("@tanstack/react-router", () => ({
  Link: ({
    to,
    children,
    ...props
  }: {
    to: string;
    children: React.ReactNode;
    className?: string;
    onClick?: () => void;
  }) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
}));

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLElement;
const address = () => `${window.location.origin}/mcp`;

function render(node: React.ReactNode) {
  act(() => root.render(node));
  return document.body;
}

function tab(label: string): HTMLElement {
  const found = [
    ...document.querySelectorAll<HTMLElement>('[role="tab"]'),
  ].find((element) => element.textContent === label);
  if (!found) throw new Error(`no tab ${label}`);
  return found;
}

/** The selected tab's panel (a closing panel can linger in the DOM). */
function panelText(): string {
  const selected = document.querySelector('[role="tab"][aria-selected="true"]');
  const id = selected?.getAttribute("aria-controls");
  return (id && document.getElementById(id)?.textContent) || "";
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
});

describe("ConnectAgentSteps", () => {
  it("shows the gateway's own /mcp address to copy", () => {
    const host = render(<ConnectAgentSteps role="member" />);
    expect(host.querySelector("code")?.textContent).toBe(address());
    expect(
      host.querySelector('button[aria-label="Copy to clipboard"]'),
    ).not.toBeNull();
  });

  it("has a tab per client, each command naming this gateway's address", () => {
    render(<ConnectAgentSteps role="member" />);
    expect(
      [...document.querySelectorAll('[role="tab"]')].map((t) => t.textContent),
    ).toEqual(CONNECT_AGENT_COPY.clients.map((client) => client.label));
    expect(panelText()).toContain("custom connector");

    act(() => tab("Claude Code").click());
    expect(panelText()).toContain(
      `claude mcp add --transport http everyapp ${address()}`,
    );
    act(() => tab("Codex").click());
    expect(panelText()).toContain(`codex mcp add everyapp --url ${address()}`);
    expect(panelText()).not.toContain("codex mcp login");
    expect(panelText()).not.toContain("Callback URL");
    expect(panelText()).toContain("everyapp_list_apps");
    act(() => tab("Cursor").click());
    expect(panelText()).toContain(`"url": "${address()}"`);
  });

  it("configures the remote server once, then uses only its hidden sign-in prompt", () => {
    render(<ConnectAgentSteps role="member" />);
    act(() => tab("Codex").click());
    const group = document.querySelector(
      '[aria-label="Where does Codex run?"]',
    )!;
    const [local, remote] =
      group.querySelectorAll<HTMLElement>('[role="radio"]');
    expect(local?.getAttribute("aria-checked")).toBe("true");
    expect(local?.textContent).toBe("On this computer");
    expect(remote?.textContent).toBe("On another computer");
    act(() => remote!.click());
    const panel = document.getElementById(
      tab("Codex").getAttribute("aria-controls")!,
    )!;
    const snippets = () =>
      [...panel.querySelectorAll("code")].map((code) => code.textContent);
    const login = "codex mcp login everyapp --no-browser";
    expect(snippets()).toEqual([
      `[mcp_servers.everyapp]\nurl = "${address()}"`,
      login,
    ]);
    expect(panelText()).toContain("~/.codex/config.toml");
    expect(panelText()).toContain("only the latest link");
    expect(panelText()).toContain("Callback URL (input hidden)");
    expect(panelText()).toContain("Ctrl+C");
    expect(panelText()).toContain("at least one tool");
    expect(panelText()).toContain("everyapp_list_apps");
    expect(panel.querySelector("textarea, input[type=text]")).toBeNull();

    act(() =>
      panel.querySelector<HTMLElement>('input[type="checkbox"]')!.click(),
    );
    expect(snippets()).toEqual([login]);
    expect(panelText()).not.toContain("config.toml");
    expect(panelText()).toContain(`codex mcp get everyapp shows ${address()}`);
    expect(panelText()).toContain("close old tabs");
    expect(panelText().indexOf("everyapp_list_apps")).toBeLessThan(
      panelText().indexOf(login),
    );
    act(() => local!.click());
    expect(snippets()).toEqual(["codex mcp login everyapp"]);
    expect(panelText()).not.toContain("Callback URL");
  });

  it("numbers each client's own steps under its tab", () => {
    render(<ConnectAgentSteps role="member" />);
    for (const client of CONNECT_AGENT_COPY.clients) {
      act(() => tab(client.label).click());
      const panel = document.getElementById(
        tab(client.label).getAttribute("aria-controls") ?? "",
      );
      // The numbers are the ordered list's own (Optic's o-ws-steps draws
      // them), so the steps are its items, in order.
      const list = panel?.querySelector("ol");
      expect(list?.className).toContain("o-ws-steps");
      const steps = [...(list?.querySelectorAll(":scope > li") ?? [])];
      expect(steps.map((step) => step.querySelector("p")?.textContent)).toEqual(
        client.steps.map((step) => step.text),
      );
    }
  });

  it("under Other, sends owners and admins to Tokens and tells members to ask", () => {
    render(<ConnectAgentSteps role="admin" />);
    expect(document.querySelector('a[href="/admin/tokens"]')).toBeNull();
    act(() => tab("Other").click());
    expect(document.querySelector('a[href="/admin/tokens"]')).not.toBeNull();

    render(<ConnectAgentSteps role="member" />);
    act(() => tab("Other").click());
    expect(document.querySelector('a[href="/admin/tokens"]')).toBeNull();
    expect(panelText()).toContain(CONNECT_AGENT_COPY.token.member);

    render(<ConnectAgentSteps role={undefined} />);
    act(() => tab("Other").click());
    expect(document.body.textContent).not.toContain("personal access token");
  });
});

describe("ConnectAgentDialog", () => {
  it("links to the connections list and the docs, and closes on leaving", () => {
    const onClose = vi.fn();
    render(<ConnectAgentDialog role="member" onClose={onClose} />);
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain(CONNECT_AGENT_COPY.title);
    const connections = dialog?.querySelector<HTMLAnchorElement>(
      'a[href="/connections/agents"]',
    );
    expect(
      dialog?.querySelector('a[href="https://everyapp.com/docs/connect-ai"]'),
    ).not.toBeNull();
    act(() => connections?.click());
    expect(onClose).toHaveBeenCalled();
  });
});
