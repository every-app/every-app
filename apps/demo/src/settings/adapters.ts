import { mcpExample } from "./mcpExamples";
import type { ConnectedAccountSheet } from "@/client/components/ConnectedAccountSheet";
import type { Connection } from "./workspace";
import type { AppWithAccessCount } from "@/types/app";
import type { UserAccessToken } from "@/types/user-token";
import type { AdminUser } from "@/types/admin-user";
import type { AdminGroup } from "@/types/group";
import {
  apps,
  appInfo,
  mailDomain,
  owner,
  type DemoState,
} from "../data/model";
import { isMoreApp, moreApps } from "../data/moreApps";
import { accessList, dayMs, type Group, type Member } from "./workspace";

// Only view models cross into Gateway components. The source of truth is the
// same browser-local snapshot as the five apps.
export function appRows(s: DemoState): AppWithAccessCount[] {
  const createdAt = new Date(s.created - 60 * dayMs);
  const common = {
    organizationId: "openseo",
    scope: "org",
    manifest: null,
    workerName: null,
    emailSenders: null,
    emailInbound: null,
    secretNames: null,
    deployedByActor: owner.email,
    createdAt,
    updatedAt: createdAt,
    readOnly: false,
    capabilities: [],
    setup: null,
  };
  const state = (id: string) => (isMoreApp(id) ? moreApps[id].status : null);
  const pageApps = apps(s).map(({ id, name, description }) => ({
    ...common,
    setup:
      state(id) === "setup"
        ? { ready: false, settings: [], unmet: [], features: [], command: null }
        : null,
    id,
    appId: id,
    name,
    description,
    hostname: id + "." + mailDomain,
    tier: "service_binding",
    status: state(id) === "deploying" ? "binding" : "active",
    updatedAt: state(id) === "deploying" ? new Date() : createdAt,
    everyone: s.workspace.apps[id]?.everyone !== false,
    accessCount: accessList(s.workspace, id).length,
  }));
  return [
    ...pageApps,
    ...s.workspace.mcp.map((server) => ({
      ...common,
      id: server.id,
      appId: server.id,
      name: server.name,
      description:
        server.description ?? "Editorial deadlines and article status",
      hostname: null,
      tier: "provider",
      status: server.enabled ? "active" : "disabled",
      everyone: server.everyone !== false,
      accessCount: s.workspace.members.filter(
        (m) =>
          !m.inactive &&
          !m.pending &&
          (server.everyone !== false ||
            m.role !== "member" ||
            server.members?.includes(m.id)),
      ).length,
    })),
  ];
}
export function tokenRows(s: DemoState): UserAccessToken[] {
  return s.workspace.tokens.map((t) => ({
    id: t.id,
    userId: "ellis",
    userEmail: owner.email,
    organizationId: "openseo",
    name: t.name,
    appId: t.app === "all" ? null : t.app,
    appSlug: t.app === "all" ? null : t.app,
    appName: t.app === "all" ? null : appInfo(s, t.app).name,
    tokenPrefix: "demo",
    scopes: t.access === "read" ? ["mcp:read"] : ["*"],
    createdAt: new Date(t.created),
    updatedAt: new Date(t.created),
    expiresAt: new Date(t.expires),
    revokedAt: t.revoked ? new Date(t.revoked) : null,
    lastUsedAt: t.id === "reports" ? new Date(s.created - dayMs) : null,
  }));
}
export function memberRow(m: Member): AdminUser {
  return {
    id: m.id,
    name: m.name,
    email: m.email,
    role: m.role,
    status: m.pending ? "pending" : "active",
    createdAt: new Date(m.joined),
    banned: !!m.inactive,
    ...(m.pending
      ? { invitationId: m.id, expiresAt: new Date(m.joined + 7 * dayMs) }
      : { joinedAt: new Date(m.joined) }),
  };
}
export function groupRow(g: Group): AdminGroup {
  return {
    id: g.id,
    name: g.name,
    description: g.description,
    createdAt: new Date(g.created),
    memberCount: g.members.length,
    appCount: g.apps.length,
  };
}

type AccountView = Parameters<typeof ConnectedAccountSheet>[0]["account"];
export function accountView(s: DemoState, a: Connection): AccountView {
  const server = s.workspace.mcp.find((m) => m.id === a.provider);
  const scopes: Record<string, string[]> = {
    calendar: ["calendar.readonly"],
    mail: ["gmail.modify", "gmail.compose"],
    search: ["webmasters.readonly"],
    ga4: ["analytics.readonly"],
    "crm-google": ["gmail.readonly", "calendar.readonly"],
    "crm-microsoft": ["Mail.Read", "Calendars.Read"],
  };
  return {
    id: a.id,
    providerId: server
      ? server.id + "-mcp"
      : a.provider === "google"
        ? "google-workspace"
        : "microsoft-365",
    providerName: a.permissions,
    label: server ? null : owner.email,
    apps: server
      ? [{ id: server.id, rowId: server.id, name: server.name }]
      : a.apps
          .filter(
            (id) =>
              !a.revokedApps?.includes(id) && !s.workspace.apps[id]?.removed,
          )
          .map((id) => ({ rowId: id, id, name: appInfo(s, id).name })),
    via: "oauth" as AccountView["via"],
    scopes: mcpExample(a.provider)?.scopes ?? scopes[a.id] ?? [],
    services: [],
    needsReconnect: !!a.revokedApps?.length,
    permissions: null,
    createdAt: s.created - 42 * dayMs,
    lastUsedAt: a.last,
  };
}
