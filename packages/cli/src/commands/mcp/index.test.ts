/** Exercise the real admin client. Only the browser, clock and HTTP boundary are faked. */
import { stripVTControlCharacters } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setExitCode } from "@/lib/exit-code";
import { openInBrowser } from "@/lib/gateway/setup-link";
import type { JsonObject } from "@/lib/gatewayApi";
import * as mcp from ".";

vi.mock("@/lib/gateway/setup-link", () => ({ openInBrowser: vi.fn(async () => true) }));
vi.mock("node:timers/promises", async (original) => ({
  ...await original<typeof import("node:timers/promises")>(),
  setTimeout: vi.fn(async () => {}),
}));

const gateway = "https://apps.example.com";
const flags = { gateway, json: true };
const url = "https://mcp.example.org/mcp";
const connect = `${gateway}/connect/notes-mcp`;
const app = { id: "notes", name: "Notes", url, status: "on", tools: 3 };
const apps = { apps: [app], features: ["managed-mcp-apps"] };
const calls: [string, JsonObject][] = [];
const output: string[] = [];
const terminal = { stdin: process.stdin.isTTY, stderr: process.stderr.isTTY };
let answer: (name: string) => JsonObject | string;

function tty(on: boolean) {
  Object.defineProperty(process.stdin, "isTTY", { value: on, configurable: true });
  Object.defineProperty(process.stderr, "isTTY", { value: on, configurable: true });
}

const last = () => JSON.parse(output.at(-1)!) as JsonObject;
beforeEach(() => {
  calls.length = output.length = 0;
  answer = () => apps;
  tty(false);
  vi.stubEnv("CI", "");
  vi.stubEnv("EVERYAPP_TOKEN", "epat_test");
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => (output.push(String(chunk)), true));
  vi.spyOn(process.stderr, "write").mockImplementation((chunk) => (output.push(String(chunk)), true));
  vi.stubGlobal("fetch", vi.fn(async (address: string | URL, init: RequestInit) => {
    expect(String(address)).toBe(`${gateway}/mcp`);
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer epat_test");
    const body = JSON.parse(String(init.body));
    expect(body.method).toBe("tools/call");
    const { name, arguments: args } = body.params;
    calls.push([name, args]);
    const value = answer(name);
    const result = typeof value === "string"
      ? { content: [{ type: "text", text: value }], isError: true }
      : { content: [{ type: "text", text: "{}" }], structuredContent: value };
    return Response.json({ jsonrpc: "2.0", id: body.id, result });
  }));
});
afterEach(() => {
  setExitCode(0);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  Object.defineProperty(process.stdin, "isTTY", { value: terminal.stdin, configurable: true });
  Object.defineProperty(process.stderr, "isTTY", { value: terminal.stderr, configurable: true });
});

