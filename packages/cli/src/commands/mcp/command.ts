import { buildCommand, buildRouteMap } from "@stricli/core";
import { REMOTE_MCP_CREDENTIAL_KINDS, REMOTE_MCP_RISK_DEFAULTS } from "@every-app/sdk/internal";
import { CLI } from "@/lib/output/command";
import { apiFlags as connectFlags } from "../flags";

const idParameter = {
  placeholder: "id",
  brief: "The MCP app (mcp list names them): dataforseo, the id a server was added as, or the server's URL",
  parse: String,
} as const;

const addCommand = buildCommand({
  loader: async () => {
    const { add } = await import(".");
    return add;
  },
  parameters: {
    positional: {
      kind: "tuple",
      parameters: [
        {
          placeholder: "url",
          brief: "The server's MCP address (https://, the one URL the Gateway ever sends its credential to)",
          parse: String,
        },
      ],
    },
    flags: {
      name: {
        kind: "parsed",
        parse: String,
        brief: "The app's id and tool prefix (default: from the URL's host, https://mcp.treg.to/mcp → treg)",
        optional: true,
      },
      auth: {
        kind: "enum",
        values: REMOTE_MCP_CREDENTIAL_KINDS,
        brief:
          "How the Gateway authenticates to the server (default: OAuth when its 401 names resource metadata, none when it answers without a credential)",
        optional: true,
      },
      header: {
        kind: "parsed",
        parse: String,
        brief: "With --auth header: the header the server reads the credential from (X-Api-Key)",
        optional: true,
      },
      prefix: {
        kind: "parsed",
        parse: String,
        brief: "With --auth bearer: the scheme instead of Bearer (Token); with --auth header: what goes before the value",
        optional: true,
      },
      param: {
        kind: "parsed",
        parse: String,
        brief: "With --auth query: the query parameter the server reads the credential from (api_key)",
        optional: true,
      },
      provider: {
        kind: "parsed",
        parse: String,
        brief:
          "Use a provider the Gateway has as the credential (provider list names them): an API key, or an OAuth provider; the URL's host must be one of its hosts",
        placeholder: "id",
        optional: true,
      },
      scopes: {
        kind: "parsed",
        parse: String,
        brief: "Limit OAuth access to up to 40 comma-separated scopes. Defaults to all advertised scopes.",
        placeholder: "scope,scope",
        optional: true,
      },
      "client-id": {
        kind: "parsed",
        parse: String,
        brief: "Retired. Paste a manually registered client in Settings → Installed apps → Add MCP server.",
        placeholder: "id",
        optional: true,
      },
      "client-secret-from-env": {
        kind: "parsed",
        parse: String,
        brief: "Retired. Paste the secret with the client in Settings → Installed apps → Add MCP server.",
        placeholder: "VAR",
        optional: true,
      },
      risk: {
        kind: "enum",
        values: REMOTE_MCP_RISK_DEFAULTS,
        brief:
          "How a tool's risk is decided: from the server's hints, unknown as write (annotations, the default), or every tool read or write",
        optional: true,
      },
      description: {
        kind: "parsed",
        parse: String,
        brief: "What the app is for, as Settings → Installed apps and everyapp_list_apps say it (default: the server's own description)",
        optional: true,
      },
      "from-env": {
        kind: "parsed",
        parse: String,
        brief: "Retired. After adding a static credential, run secret set <NAME> --from-env <VAR>.",
        placeholder: "VAR",
        optional: true,
      },
      force: {
        kind: "boolean",
        brief: "Add a server that asks for a credential with none (its tools won't list until it has one)",
        optional: true,
      },
      "no-open": {
        kind: "boolean",
        brief: "Print the OAuth connect page without opening it in the browser",
        optional: true,
      },
      ...connectFlags,
    },
  },
  docs: {
    brief: "Add any remote MCP server as an MCP app: its tools reach members' AI clients through the Gateway's /mcp",
    fullDescription: [
      "The Gateway serves the server's tools on its own /mcp under <id>_<tool> names, holding the",
      "server's credential itself: every call is attributed to the member, audited and counted",
      "(MCP servers added by URL aren't metered: no cap applies), and read tools are told apart",
      "from write tools. The owners and the admins can use it at once; an admin grants others",
      "in Settings → Installed apps → Manage access.",
      "",
      "The Gateway checks the server and leaves an existing app unchanged. A server that",
      "accepts anonymous requests needs no credential. The Gateway discovers OAuth when the",
      "server advertises it. Otherwise, if the server requires a credential, choose --auth",
      "or --provider. Use --force only to add the server without credentials.",
      "",
      "With --provider <id>, the Gateway uses an existing provider for this host.",
      "With --auth bearer, header, query or basic, set the key in a separate terminal command",
      "using the setting name printed by add. Type it at the prompt or use --from-env there.",
      "For example, for a server added as notes:",
      `  ${CLI} secret set NOTES_MCP_TOKEN`,
      "",
      "With --auth oauth, the Gateway registers a client automatically. For a client that",
      "must be registered manually, use Settings → Installed apps → Add MCP server instead.",
      "By default, the Gateway requests every permission the server advertises, including",
      "write access. Use --scopes to request fewer. Each member connects their own account",
      "at the link printed by add. At a terminal add opens it for a new app unless --no-open.",
      "",
      "Examples:",
      `  ${CLI} mcp add https://mcp.deepwiki.com/mcp`,
      `  ${CLI} mcp add https://mcp.notes.example/mcp --auth bearer`,
      `  ${CLI} mcp add https://treg.to/mcp/`,
      `  ${CLI} mcp add https://api.example.org/mcp --name example --auth header --header X-Api-Key --risk read`,
      `  ${CLI} mcp add https://mcp.linear.app/mcp`,
      `  ${CLI} mcp add https://api.elevenlabs.io/v1/mcp --scopes convai_read`,
    ].join("\n"),
  },
});

