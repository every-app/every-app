import { addMcpExamples } from "./mcpExamples";
import { company, team, uid, type AppId, type DemoState } from "../data/model";

export type Role = "owner" | "admin" | "member";
export type Member = {
  id: string;
  name: string;
  email: string;
  role: Role;
  joined: number;
  pending?: boolean;
  inactive?: boolean;
};
export type Group = {
  id: string;
  name: string;
  description: string;
  members: string[];
  apps: AppId[];
  created: number;
};
export type Permission = "read" | "full";
export type Agent = {
  id: string;
  name: string;
  access: Permission;
  apps: AppId[] | "all";
  last: number;
};
export type Device = { id: string; name: string; app: AppId; last: number };
export type DemoToken = {
  id: string;
  name: string;
  app: AppId | "all";
  access: Permission;
  created: number;
  expires: number;
  revoked?: number;
};
export type Provider = {
  id: string;
  name: string;
  apps: AppId[];
  ready: boolean;
  oauth?: boolean;
  custom?: boolean;
};
export type Connection = {
  id: string;
  user: string;
  provider: string;
  permissions: string;
  apps: AppId[];
  last: number;
  linked: boolean;
  revokedApps?: AppId[];
};
export type Subscription = {
  id: string;
  name: string;
  event: string;
  channel: "Email" | "Webhook";
  enabled: boolean;
  deliveries?: number[];
  created?: number;
};
export type Audit = {
  id: string;
  actor: string;
  action: string;
  subject: string;
  at: number;
};
export type AppSettings = {
  name?: string;
  description?: string;
  members?: string[];
  everyone?: boolean;
  removed?: boolean;
  cap?: number | null;
};
export type Workspace = {
  name: string;
  members: Member[];
  groups: Group[];
  apps: Partial<Record<AppId, AppSettings>>;
  reports: boolean;
  aiModel: string;
  composio: boolean;
  composioLinked?: boolean;
  agents: Agent[];
  devices: Device[];
  tokens: DemoToken[];
  providers: Provider[];
  accounts: Connection[];
  signIn: string[];
  subscriptions: Subscription[];
  mcpExamplesAdded?: boolean;
  mcp: {
    id: string;
    name: string;
    enabled: boolean;
    description?: string;
    members?: string[];
    everyone?: boolean;
  }[];
  defaultCap: number | null;
  audit: Audit[];
};
export const dayMs = 86_400_000;
const hour = 3_600_000;
export function workspace(now: number, calendar = true): Workspace {
  const w: Workspace = {
    name: company,
    reports: false,
    aiModel: "openai/gpt-4.1-mini",
    composio: false,
    members: team.map((person, i) => ({
      ...person,
      id: ["ellis", "rae", "theo"][i],
      role: i === 0 ? "owner" : i === 1 ? "admin" : "member",
      joined: now - (120 - i * 30) * dayMs,
    })),
    groups: [
      {
        id: "sales",
        name: "Backlink outreach",
        description: "Editors, backlink prospects and follow-ups",
        members: ["ellis", "rae"],
        apps: ["crm", "mail", "scribe"],
        created: now - 60 * dayMs,
      },
      {
        id: "web",
        name: "Website",
        description: "Search and website reports",
        members: ["rae", "theo"],
        apps: ["analytics", "seo"],
        created: now - 36 * dayMs,
      },
    ],
    apps: {
      crm: { members: [], everyone: false },
      seo: { members: [], everyone: false },
    },
    agents: [
      {
        id: "claude",
        name: "Claude",
        apps: "all",
        access: "full",
        last: now - 12 * 60_000,
      },
      {
        id: "chatgpt",
        name: "ChatGPT",
        apps: ["analytics", "seo"],
        access: "read",
        last: now - 2 * hour,
      },
    ],
    devices: [
      {
        id: "mac",
        name: "Every App for Mac",
        app: "scribe",
        last: now - 42 * 60_000,
      },
    ],
    tokens: [
      {
        id: "reports",
        name: "Weekly traffic report",
        app: "analytics",
        access: "read",
        created: now - 9 * dayMs,
        expires: now + 81 * dayMs,
      },
    ],
    providers: [
      {
        id: "google",
        name: "Google",
        oauth: true,
        apps: ["scribe", "mail", "seo", "crm"],
        ready: true,
      },
      {
        id: "openrouter",
        name: "OpenRouter",
        apps: ["mail", "scribe", "crm"],
        ready: true,
      },
      { id: "dataforseo", name: "DataForSEO", apps: ["seo"], ready: true },
      {
        id: "microsoft",
        name: "Microsoft",
        oauth: true,
        apps: ["mail", "scribe", "crm"],
        ready: false,
      },
      ...["Anthropic", "Deepgram", "OpenAI", "Perplexity", "Stripe"].map(
        (name) => ({ id: name.toLowerCase(), name, apps: [], ready: false }),
      ),
      ...["Dropbox", "GitHub", "Linear", "Notion", "Slack", "Zoom"].map(
        (name) => ({
          id: name.toLowerCase(),
          name,
          apps: [],
          oauth: true,
          ready: false,
        }),
      ),
    ],
    accounts: [
      {
        id: "calendar",
        user: "ellis",
        provider: "google",
        apps: ["scribe"],
        permissions: "Google Calendar",
        linked: calendar,
        last: now - hour,
      },
      {
        id: "mail",
        user: "ellis",
        provider: "google",
        apps: ["mail"],
        permissions: "Gmail",
        linked: true,
        last: now - 2 * hour,
      },
      {
        id: "search",
        user: "ellis",
        provider: "google",
        apps: ["seo"],
        permissions: "Search Console",
        linked: true,
        last: now - 4 * hour,
      },
      {
        id: "rae",
        user: "rae",
        provider: "google",
        apps: ["scribe"],
        permissions: "Google Calendar",
        linked: true,
        last: now - 5 * hour,
      },
      {
        id: "theo",
        user: "theo",
        provider: "google",
        apps: ["seo"],
        permissions: "Search Console",
        linked: true,
        last: now - 2 * dayMs,
      },
    ],
    signIn: ["Google"],
    subscriptions: [
      {
        id: "caps",
        name: "Monthly cap warnings",
        event: "app.paused_cap",
        channel: "Email",
        enabled: true,
      },
    ],
    mcp: [],
    defaultCap: 50,
    audit: [
      {
        id: "a1",
        actor: "Rae Park",
        at: now - 3 * hour,
        action: "Updated group",
        subject: "Backlink outreach",
      },
      {
        id: "a2",
        actor: "Ellis Reed",
        at: now - 2 * dayMs,
        action: "Installed app",
        subject: "OpenSEO",
      },
      {
        id: "a3",
        actor: "Ellis Reed",
        at: now - 5 * dayMs,
        action: "Connected provider",
        subject: "Google",
      },
      {
        id: "a4",
        actor: "Rae Park",
        at: now - 10 * dayMs,
        action: "Edited app",
        subject: "OpenCRM",
      },
    ],
  };
  addMcpExamples(w, now);
  return w;
}
export function audit(w: Workspace, action: string, subject: string) {
  w.audit.unshift({
    id: uid(),
    at: Date.now(),
    actor: team[0].name,
    action,
    subject,
  });
  w.audit.length = Math.min(w.audit.length, 100);
}
export function calendarLinked(w: Workspace) {
  return appConnected(w, "calendar", "scribe");
}
export function appConnected(w: Workspace, id: string, app: AppId) {
  const account = w.accounts.find((a) => a.id === id);
  return (
    !!account?.linked &&
    account.apps.includes(app) &&
    !account.revokedApps?.includes(app)
  );
}
export function reconnectCount(w: Workspace) {
  return w.accounts.filter(
    (a) => a.user === "ellis" && a.linked && a.revokedApps?.length,
  ).length;
}
export function revokeConnectionAccess(w: Workspace, id: string, app: AppId) {
  const account = w.accounts.find((a) => a.id === id);
  if (!account || !appConnected(w, id, app)) return;
  (account.revokedApps ??= []).push(app);
  audit(w, "Removed app access", account.permissions);
}