describe("mcp add", () => {
  it("lets the Gateway discover all scopes and preserves every permission in the answer", async () => {
    const scopes = Array.from({ length: 165 }, (_, i) => `scope:${i}`);
    answer = (name) => name === "everyapp_mcp_list" ? apps : { ...app, added: true, connect: { url: connect }, oauth: { scopes } };
    await mcp.add(flags, url);
    expect(calls).toEqual([
      ["everyapp_mcp_list", {}],
      ["everyapp_mcp_add", { url, auth: { kind: "auto" } }],
    ]);
    expect(last()).toMatchObject({ type: "done", data: { gateway, id: "notes", added: true, oauth: { scopes }, opened: false } });
    expect(openInBrowser).not.toHaveBeenCalled();
  });

  it("passes an explicit scope selection intact", async () => {
    answer = (name) => name === "everyapp_mcp_list" ? apps : { ...app, added: true, connect: { url: connect } };
    await mcp.add({ ...flags, name: "notes", scopes: "read, query:read", description: "Reports", risk: "read" }, url);
    expect(calls[1]).toEqual(["everyapp_mcp_add", {
      url, id: "notes", description: "Reports", risk: "read", auth: { kind: "oauth", scopes: ["read", "query:read"] },
    }]);
    expect(last()).toMatchObject({ type: "done", data: { id: "notes", added: true } });
  });

  it("leaves a repeated add alone, including browser state", async () => {
    tty(true);
    answer = (name) => name === "everyapp_mcp_list" ? apps : { ...app, added: false, connect: { url: connect } };
    await mcp.add({ gateway }, url);
    expect(calls).toHaveLength(2);
    expect(openInBrowser).not.toHaveBeenCalled();
    expect(output.join("")).toContain("already added");
  });

  it("passes the header name and displays the Gateway's setup command without handling a value", async () => {
    answer = (name) => name === "everyapp_mcp_list" ? apps : { ...app, added: true, setupCommand: "everyapp secret set NOTES_MCP_TOKEN" };
    await mcp.add({ gateway, auth: "header", header: "X-Key", prefix: "Token " }, url);
    expect(calls[1]).toEqual(["everyapp_mcp_add", { url, auth: { kind: "header", header: "X-Key", prefix: "Token " } }]);
    expect(output.join("")).toContain(`everyapp secret set NOTES_MCP_TOKEN --gateway ${gateway}`);
  });

  it("distinguishes an existing provider and explicit permission to add without credentials", async () => {
    answer = (name) => name === "everyapp_mcp_list" ? apps : { ...app, added: true };
    await mcp.add({ ...flags, provider: "acme" }, url);
    await mcp.add({ ...flags, force: true }, url);
    expect(calls[1]).toEqual(["everyapp_mcp_add", { url, auth: { kind: "provider", provider: "acme" } }]);
    expect(calls[3]).toEqual(["everyapp_mcp_add", { url, auth: { kind: "auto" }, force: true }]);
  });

  it.each([
    { scopes: " , " }, { scopes: "read", auth: "none" }, { provider: "notes", scopes: "read" },
    { "client-id": "private-client", "client-secret-from-env": "SECRET" },
    { "client-secret-from-env": "SECRET" }, { auth: "bearer", "from-env": "SECRET" },
  ] as mcp.AddFlags[])("rejects incompatible or retired options before opening a session %#", async (options) => {
    vi.stubEnv("SECRET", "private-value");
    await mcp.add({ ...flags, ...options }, url);
    expect(fetch).not.toHaveBeenCalled();
    expect(last()).toMatchObject({ type: "error", code: "REMOTE_MCP_INVALID", data: { fix: expect.any(String) } });
    expect(output.join("")).not.toMatch(/private-value|private-client/);
  });
});

describe("Gateway capabilities and errors", () => {
  it.each(["add", "remove", "on"] as const)("stops %s on old Gateways before any write", async (verb) => {
    answer = () => ({ apps: [] });
    await mcp[verb](flags, verb === "on" ? "dataforseo" : url);
    expect(calls).toEqual([["everyapp_mcp_list", {}]]);
    expect(last()).toMatchObject({ code: "GATEWAY_OUTDATED" });
  });

  it("marks failed discovery as safe to retry without retrying a write itself", async () => {
    answer = (name) => name === "everyapp_mcp_list" ? apps : "REMOTE_MCP_PROBE_FAILED: Server timed out";
    await mcp.add(flags, url);
    expect(last()).toMatchObject({ code: "GATEWAY_TOOL_ERROR", retryable: true, data: {code:"REMOTE_MCP_PROBE_FAILED"} });
    expect(calls).toHaveLength(2);
  });

  it("does not turn a refusal into an outdated Gateway or retry through a different path", async () => {
    answer = () => "FORBIDDEN: Only an admin can manage MCP apps";
    await mcp.remove(flags, url);
    expect(calls).toEqual([["everyapp_mcp_list", {}]]);
    expect(last()).toMatchObject({ code: "GATEWAY_TOOL_ERROR", data: { code: "FORBIDDEN" } });
  });

  it.each(["operator", "removed", "retained"])("keeps the Gateway's cleanup outcome for %s", async (state) => {
    const cleanup = { state, provider: "notes-mcp", settings: ["NOTES_MCP_TOKEN"], connections: 0 };
    answer = (name) => name === "everyapp_mcp_list" ? apps : { removed: { id: app.id }, cleanup, note: "Check the provider" };
    await mcp.remove(flags, url);
    expect(calls).toEqual([["everyapp_mcp_list", {}], ["everyapp_mcp_remove", { app: url, confirm: true }]]);
    expect(last()).toMatchObject({ data: { id: app.id, removed: true, cleanup, note: "Check the provider" } });
  });
});

