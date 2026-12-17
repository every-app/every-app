/**
 * The workspace tools: every admin action of the gateway's UI (Admin →
 * Users, Groups, Apps, Usage, Activity, and the organization's name) as a
 * built-in on the gateway's own /mcp, under `everyapp_workspace_*`, plus
 * the member's own tokens, AI connections and app permissions.
 *
 * Only the definitions live here (name, title, a description written for
 * an AI client, risk, the lowest role that sees the tool, the input
 * schema), so the policy, the listing and the docs' drift test read one
 * source. The gateway supplies the handlers (`ToolBusDeps.workspace`,
 * apps/every-app-gateway/src/server/toolbus/workspace-tools.ts); without
 * them no workspace tool is listed.
 *
 * The schemas are the gateway's own and are checked whatever the value
 * count (execute.ts `ownSchema`), so they stay small: no regular
 * expressions, references or unions, `additionalProperties: false`, every
 * field described. Identifiers are what a person would type: a user by
 * email or id, an app by its manifest id or row id, a group by name or
 * `grp_` id, an invitation by id or email, a token by id or name.
 *
 * No workspace tool returns a credential that opens the Gateway:
 * `everyapp_workspace_invite` says whether the invitation was mailed and
 * never carries the link, password resets go to the user's inbox, and
 * tokens are listed and revoked, never created
 * (docs/design/2026-10-agent-parity.md, decision 2). The one secret a
 * tool returns is the webhook signing secret `everyapp_workspace_events_add`
 * generates, once, in its answer: it signs deliveries to the URL the
 * caller chose and opens nothing on the Gateway
 * (docs/design/2026-10-events-out.md, section 9).
 *
 * The MCP app tools (`everyapp_mcp_*`) are defined in mcpApps.ts and listed
 * here after these.
 */
import {
  EVENT_EMAIL_RECIPIENTS,
  EVENT_SECRET_MAX_LENGTH,
  EVENT_SECRET_MIN_LENGTH,
  EVENT_SUBSCRIPTIONS_MAX,
  EVENT_SUBSCRIPTION_NAME_MAX,
  EVENT_TYPES,
  EVENT_URL_MAX_LENGTH,
} from "@every-app/sdk/internal";
import { MCP_APP_TOOLS } from "./mcpApps";
import type { JsonObject, WorkspaceRole } from "./types";

export interface WorkspaceToolDefinition {
  /** Local name, after `everyapp_`: `workspace_users`, `my_tokens`. */
  name: string;
  title: string;
  description: string;
  risk: "read" | "write";
  /** The lowest organization role that sees and runs the tool. */
  minRole: WorkspaceRole;
  inputSchema: JsonObject;
  /**
   * The tool cannot be undone and asks for `confirm: true`; it is listed
   * with `destructiveHint: true` so a client can ask its user first.
   */
  irreversible?: true;
  /**
   * What the host must offer beyond the handlers: `providers` for a tool
   * that writes the provider registry (`WorkspaceHost.providers`, a
   * self-hosted gateway). Without it the tool is hidden and a call answers
   * Unknown tool, like one without a host.
   */
  needs?: "providers";
}

/**
 * The most rows `everyapp_workspace_activity` returns per page: the
 * gateway's `TOOL_CALL_PAGE_MAX` (McpToolCallRepository), which its test
 * pins to this.
 */
export const WORKSPACE_ACTIVITY_PAGE_MAX = 200;
const ACTIVITY_LIMIT_DEFAULT = 50;
/**
 * The largest time a cursor may name, in milliseconds since the epoch: the
 * JavaScript Date range (8.64e15), which the gateway's own filter bounds
 * the same way; past it the cursor would bind NaN.
 */
export const ACTIVITY_TIME_MAX_MS = 8_640_000_000_000_000;
/**
 * The most rows `everyapp_workspace_audit` returns per page: the SDK's
 * AUDIT_PAGE_MAX, which the gateway's test pins to this.
 */
export const WORKSPACE_AUDIT_PAGE_MAX = 200;
/** A type filter's length: the longest app event type (app.<id>.<64>) and some. */
const AUDIT_TYPE_MAX = 80;
/**
 * The most deliveries `everyapp_workspace_event_deliveries` returns per
 * page: the gateway's `DELIVERIES_PAGE_MAX` (server/events/subscriptions.ts),
 * which its test pins to this.
 */
export const WORKSPACE_EVENT_DELIVERIES_PAGE_MAX = 100;
const EVENT_DELIVERIES_LIMIT_DEFAULT = 20;
/**
 * Event types or patterns one subscription names, and the length of one:
 * the bounds of the server functions' schema (schemas/event-subscription.ts
 * in the gateway); the catalogue's own rule refuses a longer pattern anyway.
 */
const EVENT_PATTERNS_MAX = 50;
const EVENT_PATTERN_MAX = 80;
/** A delivery page's cursor: `<created_at ms>:<dlv_ id>`. */
const EVENT_CURSOR_MAX = 80;