const connectCommand = buildCommand({
  loader: async () => {
    const { connectAccount } = await import(".");
    return connectAccount;
  },
  parameters: {
    positional: { kind: "tuple", parameters: [idParameter] },
    flags: {
      "no-open": {
        kind: "boolean",
        brief: "Print the connect page without opening it in the browser",
        optional: true,
      },
      "no-wait": {
        kind: "boolean",
        brief: "Don't wait for the account to be connected",
        optional: true,
      },
      ...connectFlags,
    },
  },
  docs: {
    brief: "Connect an account to an MCP app that signs in with OAuth, or connect it again: opens the Gateway's connect page",
    fullDescription: [
      "For an MCP app whose credential is OAuth (mcp list says OAuth: <n> connected). The",
      "account is connected in the browser, by whoever signs in to the Gateway there: this",
      "command prints the Gateway's connect page and, at a terminal, opens it and waits up to",
      "five minutes for the Gateway to confirm your own connection. Sign in as the same person",
      "in the browser and CLI. Older Gateways may only return the page without waiting.",
      "Connecting again replaces that person's connection.",
      "",
      "Under --json or with no terminal it prints the page (data.connect.url) and doesn't wait.",
      "",
      "Examples:",
      `  ${CLI} mcp connect linear`,
      `  ${CLI} mcp connect https://mcp.linear.app/mcp --no-open`,
    ].join("\n"),
  },
});

const removeCommand = buildCommand({
  loader: async () => {
    const { remove } = await import(".");
    return remove;
  },
  parameters: {
    positional: { kind: "tuple", parameters: [idParameter] },
    flags: connectFlags,
  },
  docs: {
    brief: "Remove an MCP app: it leaves /mcp and Settings → Installed apps, and everyone's access to it goes",
    fullDescription: [
      "Like deleting an app: the Gateway stops serving its tools within 30 seconds, and",
      "everyone's access to it, the personal tokens bound to it, its tools snapshot and its",
      "place in AI connections go with it. Adding it again starts fresh. To stop serving it",
      `and keep all that, turn it off instead: ${CLI} mcp off <id>.`,
      "",
      "The Gateway cleans up an app's own provider and OAuth connections when safe. Shared",
      "credentials stay. Check the result for any settings that need an operator. To revoke",
      "access at the source, revoke the grant or key at the provider too.",
      "",
      "Example:",
      `  ${CLI} mcp remove treg`,
    ].join("\n"),
  },
});

const onCommand = buildCommand({
  loader: async () => {
    const { on } = await import(".");
    return on;
  },
  parameters: {
    positional: { kind: "tuple", parameters: [idParameter] },
    flags: connectFlags,
  },
  docs: {
    brief: "Turn an MCP app on: its tools reach members' AI clients through the Gateway's /mcp",
    fullDescription: [
      "An MCP app is a data provider (DataForSEO, built in) or any remote MCP server added with",
      `${CLI} mcp add <url>, offered as an app of the Gateway's own with no page and nothing to`,
      "deploy: the Gateway serves its tools on its /mcp under <id>_<tool> names, with its own key,",
      "and counts and audits every call like an app's. It appears under MCP apps in Settings → Installed apps.",
      "",
      "First enable a built-in in the installation workspace. Owners and admins can use it. An",
      "admin grants other members with Manage access. On after off serves it again at once,",
      "with everyone's access kept. The key is a Gateway setting the tools need (mcp list names",
      "it):",
      `  ${CLI} secret set DATAFORSEO_API_KEY`,
      "",
      "Examples:",
      `  ${CLI} mcp on dataforseo`,
      `  ${CLI} mcp on treg --json`,
    ].join("\n"),
  },
});

