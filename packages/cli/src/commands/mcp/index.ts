/**
 * The CLI translates flags, renders the Gateway's answer and opens the
 * member's connect page. The Gateway owns discovery, grants, app state
 * and cleanup. No local registry reads, provider writes or secret values.
 */
import { setTimeout as sleep } from "node:timers/promises";
import {
  isProviderAppId,
  parseMcpScopes,
  type RemoteMcpCredentialKind,
  type RemoteMcpRiskDefault,
  type ToolRisk,
} from "@every-app/sdk/internal";
import { EveryAppError } from "@/lib/errors";
import { openInBrowser } from "@/lib/gateway/setup-link";
import { openGatewayApi, type JsonObject } from "@/lib/gatewayApi";
import { requireMcpAdmin } from "@/lib/gatewayApi/mcp";
import { CLI } from "@/lib/output/command";
import type { EventSink } from "@/lib/output/events";
import { canPromptInTerminal } from "@/lib/output/prompt";
import { commandLines, factLines, finish } from "@/lib/output/result";
import { runCommand } from "@/lib/output/run";
import { formatTable } from "@/lib/output/table";
import { terminalValue } from "@/lib/output/text";
import type { GatewayCommandFlags } from "../flags";

export interface AddFlags extends GatewayCommandFlags {
  name?: string;
  description?: string;
  risk?: RemoteMcpRiskDefault;
  auth?: RemoteMcpCredentialKind;
  scopes?: string;
  header?: string;
  prefix?: string;
  param?: string;
  provider?: string;
  "client-id"?: string;
  "client-secret-from-env"?: string;
  "from-env"?: string;
  force?: boolean;
  "no-open"?: boolean;
}

export interface ConnectFlags extends GatewayCommandFlags {
  "no-open"?: boolean;
  "no-wait"?: boolean;
}

export interface ToolFlags extends GatewayCommandFlags {
  risk?: ToolRisk | "annotations";
  on?: boolean;
  off?: boolean;
}

const obj = (value: unknown): JsonObject =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as JsonObject) : {};
const rows = (value: unknown): JsonObject[] => Array.isArray(value) ? value.map(obj) : [];
const str = (value: unknown, fallback = "") => typeof value === "string" ? value : fallback;
// Escape external values only for display. Keep the tool response intact for --json.
const lines = (...values: unknown[]) => values.map((v) => terminalValue(str(v))).filter(Boolean);
const cells = (...values: string[]) => values.map((value) => terminalValue(value));

function invalid(message: string, fix: string) {
  return new EveryAppError("REMOTE_MCP_INVALID", message, { fix });
}

/** Validate CLI-only combinations before opening a session. Never read a secret here. */
function authArgs(flags: AddFlags) {
  if (flags["client-id"] !== undefined || flags["client-secret-from-env"] !== undefined) {
    throw invalid(
      "Manually registered OAuth clients must be entered in the Gateway",
      "open Settings → Installed apps → Add MCP server and paste the client there. For automatic registration use --auth oauth alone",
    );
  }
  if (flags["from-env"] !== undefined) {
    throw invalid(
      "Set the key separately so it never passes through an MCP tool",
      `omit --from-env, then use the setting printed by add: ${CLI} secret set <NAME> --from-env <VAR> --gateway <URL>`,
    );
  }
  const scopes = flags.scopes === undefined ? undefined : parseMcpScopes(flags.scopes);
  if (scopes && !scopes.length) throw invalid("--scopes is empty", "name at least one scope, or omit --scopes to request all");
  if (flags.provider !== undefined && (flags.auth || scopes)) {
    throw invalid("--provider already selects the credential", "omit --auth and --scopes, or omit --provider");
  }
  const kind = flags.provider !== undefined ? "provider" : flags.auth ?? (scopes ? "oauth" : "auto");
  if (scopes && kind !== "oauth") throw invalid("--scopes is for OAuth", "omit --scopes or use --auth oauth");
  if (flags.header !== undefined && kind !== "header") {
    throw invalid("--header requires --auth header", "omit --header or use --auth header");
  }
  if (flags.param !== undefined && kind !== "query") {
    throw invalid("--param requires --auth query", "omit --param or use --auth query");
  }
  if (flags.prefix !== undefined && kind !== "header" && kind !== "bearer") {
    throw invalid("--prefix requires --auth header or bearer", "omit --prefix or select one of those methods");
  }
  return { kind, scopes, provider: flags.provider, header: flags.header, prefix: flags.prefix, param: flags.param };
}