/** Longest identifier a tool takes: an email, an id, a name. */
const ID_MAX = 254;
/** How many users or apps one set/add/remove names at most. */
const LIST_MAX = 500;
const ORGANIZATION_NAME_MAX = 64;
const GROUP_NAME_MAX = 60;
const GROUP_DESCRIPTION_MAX = 500;
const APP_NAME_MAX = 255;
const APP_DESCRIPTION_MAX = 1000;
/** A cap is a cent to a million dollars (AppCapService refuses a fraction of a cent). */
const COST_CAP_MIN_USD = 0.01;
const COST_CAP_MAX_USD = 1_000_000;

/** The `costUsd` field of the two cap tools. */
const COST_USD = (description: string) => ({
  type: ["number", "null"],
  description,
  minimum: COST_CAP_MIN_USD,
  maximum: COST_CAP_MAX_USD,
});

const NO_INPUT: JsonObject = {
  type: "object",
  properties: {},
  additionalProperties: false,
};

const id = (description: string) => ({
  type: "string",
  description,
  minLength: 1,
  maxLength: ID_MAX,
});

const USER = id(
  "The member: their email address, or their user id (from everyapp_workspace_users).",
);
const APP = id(
  "The app: its manifest id (as everyapp_list_apps lists it, e.g. `crm`), or its row id (from everyapp_workspace_apps).",
);
const GROUP = id(
  "The group: its name, or its id (`grp_…`, from everyapp_workspace_groups).",
);
const SUBSCRIPTION = id(
  "The event subscription: its id (`sub_…`, from everyapp_workspace_events), or its name. A name several subscriptions share is refused; use the id.",
);

/**
 * The catalogue as the add tool's description lists it, from the one list
 * the gateway emits by (EVENT_TYPES), so the two never drift. `ping` is
 * left out: only everyapp_workspace_events_test sends it, to one
 * subscription.
 */
const EVENT_TYPE_NAMES = EVENT_TYPES.map((info) => info.type)
  .filter((type) => type !== "ping")
  .join(", ");

const eventPatterns = (description: string) => ({
  type: "array",
  description,
  items: { type: "string", minLength: 1, maxLength: EVENT_PATTERN_MAX },
  maxItems: EVENT_PATTERNS_MAX,
});

const CONFIRM = {
  type: "boolean",
  description:
    "Must be true. The action cannot be undone; ask the person before calling.",
  const: true,
};

const list = (description: string) => ({
  type: "array",
  description,
  items: { type: "string", minLength: 1, maxLength: ID_MAX },
  maxItems: LIST_MAX,
});

function objectWith(
  properties: Record<string, unknown>,
  required: string[] = [],
): JsonObject {
  return {
    type: "object",
    properties,
    ...(required.length ? { required } : {}),
    additionalProperties: false,
  };
}

/**
 * The input of a tool that sets a list of members: the target (a group or
 * an app), then `users` (the full list) or `add` and/or `remove`.
 */
function membersChange(
  target: Record<string, unknown>,
  what: string,
): JsonObject {
  const [key] = Object.keys(target);
  return objectWith(
    {
      ...target,
      users: list(
        `The full list of ${what}, by email or user id. Replaces the current list; give this or add/remove, not both.`,
      ),
      add: list("Members to add (email or user id), keeping the rest."),
      remove: list("Members to take out (email or user id), keeping the rest."),
    },
    key ? [key] : [],
  );
}

const ADMIN_READ = { risk: "read", minRole: "admin" } as const;
const ADMIN_WRITE = { risk: "write", minRole: "admin" } as const;

/**
 * Every workspace tool, in the order tools/list shows them. Role `admin`
 * means owner or admin (no tool is the owner's alone since 2026-10-25; what
 * stays owner-only is inside the services: making or demoting an owner,
 * removing one); `member` is every member, on their own account only.
 */