const offCommand = buildCommand({
  loader: async () => {
    const { off } = await import(".");
    return off;
  },
  parameters: {
    positional: { kind: "tuple", parameters: [idParameter] },
    flags: connectFlags,
  },
  docs: {
    brief: "Turn an MCP app off: its tools leave /mcp, and everyone's access is kept for on",
    fullDescription: [
      "The Gateway stops serving the app's tools within 30 seconds and the home page stops",
      "listing it. Everyone's access, the personal tokens bound to it and its tools snapshot",
      `are kept, so ${CLI} mcp on <id> serves it again at once. To remove it for good, with`,
      `all of that: ${CLI} mcp remove <id>.`,
      "",
      "Example:",
      `  ${CLI} mcp off dataforseo`,
    ].join("\n"),
  },
});

const listCommand = buildCommand({
  loader: async () => {
    const { list } = await import(".");
    return list;
  },
  parameters: { positional: { kind: "tuple", parameters: [] }, flags: connectFlags },
  docs: {
    brief: "List the MCP apps: built-in and added, on or off, their tools and whether each key is set",
    fullDescription: [
      "A key's value can't be read back; only whether it is set.",
      "",
      "Example:",
      `  ${CLI} mcp list`,
    ].join("\n"),
  },
});

const showCommand = buildCommand({
  loader: async () => {
    const { show } = await import(".");
    return show;
  },
  parameters: {
    positional: { kind: "tuple", parameters: [idParameter] },
    flags: connectFlags,
  },
  docs: {
    brief: "Show an MCP app: its address, credential, status, last tool listing and every tool with its risk",
    fullDescription: [
      "For a remote server: the URL, how the Gateway authenticates, its provider, whether the key",
      "is set (and set for the hosts it has now), or for OAuth how many accounts are connected",
      "and the connect page, the risk default, when the tools were last listed",
      "(and the error if that failed), then every tool the server listed: its name on the Gateway,",
      "the server's own name, its risk and where that comes from (the server's hint, the app's",
      "default, your override), and whether it is on.",
      "",
      "Examples:",
      `  ${CLI} mcp show treg`,
      `  ${CLI} mcp show dataforseo --json`,
    ].join("\n"),
  },
});

const refreshCommand = buildCommand({
  loader: async () => {
    const { refresh } = await import(".");
    return refresh;
  },
  parameters: {
    positional: { kind: "tuple", parameters: [{ ...idParameter, optional: true }] },
    flags: connectFlags,
  },
  docs: {
    brief: "Ask the Gateway to refresh an MCP app's tool list",
    fullDescription: [
      "Use this after the server changes its tools. The app, its access and its settings stay.",
      "With no id this changes nothing and lists the apps and their last listing errors.",
      "",
      "Example:",
      `  ${CLI} mcp refresh treg`,
    ].join("\n"),
  },
});

const toolCommand = buildCommand({
  loader: async () => {
    const { tool } = await import(".");
    return tool;
  },
  parameters: {
    positional: {
      kind: "tuple",
      parameters: [
        idParameter,
        {
          placeholder: "tool",
          brief: "The tool: the server's name for it, or its name on the Gateway (mcp show lists both)",
          parse: String,
        },
      ],
    },
    flags: {
      risk: {
        kind: "enum",
        values: ["read", "write", "annotations"],
        brief: "The tool's risk: read or write; annotations drops your override",
        optional: true,
      },
      on: { kind: "boolean", brief: "List the tool (the default)", optional: true },
      off: { kind: "boolean", brief: "Leave the tool out: it isn't listed, and a call answers Unknown tool", optional: true },
      ...connectFlags,
    },
  },
  docs: {
    brief: "Override one tool of a remote MCP app: its risk, or whether it is listed at all",
    fullDescription: [
      "A tool's risk decides who can call it: read tools every connection, write tools only",
      "read & write ones; --off keeps a tool from every AI client. The server's hints decide it",
      "unless the app's --risk default or this override says otherwise. The Gateway lists the",
      "tools again on first use. A built-in MCP app's tools are its own and can't be changed",
      "here.",
      "",
      "Examples:",
      `  ${CLI} mcp tool treg delete_everything --off`,
      `  ${CLI} mcp tool treg get_report --risk read`,
      `  ${CLI} mcp tool treg search --risk annotations`,
    ].join("\n"),
  },
});

export const mcpRoutes = buildRouteMap({
  routes: {
    add: addCommand,
    connect: connectCommand,
    remove: removeCommand,
    on: onCommand,
    off: offCommand,
    list: listCommand,
    show: showCommand,
    refresh: refreshCommand,
    tool: toolCommand,
  },
  aliases: { ls: "list", enable: "on", disable: "off" },
  docs: {
    brief: "Offer MCP servers to members' AI clients as MCP apps, with the Gateway holding each one's key",
  },
});