/** Scope operator instructions to the same Gateway even when the CLI selected it by name. */
function withSetup(result: JsonObject, gateway: string): JsonObject {
  const setup = str(result["setupCommand"]);
  const settings = /^(?:(?:pnpm|npx|yarn) )?everyapp secret set ([A-Z][A-Z0-9_]*(?: [A-Z][A-Z0-9_]*)*)$/.exec(setup);
  return settings ? { ...result, setupCommand: `${CLI} secret set ${settings[1]} --gateway ${gateway}` } : result;
}

/** Only open the Gateway's own connect page, never a server-supplied link. */
function connectUrl(gateway: string, link: unknown): string | null {
  if (typeof link !== "string" || !URL.canParse(link, gateway)) return null;
  const url = new URL(link, gateway);
  if (url.origin !== new URL(gateway).origin || url.username || url.password || !url.pathname.startsWith("/connect/")) return null;
  return url.href;
}

/** Preserve the CLI's top-level fields for scripts that also use mcp connect. */
function appSummary(app: JsonObject, gateway: string): JsonObject {
  const credential = obj(app["credential"]);
  const url = connectUrl(gateway, credential["connect"]);
  return {
    ...withSetup(app, gateway),
    on: app["status"] !== "off",
    ...(url && credential["state"] !== "no_client" ? { connect: { url } } : {}),
  };
}

export function add(flags: AddFlags, url: string) {
  return runCommand(flags, async (out) => {
    const auth = authArgs(flags);
    const api = await openGatewayApi({ flags, out });
    await requireMcpAdmin(api);
    const result = withSetup(await api.call("everyapp_mcp_add", {
      url, id: flags.name, description: flags.description, risk: flags.risk, auth, force: flags.force,
    }), api.gateway);
    const id = str(result["id"]);
    const label = terminalValue(id);
    const added = result["added"] === true;
    const connect = connectUrl(api.gateway, obj(result["connect"])["url"]);
    const open = added && !flags["no-open"] && canPromptInTerminal(flags.json ?? false);
    const opened = connect && open ? await openInBrowser(connect) : false;
    const scopes = obj(result["oauth"])["scopes"];
    finish(out, {
      headline: added ? `Added ${label} to ${api.gateway}` : `${label} was already added to ${api.gateway} (${terminalValue(str(result["status"]))})`,
      blocks: [
        connect ? factLines([{ label: "Connect", value: connect }]) : [],
        commandLines("Set the key", lines(result["setupCommand"])),
        result["status"] === "off" ? commandLines("Turn on", [`${CLI} mcp on ${label} --gateway ${api.gateway}`]) : [],
        lines(result["lastError"]),
      ],
      detail: [
        ...lines(result["next"]),
        ...(Array.isArray(scopes) ? [`OAuth scopes: ${terminalValue(scopes.join(", "))}`] : []),
      ],
      data: {
        ...result, gateway: api.gateway, added, on: result["status"] !== "off",
        mcp: { url: `${api.gateway}/mcp`, toolPrefix: `${id}_` },
        ...(connect ? { opened } : {}),
      },
    });
  });
}

export function remove(flags: GatewayCommandFlags, app: string) {
  return runCommand(flags, async (out) => {
    const api = await openGatewayApi({ flags, out });
    await requireMcpAdmin(api);
    const result = await api.call("everyapp_mcp_remove", { app, confirm: true });
    const removed = obj(result["removed"]);
    const cleanup = obj(result["cleanup"]);
    const settings = cleanup["settings"];
    const check = cleanup["state"] === "operator" && Array.isArray(settings) && settings.length
      ? [`Check these settings on ${api.gateway}: ${terminalValue(settings.join(", "))}`]
      : [];
    finish(out, {
      headline: `Removed ${terminalValue(str(removed["id"], app))} from ${api.gateway}`,
      blocks: [lines(result["note"]), check],
      data: { ...result, ...removed, gateway: api.gateway, removed: true },
    });
  });
}

