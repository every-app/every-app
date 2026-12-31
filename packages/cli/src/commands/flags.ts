/** The flags several commands take, said the same way everywhere. */

export const gatewayFlag = {
  kind: "parsed",
  parse: String,
  brief:
    "The Gateway's hostname, URL or name, when your Cloudflare login finds several (default: EVERYAPP_GATEWAY_URL)",
  optional: true,
} as const;

export const accountFlag = {
  kind: "parsed",
  parse: String,
  brief:
    "The Cloudflare account of the Gateway, when your login sees several (default: CLOUDFLARE_ACCOUNT_ID)",
  optional: true,
} as const;

/**
 * `--gateway` on a command that calls the Gateway's admin API
 * (lib/gatewayApi): its URL, or its name among the Gateways the Cloudflare
 * login finds.
 */
const apiGatewayFlag = {
  kind: "parsed",
  parse: String,
  brief:
    "The Gateway's hostname or URL (default: EVERYAPP_GATEWAY_URL, else the Gateway you signed in to with login --gateway, else the one your Cloudflare login finds; a name picks among several there)",
  optional: true,
} as const;

/** The same on every command: the event stream and its exit codes (lib/output/events.ts). */
export const jsonFlag = {
  kind: "boolean",
  brief:
    "Print NDJSON events on stdout and never prompt",
  optional: true,
} as const;

/** For a command whose result is the event (db query): its rows as NDJSON. */
export const resultJsonFlag = {
  kind: "boolean",
  brief: "Print the result as an NDJSON event",
  optional: true,
} as const;

export const verboseFlag = {
  kind: "boolean",
  brief:
    "Show every step, the full result and the output of what everyapp runs",
  optional: true,
} as const;

/**
 * Every command that is one Gateway tool (lib/gatewayApi): which Gateway,
 * and how to print. The credential is EVERYAPP_TOKEN or the browser
 * sign-in, never a flag.
 */
export const apiFlags = {
  gateway: apiGatewayFlag,
  "account-id": accountFlag,
  json: jsonFlag,
  verbose: verboseFlag,
} as const;

export const yesFlag = {
  kind: "boolean",
  brief:
    "Skip everyapp's confirmations (never Cloudflare's own questions, or replacing a Worker changed outside everyapp)",
  optional: true,
} as const;

/** `setup` and `update`: replace a live Gateway that is newer than the one this run deploys. */
export const downgradeFlag = {
  kind: "boolean",
  brief:
    "Replace a live Gateway that is newer than this one (a rollback: the older code goes back, the database keeps its migrations)",
  optional: true,
} as const;

/** `setup` and `update` from a checkout: replace a live Gateway from one that isn't its main branch. */
export const unmergedFlag = {
  kind: "boolean",
  brief:
    "From a checkout: replace the live Gateway even when the checkout has uncommitted Gateway changes or isn't on the remote's main branch",
  optional: true,
} as const;

/**
 * What a deploy of an app may take over, with the person's yes: `deploy`
 * and `install` declare these flags, and each refusal's `rerun` adds the one
 * it needs (TAKEOVER_FLAGS in lib/errors.ts).
 */
export const appTakeoverFlags = {
  "allow-delete-durable-object-data": {
    kind: "boolean",
    brief: "Deploy even though Durable Object classes were removed, deleting their data",
    optional: true,
  },
  "allow-delete-workflows": {
    kind: "boolean",
    brief: "Deploy even though Workflows were removed, deleting them and their instances",
    optional: true,
  },
  "enable-email-routing": {
    kind: "boolean",
    brief:
      "Turn on Email Routing for the app's inbound domains that don't route mail yet (locks their MX and SPF records to Cloudflare)",
    optional: true,
  },
  "replace-mx": {
    kind: "boolean",
    brief:
      "Turn on Email Routing even for a domain whose MX records deliver its mail elsewhere (Google Workspace...): they are replaced, and that mail stops arriving there",
    optional: true,
  },
  "register-providers": {
    kind: "boolean",
    brief:
      "Register the providers the app bundles, which tell the Gateway where to send their keys (--yes doesn't)",
    optional: true,
  },
  "approve-app-tools": {
    kind: "parsed",
    parse: String,
    placeholder: "digest",
    brief:
      "Approve the app permissions reviewed in a previous run (--yes doesn't)",
    optional: true,
  },
  "allow-account-wide-key": {
    kind: "boolean",
    brief:
      "Allow the Cloudflare key an app's pipelines need, which can also read details about the account's other data catalogs, such as bucket, table and column names and row counts, but not the rows: only for an app you trust (--yes doesn't)",
    optional: true,
  },
} as const;

/** The flags of a command that acts on the Gateway. */
export interface GatewayCommandFlags {
  gateway?: string;
  "account-id"?: string;
  json?: boolean;
  verbose?: boolean;
}

/** `deploy`'s and `install`'s flags: the Gateway's, the takeovers, and the two of their own. */
export interface AppDeployFlags extends GatewayCommandFlags {
  yes?: boolean;
  "allow-delete-durable-object-data"?: boolean;
  "allow-delete-workflows"?: boolean;
  "enable-email-routing"?: boolean;
  "replace-mx"?: boolean;
  "register-providers"?: boolean;
  "approve-app-tools"?: string;
  "allow-account-wide-key"?: boolean;
  "no-wait"?: boolean;
}