describe("MCP management", () => {
  it("lists installed apps and treats a bare refresh as a read", async () => {
    await mcp.list(flags);
    await mcp.refresh(flags);
    expect(calls).toEqual([["everyapp_mcp_list", {}], ["everyapp_mcp_list", {}]]);
    expect(last()).toMatchObject({ data: { apps: [app], gateway } });
  });

  it("delegates id and URL resolution, activation, tool refresh and risk changes", async () => {
    answer = (name) => name === "everyapp_mcp_list" ? apps : { ...app, changed: true };
    await mcp.on(flags, "dataforseo");
    await mcp.off(flags, url);
    expect(last()).toMatchObject({ data: { id: app.id, on: false, wasOn: true } });
    await mcp.refresh(flags, "notes");
    await mcp.tool({ ...flags, off: true, risk: "write" }, url, "notes_append");
    await mcp.tool({ ...flags, risk: "annotations" }, "notes", "append");
    expect(calls).toEqual([
      ["everyapp_mcp_list", {}], ["everyapp_mcp_on", { app: "dataforseo" }],
      ["everyapp_mcp_off", { app: url }], ["everyapp_mcp_refresh", { app: "notes" }],
      ["everyapp_mcp_tool", { app: url, tool: "notes_append", enabled: false, risk: "write" }],
      ["everyapp_mcp_tool", { app: "notes", tool: "append", risk: "annotations" }],
    ]);
  });

  it("prints an undo command scoped to the Gateway the operator chose", async () => {
    answer = () => ({ id: "treg", changed: true, status: "off" });
    await mcp.off({ gateway }, "treg");
    expect(stripVTControlCharacters(output.join("")).trim()).toBe([
      `✓ Turned treg off for ${gateway}`,
      "",
      `Undo:  pnpm everyapp mcp on treg --gateway ${gateway}`,
    ].join("\n"));
  });

  it("keeps Gateway values on one terminal line and preserves the original JSON", async () => {
    const remote = { ...app, name: "Notes\rNext", lastError: "failed\nagain\u001b[31m" };
    const tools = [{ name: "notes_read", serverName: "read\titem", risk: "read", problem: "retry\nsoon" }];
    answer = (name) => name === "everyapp_mcp_list" ? { apps: [remote] } : { app: remote, tools };

    await mcp.list({ gateway });
    expect(output.join("")).toContain("failed\\nagain\\u001b[31m");
    output.length = 0;
    await mcp.show({ gateway }, app.id);
    const display = output.join("");
    expect(display).toContain("Notes\\rNext");
    expect(display).toContain("failed\\nagain\\u001b[31m");
    expect(display).toContain("read\\titem");
    expect(display).toContain("retry\\nsoon");

    await mcp.show(flags, app.id);
    expect(last()).toMatchObject({ data: { app: remote, tools } });
  });

  it("shows the app and each listed tool", async () => {
    const tools = [{ name: "notes_append", serverName: "append", risk: "write", on: true }];
    answer = () => ({ app, tools });
    await mcp.show(flags, url);
    expect(calls).toEqual([["everyapp_mcp_show", { app: url }]]);
    expect(last()).toMatchObject({ data: { app, id: app.id, on: true, tools } });
  });

  it("returns the OAuth link without opening or polling in JSON mode", async () => {
    answer = () => ({ app: { ...app, credential: { kind: "oauth", connect, connectedAt: null } } });
    await mcp.connectAccount(flags, url);
    expect(calls).toEqual([["everyapp_mcp_show", { app: url }]]);
    expect(last()).toMatchObject({ data: { connect: { url: connect }, connected: null, opened: false } });
    expect(openInBrowser).not.toHaveBeenCalled();
  });

  it("waits for this member's new connection even if another member signs in first", async () => {
    tty(true);
    answer = () => ({ app: { ...app, credential: {
      kind: "oauth", connect, connectedAt: calls.length >= 3 ? 20 : 10, connections: calls.length,
    } } });
    await mcp.connectAccount({ gateway }, "notes");
    expect(calls).toHaveLength(3);
    expect(openInBrowser).toHaveBeenCalledWith(connect);
    expect(output.join("")).toContain("Connected notes");
  });

  it("won't report success if a different app was added while connecting", async () => {
    tty(true);
    answer = () => ({ app: { ...app, rowId: String(calls.length), credential: {
      kind: "oauth", connect, connectedAt: calls.length === 1 ? null : 123,
    } } });
    await mcp.connectAccount({ gateway, "no-open": true }, "notes");
    expect(openInBrowser).not.toHaveBeenCalled();
    expect(calls).toHaveLength(2);
    expect(output.join("")).toContain("No connection confirmed");
  });

  it("doesn't open another origin in the operator's browser", async () => {
    tty(true);
    answer = () => ({ app: { ...app, credential: { kind: "oauth", connect: "https://other.example/connect/notes-mcp" } } });
    await mcp.connectAccount({ gateway }, "notes");
    expect(openInBrowser).not.toHaveBeenCalled();
    expect(output.join("")).toContain("no OAuth account");
  });
});