type Options = { flags: GatewayCommandFlags; out: EventSink };

async function changeStatus({ flags, out }: Options, app: string, on: boolean) {
  const api = await openGatewayApi({ flags, out });
  if (on && isProviderAppId(app)) await requireMcpAdmin(api);
  const result = withSetup(await api.call(on ? "everyapp_mcp_on" : "everyapp_mcp_off", { app }), api.gateway);
  const id = terminalValue(str(result["id"], app));
  const changed = result["changed"] === true;
  finish(out, {
    headline: changed ? `Turned ${id} ${on ? "on" : "off"} for ${api.gateway}` : `${id} was already ${on ? "on" : "off"}`,
    blocks: [
      lines(result["setupCommand"]),
      commandLines("Undo", changed ? [`${CLI} mcp ${on ? "off" : "on"} ${id} --gateway ${api.gateway}`] : []),
    ],
    data: { ...result, gateway: api.gateway, on, wasOn: on ? !changed : changed },
  });
}

// Also used by the provider on/off aliases.
export const turnOn = (options: Options, id: string) => changeStatus(options, id, true);
export const turnOff = (options: Options, id: string) => changeStatus(options, id, false);
export const on = (flags: GatewayCommandFlags, id: string) => runCommand(flags, (out) => turnOn({ flags, out }, id));
export const off = (flags: GatewayCommandFlags, id: string) => runCommand(flags, (out) => turnOff({ flags, out }, id));

function credentialOf(app: JsonObject) {
  const credential = obj(app["credential"]);
  if (credential["kind"] === "oauth") return `OAuth: ${credential["connections"]} connected`;
  if (credential["name"]) return `${credential["name"]}: ${credential["state"]}`;
  return str(app["auth"], "—");
}

function listApps(flags: GatewayCommandFlags, forRefresh: boolean) {
  return runCommand(flags, async (out) => {
    const api = await openGatewayApi({ flags, out });
    const result = await api.call("everyapp_mcp_list");
    const apps = rows(result["apps"]).map((app) => appSummary(app, api.gateway));
    finish(out, {
      headline: apps.length ? `MCP apps on ${api.gateway}` : `No MCP apps on ${api.gateway}`,
      ticked: false,
      blocks: [
        apps.length ? formatTable(["App", "Status", "Tools", "Credential", "Last error"], apps.map((app) => cells(
          str(app["id"]), str(app["status"]), String(app["tools"] ?? "—"), credentialOf(app), str(app["lastError"]),
        ))) : [],
        commandLines("Set up", [...new Set(lines(...apps.map((app) => app["setupCommand"])))]),
        forRefresh ? commandLines("Refresh", [`${CLI} mcp refresh <id> --gateway ${api.gateway}`]) : lines(result["mcp"]),
      ],
      data: { ...result, apps, gateway: api.gateway },
    });
  });
}

export const list = (flags: GatewayCommandFlags) => listApps(flags, false);

export function show(flags: GatewayCommandFlags, app: string) {
  return runCommand(flags, async (out) => {
    const api = await openGatewayApi({ flags, out });
    const result = await api.call("everyapp_mcp_show", { app });
    const summary = appSummary(obj(result["app"]), api.gateway);
    const tools = rows(result["tools"]);
    const facts = [
      ["URL", summary["url"]], ["Auth", summary["authLabel"]], ["Provider", summary["provider"]],
      ["Credential", credentialOf(summary)], ["Connect", obj(summary["connect"])["url"]],
      ["Risk", summary["risk"]], ["Listed", summary["listedAt"]], ["Error", summary["lastError"]],
    ].flatMap(([label, value]) => value == null ? [] : [{ label: String(label), value: terminalValue(String(value)) }]);
    finish(out, {
      headline: terminalValue(`${str(summary["name"], app)} (${summary["id"]}) is ${summary["status"]}`),
      ticked: false,
      blocks: [
        factLines(facts), lines(summary["setupCommand"]),
        tools.length ? formatTable(["Tool", "Server name", "Risk", "Source", "Status"], tools.map((tool) => cells(
          str(tool["name"]), str(tool["serverName"]), str(tool["risk"]), str(tool["source"]),
          str(tool["problem"]) || (tool["on"] ? "on" : "off"),
        ))) : [],
      ],
      data: { ...summary, ...result, app: summary, gateway: api.gateway },
    });
  });
}