export function setConnection(w: Workspace, id: string, linked: boolean) {
  const row = w.accounts.find((a) => a.id === id);
  if (!row || (row.linked === linked && !row.revokedApps?.length)) return;
  delete row.revokedApps;
  row.linked = linked;
  if (linked) row.last = Date.now();
  audit(w, linked ? "Linked account" : "Disconnected account", row.permissions);
}
// A new connection made inside an app also belongs to the owner's list of
// linked accounts. Revoking it from either screen updates the other one.
export function connectApp(
  w: Workspace,
  id: string,
  providerId: string,
  app: AppId,
  permissions: string,
) {
  const provider = w.providers.find((p) => p.id === providerId);
  if (!provider?.ready) return;
  if (!w.accounts.some((a) => a.id === id))
    w.accounts.push({
      id,
      user: "ellis",
      provider: providerId,
      permissions,
      apps: [app],
      last: Date.now(),
      linked: false,
    });
  if (!provider.apps.includes(app)) provider.apps.push(app);
  setConnection(w, id, true);
}
export function appSettings(w: Workspace, id: AppId) {
  return w.apps[id] ?? (w.apps[id] = {});
}
export function accessList(w: Workspace, id: AppId) {
  const assigned = w.apps[id]?.members;
  const people = new Set(assigned);
  for (const g of w.groups)
    if (g.apps.includes(id)) for (const person of g.members) people.add(person);
  return w.members.filter(
    (m) =>
      !m.pending &&
      !m.inactive &&
      (w.apps[id]?.everyone !== false ||
        m.role !== "member" ||
        people.has(m.id)),
  );
}
export function removeMember(w: Workspace, id: string) {
  if (id === "ellis") return;
  w.members = w.members.filter((m) => m.id !== id);
  w.accounts = w.accounts.filter((a) => a.user !== id);
  for (const group of w.groups)
    group.members = group.members.filter((m) => m !== id);
  for (const app of [...Object.values(w.apps), ...w.mcp])
    if (app.members) app.members = app.members.filter((m) => m !== id);
}
export function removeApp(s: DemoState, id: AppId) {
  const w = s.workspace;
  if (id === "outreach") {
    delete s.custom;
    delete w.apps.outreach;
  } else appSettings(w, id).removed = true;
  s.pinned = s.pinned.filter((a) => a !== id);
  for (const g of w.groups) g.apps = g.apps.filter((a) => a !== id);
  for (const agent of w.agents)
    if (agent.apps !== "all") agent.apps = agent.apps.filter((a) => a !== id);
}