export const WORKSPACE_TOOLS: readonly WorkspaceToolDefinition[] = [
  {
    ...ADMIN_READ,
    name: "workspace_show",
    title: "Show the workspace",
    description:
      "Show this organization: its id, name and slug, your role, whether the Gateway can send email, whether linked dev is on (`linkedDev`: on or off), whether Composio is on (`composio`: on or off), and how many members, pending invitations, groups and apps it has. Owners and admins.",
    inputSchema: NO_INPUT,
  },
  {
    ...ADMIN_READ,
    name: "workspace_users",
    title: "List members",
    description:
      "List the organization's members (id, name, email, role, whether deactivated, when the account was created and when they joined) and its pending invitations (id, email, role, when they expire; an expired one stays listed until canceled). Owners and admins.",
    inputSchema: NO_INPUT,
  },
  {
    ...ADMIN_WRITE,
    name: "workspace_invite",
    title: "Invite someone",
    description:
      "Invite an email address to the organization as a member or an admin. Creates the invitation and mails it when the Gateway can send email; the answer says whether it was mailed and never carries the invitation link (an admin copies it from Settings → Members). Refused for an address that is a member or already invited, and once the organization holds 100 pending invitations. Owners and admins.",
    inputSchema: objectWith(
      {
        email: {
          type: "string",
          description: "The email address to invite.",
          minLength: 3,
          maxLength: ID_MAX,
        },
        role: {
          type: "string",
          description: "The role they join with. Default member.",
          enum: ["member", "admin"],
          default: "member",
        },
      },
      ["email"],
    ),
  },
  {
    ...ADMIN_WRITE,
    name: "workspace_uninvite",
    title: "Cancel an invitation",
    description:
      "Cancel a pending invitation (an expired one too), by its id or the invited email address. Owners and admins.",
    inputSchema: objectWith(
      {
        invitation: id(
          "The invitation: its id (from everyapp_workspace_users), or the invited email address.",
        ),
      },
      ["invitation"],
    ),
  },
  {
    ...ADMIN_WRITE,
    name: "workspace_role",
    title: "Change a member's role",
    description:
      "Make a member an admin, an admin a member, or make or demote an owner. Only an owner changes an admin or an owner, or makes one; nobody changes their own role; the last owner is never demoted. Owners and admins.",
    inputSchema: objectWith(
      {
        user: USER,
        role: {
          type: "string",
          description: "The role to give.",
          enum: ["member", "admin", "owner"],
        },
      },
      ["user", "role"],
    ),
  },
  {
    ...ADMIN_WRITE,
    name: "workspace_deactivate",
    title: "Deactivate a member",
    description:
      "Lock a member out everywhere: no sign-in, every session ended, their personal access tokens and AI connections revoked. They stay listed and can be reactivated. Only an owner deactivates an admin; never yourself or an owner. Owners and admins.",
    inputSchema: objectWith({ user: USER }, ["user"]),
  },
  {
    ...ADMIN_WRITE,
    name: "workspace_reactivate",
    title: "Reactivate a member",
    description:
      "Let a deactivated member sign in again. Tokens and connections revoked at deactivation stay revoked. Owners and admins.",
    inputSchema: objectWith({ user: USER }, ["user"]),
  },
  {
    ...ADMIN_WRITE,
    name: "workspace_remove",
    title: "Remove a member",
    description:
      "Remove a member from the organization: their membership, app access, group places, tokens and AI connections go, and their account when it belongs to no other organization. Cannot be undone: needs confirm: true. Owners and admins; an owner is removed only by another owner, never the last one.",
    inputSchema: objectWith({ user: USER, confirm: CONFIRM }, [
      "user",
      "confirm",
    ]),
    irreversible: true,
  },
  {
    ...ADMIN_WRITE,
    name: "workspace_reset_email",
    title: "Send a password-reset email",
    description:
      "Mail a member a password-reset link. The link goes to their inbox, never to you. Refused where the Gateway sends no email (an admin copies a reset link from Settings → Members instead) or password sign-in is off; only for active members of this organization alone, never yourself or an owner. Owners and admins.",
    inputSchema: objectWith({ user: USER }, ["user"]),
  },
  {
    ...ADMIN_READ,
    name: "workspace_groups",
    title: "List groups",
    description:
      "List the organization's groups with their id (`grp_…`), name, description, and how many members and apps each has. Owners and admins.",
    inputSchema: NO_INPUT,
  },
  {
    ...ADMIN_WRITE,
    name: "workspace_group_create",
    title: "Create a group",
    description:
      "Create a group. Names are unique in the organization, letter case aside. Owners and admins.",
    inputSchema: objectWith(
      {
        name: {
          type: "string",
          description: "The group's name, 1 to 60 characters.",
          minLength: 1,
          maxLength: GROUP_NAME_MAX,
        },
        description: {
          type: "string",
          description: "What the group is for. Optional.",
          maxLength: GROUP_DESCRIPTION_MAX,
        },
      },
      ["name"],
    ),
  },
  {
    ...ADMIN_WRITE,
    name: "workspace_group_set",
    title: "Rename or describe a group",
    description:
      "Change a group's name or description. A field left out keeps its value. Owners and admins.",
    inputSchema: objectWith(
      {
        group: GROUP,
        name: {
          type: "string",
          description: "The new name, 1 to 60 characters.",
          minLength: 1,
          maxLength: GROUP_NAME_MAX,
        },
        description: {
          type: "string",
          description: "The new description; an empty string clears it.",
          maxLength: GROUP_DESCRIPTION_MAX,
        },
      },
      ["group"],
    ),
  },
  {
    ...ADMIN_WRITE,
    name: "workspace_group_delete",
    title: "Delete a group",
    description:
      "Delete a group. The app access it granted its members ends with it. Owners and admins.",
    inputSchema: objectWith({ group: GROUP }, ["group"]),
  },
  {
    ...ADMIN_READ,
    name: "workspace_group_members",
    title: "List a group's members",
    description:
      "List every member of the organization with whether they are in the group. Owners and admins.",
    inputSchema: objectWith({ group: GROUP }, ["group"]),
  },
  {
    ...ADMIN_WRITE,
    name: "workspace_group_members_set",
    title: "Set a group's members",
    description:
      "Set who is in a group: give `users` (the full list) or `add` and/or `remove` (changes to the current list). Only members of the organization. Owners and admins.",
    inputSchema: membersChange({ group: GROUP }, "the group's members"),
  },
  {
    ...ADMIN_READ,
    name: "workspace_group_apps",
    title: "List a group's apps",
    description:
      "List the organization's own apps with whether the group opens each. Owners and admins.",
    inputSchema: objectWith({ group: GROUP }, ["group"]),
  },
  {
    ...ADMIN_WRITE,
    name: "workspace_group_apps_set",
    title: "Set a group's apps",
    description:
      "Set which apps a group opens: give `apps` (the full list) or `add` and/or `remove` (changes to the current list), each app by manifest id or row id. Only the organization's own apps; a shared app is everyone's already. Owners and admins.",
    inputSchema: objectWith(
      {
        group: GROUP,
        apps: list(
          "The full list of apps the group opens, by manifest id or row id. Replaces the current list; give this or add/remove, not both.",
        ),
        add: list("Apps to grant (manifest id or row id), keeping the rest."),
        remove: list(
          "Apps to revoke (manifest id or row id), keeping the rest.",
        ),
      },
      ["group"],
    ),
  },
  {
    ...ADMIN_READ,
    name: "workspace_apps",
    title: "List apps",
    description:
      "List every app of the organization (and the shared apps on a hosted Gateway): row id, manifest id, name, description, status, whether it is available to everyone, how many members can open it (accessCount), and what it still needs before it opens (setup). Owners and admins.",
    inputSchema: NO_INPUT,
  },
  {
    ...ADMIN_WRITE,
    name: "workspace_app_set",
    title: "Edit an app",
    description:
      "Change an app's name, description, or whether it is available to everyone (every current and future member opens it; off, only owners, admins and the members and groups granted it do). A field left out keeps its value. Owners and admins.",
    inputSchema: objectWith(
      {
        app: APP,
        name: {
          type: "string",
          description: "The new name.",
          minLength: 1,
          maxLength: APP_NAME_MAX,
        },
        description: {
          type: "string",
          description: "The new description.",
          minLength: 1,
          maxLength: APP_DESCRIPTION_MAX,
        },
        everyone: {
          type: "boolean",
          description: "Whether the app is available to every member.",
        },
      },
      ["app"],
    ),
  },
  {
    ...ADMIN_READ,
    name: "workspace_app_access",
    title: "Who can open an app",
    description:
      "Whether the app is available to everyone (`app.everyone`), and every member of the organization with whether they hold a direct grant (`hasAccess`), whether their role opens it (`admin`: owners and admins open every app), and the groups that grant it to them (`viaGroups`). Owners and admins.",
    inputSchema: objectWith({ app: APP }, ["app"]),
  },
  {
    ...ADMIN_WRITE,
    name: "workspace_app_access_set",
    title: "Set who can open an app",
    description:
      'Set which members hold direct access to an app: give `users` (the full list) or `add` and/or `remove` (changes to the current list). Access through a group, an owner or admin role, or "available to everyone" is not touched here. Owners and admins.',
    inputSchema: membersChange({ app: APP }, "members with direct access"),
  },
  {
    ...ADMIN_WRITE,
    name: "workspace_app_cap",
    title: "Cap an app's monthly dollars",
    description:
      "Set the organization's monthly cap on an app's provider calls (Settings → Usage & limits): `costUsd` in dollars of provider-reported cost (counted only where the provider reports a price: OpenRouter, DataForSEO), or null for none of its own (the workspace default applies); or say the app has no cap whatever the workspace default (`unlimited: true` alone). A cap ends `unlimited`. The app is paused once the cap is reached. Answers the app's own cap (`monthlyCostCapMicros`), `capUnlimited`, and the cap that binds it now with its source (`effectiveMonthlyCostCapMicros`/`costCapSource`: `app`, `default`, or null). Owners and admins.",
    inputSchema: objectWith(
      {
        app: APP,
        costUsd: COST_USD(
          "US dollars of provider-reported cost per month, 0.01 to 1,000,000 in whole cents; null for no cap of its own (the workspace default applies unless `unlimited`).",
        ),
        unlimited: {
          type: "boolean",
          description:
            "No cap at all, even with a workspace default. Alone: a cap and unlimited together are refused.",
        },
      },
      ["app"],
    ),
  },
  {
    ...ADMIN_WRITE,
    name: "workspace_cap_default",
    title: "The workspace default cap",
    description:
      "Set or clear the organization's default monthly cap on provider calls (Settings → Usage & limits → Default monthly cap): what binds every app without a cap or `unlimited` of its own. `costUsd` in dollars of provider-reported cost (counted only where the provider reports a price: OpenRouter, DataForSEO), or null for no default. Answers `defaultMonthlyCostCapMicros`. Owners and admins.",
    inputSchema: objectWith(
      {
        costUsd: COST_USD(
          "US dollars of provider-reported cost per month for every app without its own cap, 0.01 to 1,000,000 in whole cents; null for no default.",
        ),
      },
      ["costUsd"],
    ),
  },
  {
    risk: "read",
    minRole: "member",
    name: "ai_show",
    title: "The default model",
    description:
      "What the workspace's default model resolves to now and why: the provider, its model, the source (the setting, the shipped order, or nothing configured yet), whether it is configured (its Gateway settings set; shown to owners and admins), whether calls go through Cloudflare AI Gateway, and every provider the default could be, in order, each with its state. What an app gets for `ai: { chat: true }`. Any member.",
    inputSchema: objectWith({}),
  },
  {
    ...ADMIN_WRITE,
    name: "ai_default",
    title: "Choose the default model",
    description:
      "Set the workspace's default model (Settings → Usage & limits → AI default; `everyapp ai default`): the provider id, and optionally the chat model to fill in when an app names none (the provider's catalog model when left out); or clear it (`clear: true`) so the shipped order decides (OpenRouter, Workers AI, OpenAI, Anthropic, Groq, Mistral, Gemini: the first whose key is set). Refused for an API provider, an entry without an OpenAI-shaped chat route (Cohere) or AI Gateway. A provider whose key isn't set is accepted: apps get ai_default_not_configured until the operator sets it from the terminal. Queues ai.default_changed when the choice changed. Owners and admins.",
    inputSchema: objectWith({
      provider: {
        type: "string",
        description:
          "The provider's id, as ai_show lists the candidates (openrouter, workers-ai, openai, …).",
        minLength: 2,
        maxLength: ID_MAX,
      },
      model: {
        type: "string",
        description:
          "The chat model to fill in when an app names none (anthropic/claude-sonnet-5.5); omitted, the provider's catalog model.",
        minLength: 1,
        maxLength: 200,
      },
      clear: {
        type: "boolean",
        description:
          "True to clear the choice: the shipped order decides again. Give this or provider, not both.",
      },
    }),
  },
  {
    ...ADMIN_WRITE,
    name: "workspace_app_delete",
    title: "Delete an app",
    description:
      "Delete an app from the catalog: it stops being served and leaves every list. Its Worker stays until `everyapp delete`. Cannot be undone: needs confirm: true. Owners and admins.",
    inputSchema: objectWith({ app: APP, confirm: CONFIRM }, ["app", "confirm"]),
    irreversible: true,
  },
  {
    ...ADMIN_READ,
    name: "workspace_usage",
    title: "Usage for a month",
    description:
      "What the organization's apps spent in a UTC month: per app, per member and per provider or capability, with the workspace default cap (`defaultMonthlyCostCapMicros`, in millionths of a dollar) and for each app its own cap (`monthlyCostCapMicros`), `capUnlimited`, the cap that binds it (`effectiveMonthlyCostCapMicros` with `costCapSource`: app or default) and whether it is `paused` this month. Owners and admins.",
    inputSchema: objectWith({
      month: {
        type: "string",
        description: "The month as YYYY-MM (UTC). Default: the current month.",
        minLength: 7,
        maxLength: 7,
      },
    }),
  },
  {
    ...ADMIN_READ,
    name: "workspace_activity",
    title: "Agent activity",
    description:
      "One page of the organization's MCP tool calls (the audit trail), newest first: who, through which credential and client, which tool, the decision and outcome. Never the arguments or results. Filter by app, member, decision, risk or time; page with `before` from the previous answer's `nextBefore`. Owners and admins.",
    inputSchema: objectWith({
      app: id(
        "Only calls to this app: its manifest id (a removed app's too, or `everyapp` for the Gateway's own tools) or its row id.",
      ),
      user: USER,
      decision: {
        type: "string",
        description: "Only calls that were allowed, or only blocked ones.",
        enum: ["allowed", "blocked"],
      },
      risk: {
        type: "string",
        description: "Only calls to tools of this risk.",
        enum: ["read", "write"],
      },
      since: {
        type: "string",
        description:
          "Only calls at or after this time, as an ISO 8601 date-time.",
        minLength: 4,
        maxLength: 40,
      },
      limit: {
        type: "integer",
        description: `Rows per page, 1 to ${WORKSPACE_ACTIVITY_PAGE_MAX}. Default ${ACTIVITY_LIMIT_DEFAULT}.`,
        minimum: 1,
        maximum: WORKSPACE_ACTIVITY_PAGE_MAX,
        default: ACTIVITY_LIMIT_DEFAULT,
      },
      before: {
        type: "object",
        description:
          "The previous page's `nextBefore`: the page continues before this row.",
        properties: {
          createdAt: {
            type: "integer",
            description: "The row's time in milliseconds since the epoch.",
            minimum: 0,
            // Past this `new Date(n)` is invalid, as the UI's filter bounds it.
            maximum: ACTIVITY_TIME_MAX_MS,
          },
          id: {
            type: "string",
            description: "The row's id.",
            minLength: 1,
            maxLength: 128,
          },
        },
        required: ["createdAt", "id"],
        additionalProperties: false,
      },
    }),
  },
  {
    ...ADMIN_READ,
    name: "workspace_audit",
    title: "Audit log",
    description:
      "One page of the organization's audit log, newest first: every event the Gateway recorded (members, apps, caps, connections, tokens, Access, MCP apps, providers, apps' own events), with who did it, the type in plain words, a one-line summary and what it was about; never an event's data, a secret or a tool's arguments. Test pings and tool calls stay out unless `type` names them (`tool.*`, `*`): everyapp_workspace_activity lists the calls. Filter by actor, type or time; page with `before` from the previous answer's `nextBefore`. Kept 90 days. Owners and admins.",
    inputSchema: objectWith({
      actor: id(
        "Only events this actor caused: a member's email or user id, an AI connection's or token's id, an app's id, or the operator's id from everyapp_workspace_audit's own `actor.id`.",
      ),
      type: {
        type: "string",
        description:
          "Only this event type (member.joined), every type under a prefix (member.*, app.crm.*), or * for everything, pings and tool calls included.",
        minLength: 1,
        maxLength: AUDIT_TYPE_MAX,
      },
      since: {
        type: "string",
        description:
          "Only events at or after this time, as an ISO 8601 date-time.",
        minLength: 4,
        maxLength: 40,
      },
      limit: {
        type: "integer",
        description: `Rows per page, 1 to ${WORKSPACE_AUDIT_PAGE_MAX}. Default ${ACTIVITY_LIMIT_DEFAULT}.`,
        minimum: 1,
        maximum: WORKSPACE_AUDIT_PAGE_MAX,
        default: ACTIVITY_LIMIT_DEFAULT,
      },
      before: {
        type: "object",
        description:
          "The previous page's `nextBefore`: the page continues before this row.",
        properties: {
          time: {
            type: "integer",
            description: "The row's time in milliseconds since the epoch.",
            minimum: 0,
            maximum: ACTIVITY_TIME_MAX_MS,
          },
          id: {
            type: "string",
            description: "The row's id.",
            minLength: 1,
            maxLength: 128,
          },
        },
        required: ["time", "id"],
        additionalProperties: false,
      },
    }),
  },
  {
    ...ADMIN_WRITE,
    name: "workspace_rename",
    title: "Rename the workspace",
    description:
      "Rename the organization. The slug (its address) stays as it is. Owners and admins.",
    inputSchema: objectWith(
      {
        name: {
          type: "string",
          description: "The new name, 1 to 64 characters.",
          minLength: 1,
          maxLength: ORGANIZATION_NAME_MAX,
        },
      },
      ["name"],
    ),
  },
  {
    ...ADMIN_WRITE,
    name: "workspace_linked_dev",
    title: "Linked dev on or off",
    description:
      "Turn linked dev on or off for the organization: whether its owners and admins may run `everyapp dev --gateway` against this Gateway, their app running on their own computer with its AI, email, provider and member calls going through the Gateway as them (counted, capped and audited like the deployed app's). Off by default; turning it off stops the tokens already issued on their next call. Answers `linkedDev` (on or off) and whether it `changed`; everyapp_workspace_show reads it. Owners and admins.",
    inputSchema: objectWith(
      {
        on: {
          type: "boolean",
          description: "true turns it on, false off.",
        },
      },
      ["on"],
    ),
  },
  {
    ...ADMIN_WRITE,
    name: "workspace_composio",
    title: "Composio on or off",
    description:
      "Turn Composio on or off for the organization. Composio is a third-party service where a person connects their accounts (Gmail, Slack, GitHub). While it is on, an OAuth provider this Gateway holds no OAuth app for is used through the accounts in each person's own Composio: each person links theirs once (everyapp_provider_composio_link), and an account becomes their connection when an app asks for it and they say yes. Requests to the accounts people use from Composio pass through Composio: say so to the person before turning it on. A provider the Gateway holds an OAuth app for is never served through Composio. Off by default. Turning it off deletes every link in the organization and every connection made through Composio, with the access apps had to them (`removed` counts them): while any exists it needs confirm: true, and without it the refusal says how many there are. Answers `composio` (on or off) and whether it `changed`; everyapp_workspace_show reads it. Owners and admins.",
    inputSchema: objectWith(
      {
        on: {
          type: "boolean",
          description: "true turns it on, false off.",
        },
        confirm: {
          type: "boolean",
          description:
            "Needed to turn it off while a link or a connection made through Composio exists: they are deleted and cannot be brought back. Ask the person before passing true.",
        },
      },
      ["on"],
    ),
  },
  // Usage reports (https://everyapp.com/docs/telemetry): the Gateway's
  // daily report to Every App, as Settings → General → Data sharing shows
  // and switches it.
  {
    ...ADMIN_READ,
    name: "workspace_telemetry_show",
    title: "Show usage reports",
    description:
      "Show whether this Gateway sends Every App its daily usage report, and the report itself. Answers `usageReports` (on or off); `reason` when off (`off`: turned off; `setting`: the TELEMETRY_DISABLED setting is set; `unpublished`: built from source, which never sends; `unavailable`: not a self-hosted Gateway); `startsAt` while the first report is still to come; `nextReport`, the exact JSON that would be sent next (rounded counts: members, apps, MCP servers, people and AI tool calls for each of Every App's own apps, for the organization's own apps together (`other`) and for the MCP servers together, the version; never a domain, a name, an email, the name of an app or MCP server of the organization's own, or anything inside an app); `lastReport` and `lastReportedDay`; and `endpoint`, where reports go. Owners and admins.",
    inputSchema: NO_INPUT,
  },
  {
    ...ADMIN_WRITE,
    name: "workspace_telemetry",
    title: "Usage reports on or off",
    description:
      "Turn this Gateway's daily usage report to Every App on or off. It is the person's choice: turn it off when they ask, and never turn it on without asking them. Off stops reports at once and deletes the random ID they carried; on again starts with a new one. Refused while the TELEMETRY_DISABLED setting is set. Answers what everyapp_workspace_telemetry_show answers, and whether it `changed`. Owners and admins.",
    inputSchema: objectWith(
      {
        on: {
          type: "boolean",
          description: "true turns reports on, false off.",
        },
      },
      ["on"],
    ),
  },
  // Events out (docs/design/2026-10-events-out.md, section 9): the
  // organization's event subscriptions, a test ping, the delivery log and
  // a redeliver, through the same service as Admin → Events.
  {
    ...ADMIN_READ,
    name: "workspace_events",
    title: "List event subscriptions",
    description:
      "List the organization's event subscriptions: id (`sub_…`), name, where it delivers (a webhook URL's host and path, never its query; or email to the owners, or to the owners and admins), the event types and patterns it takes, whether it is on, whether it is built in (Cap alerts), and its last delivery (when, and delivered, failed or dead) with the failures in a row. Never a signing secret. Owners and admins.",
    inputSchema: NO_INPUT,
  },
  {
    ...ADMIN_WRITE,
    name: "workspace_events_add",
    title: "Add an event subscription",
    description: `Subscribe a webhook URL (Slack's workflow webhook, Zapier, n8n, your own endpoint), or the organization's owners or owners and admins by email, to the Gateway's events. Give \`url\` or \`email\`, not both. A webhook URL is https on a public hostname, never the Gateway's own host or an app's. \`events\` takes types or patterns; none means every event. The types: ${EVENT_TYPE_NAMES}; patterns: a group (\`member.*\`, \`cap.*\`), an app's own events (\`app.crm.*\`, or \`app.crm.invoice.paid\`), or \`*\`. Every webhook delivery is signed with the subscription's secret (HMAC-SHA256 over the timestamp and the body, in the X-EveryApp-Signature header). Give \`secret\` when the receiver already has one; leave it out and the Gateway generates one and returns it once, in this answer, and never again. That secret only signs deliveries to this URL and opens nothing on the Gateway; the person must store it in their receiver now. At most ${EVENT_SUBSCRIPTIONS_MAX} subscriptions per organization. Owners and admins.`,
    inputSchema: objectWith({
      url: {
        type: "string",
        description:
          "The webhook URL every matching event is POSTed to, signed. Give this or email, not both.",
        minLength: 1,
        maxLength: EVENT_URL_MAX_LENGTH,
      },
      email: {
        type: "string",
        description:
          "Mail each event to the organization's owners (`owners`) or its owners and admins (`admins`) instead of a webhook. Give this or url, not both.",
        enum: [...EVENT_EMAIL_RECIPIENTS],
      },
      events: eventPatterns(
        "Event types (`member.joined`) or patterns (`member.*`, `app.crm.*`, `*`) to deliver. Leave it out for every event.",
      ),
      name: {
        type: "string",
        description: `What to call it, like "Slack #ops", up to ${EVENT_SUBSCRIPTION_NAME_MAX} characters. Default: the URL's host, or "Email owners and admins".`,
        minLength: 1,
        maxLength: EVENT_SUBSCRIPTION_NAME_MAX,
      },
      secret: {
        type: "string",
        description: `A webhook's signing secret the receiver already has, ${EVENT_SECRET_MIN_LENGTH} to ${EVENT_SECRET_MAX_LENGTH} characters with no spaces. Leave it out to have one generated and returned once.`,
        minLength: EVENT_SECRET_MIN_LENGTH,
        maxLength: EVENT_SECRET_MAX_LENGTH,
      },
    }),
  },
  {
    ...ADMIN_WRITE,
    name: "workspace_events_set",
    title: "Change an event subscription",
    description:
      "Change an event subscription: turn it off or on (`enabled`; a paused one is sent no events, though everyapp_workspace_events_test still reaches it), replace the event types and patterns it takes (`events`; an empty list means every event), or rename it. A field left out keeps its value. Owners and admins.",
    inputSchema: objectWith(
      {
        subscription: SUBSCRIPTION,
        enabled: {
          type: "boolean",
          description: "false pauses it; true turns it back on.",
        },
        events: eventPatterns(
          "The event types and patterns it takes from now on, replacing the current list.",
        ),
        name: {
          type: "string",
          description: `The new name, 1 to ${EVENT_SUBSCRIPTION_NAME_MAX} characters.`,
          minLength: 1,
          maxLength: EVENT_SUBSCRIPTION_NAME_MAX,
        },
      },
      ["subscription"],
    ),
  },
  {
    ...ADMIN_WRITE,
    name: "workspace_events_remove",
    title: "Remove an event subscription",
    description:
      "Remove an event subscription: events stop going to it at once, and its signing secret goes with it. A built-in one (Cap alerts) is turned off instead, so the Gateway never recreates it behind the person's back, and the answer says so. Cannot be undone: needs confirm: true. Owners and admins.",
    inputSchema: objectWith({ subscription: SUBSCRIPTION, confirm: CONFIRM }, [
      "subscription",
      "confirm",
    ]),
    irreversible: true,
  },
  {
    ...ADMIN_WRITE,
    name: "workspace_events_test",
    title: "Send a test event",
    description:
      "Send a test event (type `ping`) to one subscription, a paused one too, and wait for the first attempt. The answer says where the delivery stands: delivered, with the receiver's HTTP status (for an email subscription, how many owners and admins were mailed); or failed, with the status or the error and when the Gateway retries; or dead. Nothing goes to any other subscription. Owners and admins.",
    inputSchema: objectWith({ subscription: SUBSCRIPTION }, ["subscription"]),
  },
  {
    ...ADMIN_READ,
    name: "workspace_event_deliveries",
    title: "List event deliveries",
    description:
      "One page of the organization's event deliveries from the last 30 days, newest first: the event (id, type, its one-line summary, when), the subscription, the attempts, where it stands (pending, delivered, failed and retrying, or dead), the last HTTP status or error, and the next attempt. Never the request body. Only one subscription's with `subscription`, only dead ones with `dead: true`; page with `before` from the previous answer's `nextBefore`. Owners and admins.",
    inputSchema: objectWith({
      subscription: id(
        "Only this subscription's deliveries: its id (`sub_…`) or its name.",
      ),
      dead: {
        type: "boolean",
        description:
          "true for dead deliveries only: out of attempts, or refused for good (everyapp_workspace_event_redeliver sends one again).",
      },
      limit: {
        type: "integer",
        description: `Deliveries per page, 1 to ${WORKSPACE_EVENT_DELIVERIES_PAGE_MAX}. Default ${EVENT_DELIVERIES_LIMIT_DEFAULT}.`,
        minimum: 1,
        maximum: WORKSPACE_EVENT_DELIVERIES_PAGE_MAX,
        default: EVENT_DELIVERIES_LIMIT_DEFAULT,
      },
      before: {
        type: "string",
        description:
          "The previous page's `nextBefore`: the page continues with the deliveries older than that one.",
        minLength: 1,
        maxLength: EVENT_CURSOR_MAX,
      },
    }),
  },
  {
    ...ADMIN_WRITE,
    name: "workspace_event_redeliver",
    title: "Redeliver an event",
    description:
      "Send one failed or dead delivery again now, its retry schedule starting over, and answer where it stands after that attempt. A delivered one is left alone and the answer says so. Owners and admins.",
    inputSchema: objectWith(
      {
        delivery: id(
          "The delivery's id (`dlv_…`, from everyapp_workspace_event_deliveries).",
        ),
      },
      ["delivery"],
    ),
  },
  {
    risk: "read",
    minRole: "member",
    name: "my_tokens",
    title: "My personal access tokens",
    description:
      "List your own personal access tokens in this organization: id, name, prefix, scopes, the app it is bound to, when it was made, expires, was last used, and whether it is revoked. Never the token value. Any member.",
    inputSchema: NO_INPUT,
  },
  {
    risk: "write",
    minRole: "member",
    name: "revoke_token",
    title: "Revoke one of my tokens",
    description:
      "Revoke one of your own personal access tokens, by its id or its name. Any member.",
    inputSchema: objectWith(
      {
        token: id(
          "The token: its id or its name (from everyapp_my_tokens). A name several tokens share is refused; use the id.",
        ),
      },
      ["token"],
    ),
  },
  {
    risk: "read",
    minRole: "member",
    name: "my_connections",
    title: "My AI connections",
    description:
      "List the AI apps you connected to this Gateway over OAuth, in every organization: id, organization, client, which apps, read only or read & write, when made and last used. Any member.",
    inputSchema: NO_INPUT,
  },
  {
    risk: "write",
    minRole: "member",
    name: "revoke_connection",
    title: "Revoke one of my AI connections",
    description:
      "Revoke one of your own AI connections by its id (from everyapp_my_connections). Revoking the connection this call came through ends it on the next request. Any member.",
    inputSchema: objectWith({ connection: id("The connection's id.") }, [
      "connection",
    ]),
  },
  {
    risk: "read",
    minRole: "member",
    name: "my_app_permissions",
    title: "My app permissions",
    description:
      "Browse your permissions by app. Pass app to see which apps have access. Add connectedApp to inspect one connection's permissions and their revocation IDs. Pages contain up to 10 entries. Pass nextAfter as after for more.",
    inputSchema: objectWith({
      app: id("The app that defines the permissions, e.g. openmail."),
      connectedApp: id("An app with access, e.g. signals. Requires app."),
      after: id("The previous page's nextAfter for the same selection."),
    }),
  },
  {
    risk: "write",
    minRole: "member",
    name: "revoke_app_permission",
    title: "Revoke one of my app permissions",
    description:
      "Remove your permission for one app to use a tool in another app in this workspace. Only you can grant access again in the browser.",
    inputSchema: objectWith(
      { id: id("The permission id from everyapp_my_app_permissions.") },
      ["id"],
    ),
  },
  ...MCP_APP_TOOLS,
];