export function refresh(flags: GatewayCommandFlags, app?: string) {
  if (!app) return listApps(flags, true);
  return runCommand(flags, async (out) => {
    const api = await openGatewayApi({ flags, out });
    const result = await api.call("everyapp_mcp_refresh", { app });
    const id = terminalValue(str(result["id"], app));
    finish(out, {
      headline: result["problem"] ? `Could not list ${id}'s tools` : `Refreshed ${id}'s tools`,
      ticked: !result["problem"],
      blocks: [lines(result["problem"]), result["tools"] == null ? [] : [`Tools: ${terminalValue(String(result["tools"]))}`]],
      data: { ...result, gateway: api.gateway },
    });
  });
}

export function tool(flags: ToolFlags, app: string, tool: string) {
  return runCommand(flags, async (out) => {
    if ((flags.on && flags.off) || (!flags.on && !flags.off && !flags.risk)) {
      throw invalid("Choose a single tool state or risk", "use --on or --off, --risk read|write|annotations, or both a state and risk");
    }
    const api = await openGatewayApi({ flags, out });
    const result = await api.call("everyapp_mcp_tool", {
      app, tool, risk: flags.risk, enabled: flags.on ? true : flags.off ? false : undefined,
    });
    finish(out, {
      headline: terminalValue(`Updated ${str(obj(result["tool"])["name"], tool)} on ${result["id"]}`),
      blocks: [lines(result["note"])],
      data: { ...result, gateway: api.gateway },
    });
  });
}

export function connectAccount(flags: ConnectFlags, app: string) {
  return runCommand(flags, async (out) => {
    const api = await openGatewayApi({ flags, out });
    const read = async () => obj((await api.call("everyapp_mcp_show", { app }))["app"]);
    const summary = appSummary(await read(), api.gateway);
    const id = terminalValue(str(summary["id"], app));
    const credential = obj(summary["credential"]);
    const url = str(obj(summary["connect"])["url"]);
    if (credential["kind"] !== "oauth" || !url) {
      throw new EveryAppError("MCP_APP_NO_ACCOUNT", `${id} has no OAuth account ready to connect`, {
        fix: terminalValue(str(summary["setupCommand"])) || `${CLI} mcp show ${id} --gateway ${api.gateway}`,
      });
    }
    const interactive = canPromptInTerminal(flags.json ?? false);
    const opened = Boolean(interactive && !flags["no-open"] && await openInBrowser(url));
    let connected: boolean | null = null;
    // Older Gateways don't expose the caller's grant time. A change in
    // the total number connected could be another member signing in.
    if (interactive && !flags["no-wait"] && "connectedAt" in credential) {
      out.emit({ type: "step", step: "mcp.connect", status: "start", message: `Connect ${id} in the browser: ${url}` });
      connected = false;
      const until = Date.now() + 300_000;
      for (let attempt = 0; attempt < 100 && Date.now() < until; attempt++) {
        await sleep(3000);
        const latest = await read();
        const current = obj(latest["credential"]);
        if (latest["rowId"] !== summary["rowId"] || current["provider"] !== credential["provider"]) break;
        if (typeof current["connectedAt"] === "number" && current["connectedAt"] !== credential["connectedAt"]) {
          connected = true;
          break;
        }
      }
      out.emit({
        type: "step", step: "mcp.connect", status: "ok",
        message: connected ? "Account connected" : "Connection not confirmed",
      });
    }
    finish(out, {
      headline: connected
        ? `Connected ${id}`
        : connected === false ? `No connection confirmed for ${id} yet` : `Connect ${id} in the browser`,
      ticked: connected === true,
      blocks: connected ? [] : [[url]],
      data: { id: str(summary["id"], app), gateway: api.gateway, connect: { url }, opened, connected },
    });
  });
}
