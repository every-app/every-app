import { describe, expect, it } from "vitest";
import { apps, appInfo, owner } from "../src/data/model";
import { seed } from "../src/data/seed";
import {
  accessList,
  appSettings,
  audit,
  calendarLinked,
  removeApp,
  removeMember,
  setConnection,
  workspace,
} from "../src/settings/workspace";
import { addMcpExamples } from "../src/settings/mcpExamples";
import {
  accountView,
  appRows,
  memberRow,
  tokenRows,
} from "../src/settings/adapters";
import {
  settingsGroups,
  settingsPage,
  integrationTabs,
} from "../src/settings/navigation";
import { auditRows, months, usage, toolCalls } from "../src/settings/reports";

const now = Date.UTC(2026, 0, 5, 18);
describe("Gateway navigation", () => {
  it("keeps the owner’s destinations in Gateway order", () => {
    expect(
      settingsGroups.map((g) => [g.label, g.items.map((item) => item.label)]),
    ).toEqual([
      ["Personal", ["Linked accounts", "Agents", "Devices", "Access tokens"]],
      [
        "Workspace",
        [
          "General",
          "Members",
          "Groups",
          "Sign-in",
          "Installed apps",
          "Integrations",
          "Usage & limits",
          "Activity log",
        ],
      ],
    ]);
    for (const group of settingsGroups)
      for (const item of group.items) {
        expect(settingsPage(item.path)).toMatchObject({
          label: item.label,
          scope: group.label,
          path: item.path,
          view: item.path,
        });
      }
    for (const tab of integrationTabs)
      expect(settingsPage(tab.path)).toMatchObject({
        path: "admin/providers",
        view: tab.path,
        tab,
      });
  });
  it("preserves old bookmarks without treating an app’s settings as Gateway settings", () => {
    expect(settingsPage("connections/")?.view).toBe("connections/accounts");
    expect(settingsPage("admin/people")?.view).toBe("admin/users");
    expect(settingsPage("admin/usage-reports")?.view).toBe("admin/general");
    expect(settingsPage("mail/settings")).toBeUndefined();
    expect(settingsPage("constructor")).toBeUndefined();
  });
});
describe("Local owner settings", () => {
  it("starts with fictional identities and inert token display data", () => {
    const s = seed(now);
    expect(s.workspace.members[0].email).toBe(owner.email);
    expect(s.workspace.members.every((m) => m.email.endsWith(".example"))).toBe(
      true,
    );
    expect(
      appRows(s).every((a) =>
        a.tier === "provider"
          ? a.hostname === null
          : a.hostname?.endsWith(".example"),
      ),
    ).toBe(true);
    expect(tokenRows(s)[0].tokenPrefix).toBe("demo");
    expect(
      memberRow({ ...s.workspace.members[2], pending: true }),
    ).toMatchObject({ status: "pending", invitationId: "theo" });
  });
  it("adds the four MCP examples to saved workspaces once and keeps local changes", () => {
    const s = seed(now);
    const w = s.workspace;
    delete w.mcpExamplesAdded;
    w.providers = w.providers.filter(
      (p) => !w.mcp.some((m) => m.id === p.id) || p.id === "stripe",
    );
    w.providers.find((p) => p.id === "stripe")!.ready = false;
    w.accounts = w.accounts.filter(
      (a) => !w.mcp.some((m) => m.id === a.provider),
    );
    w.mcp = [{ id: "mcp-inventory", name: "Inventory", enabled: false }];
    setConnection(w, "calendar", false);
    addMcpExamples(w, now);
    expect(w.mcp).toHaveLength(5);
    for (const [id, count] of Object.entries({
      context: 2,
      elevenlabs: 8,
      posthog: 162,
      stripe: 1,
    })) {
      const server = w.mcp.find((m) => m.id === id)!;
      expect(server.enabled).toBe(true);
      expect(w.providers.filter((p) => p.id === id)).toHaveLength(1);
      expect(w.providers.find((p) => p.id === id)?.ready).toBe(true);
      const account = w.accounts.find((a) => a.provider === id)!;
      expect(account.linked).toBe(true);
      const view = accountView(s, account);
      expect(view.apps).toEqual([{ id, rowId: id, name: server.name }]);
      expect(new Set(view.scopes).size).toBe(count);
    }
    setConnection(w, "stripe", false);
    w.mcp = w.mcp.filter((m) => m.id !== "context");
    w.accounts = w.accounts.filter((a) => a.provider !== "context");
    const edited = structuredClone(w);
    addMcpExamples(w, now);
    expect(w).toEqual(edited);
    expect(w.mcp[0].enabled).toBe(false);
    expect(calendarLinked(w)).toBe(false);
  });
  it("keeps personal, admin and Scribe calendar state together across a migration", () => {
    const w = workspace(now, false);
    expect(calendarLinked(w)).toBe(false);
    const count = w.audit.length;
    setConnection(w, "calendar", true);
    setConnection(w, "calendar", true);
    expect(calendarLinked(w)).toBe(true);
    expect(w.audit).toHaveLength(count + 1);
    expect(w.accounts.find((a) => a.id === "calendar")?.user).toBe("ellis");
    expect(auditRows(w)[0].subject.settings).toEqual(["Google Calendar"]);
  });
  it("combines inherited and direct access, excluding pending and inactive members", () => {
    const w = workspace(now);
    expect(accessList(w, "crm").map((m) => m.id)).toEqual(["ellis", "rae"]);
    expect(accessList(w, "seo")).toHaveLength(3);
    appSettings(w, "crm").members = ["theo"];
    expect(accessList(w, "crm")).toHaveLength(3);
    w.members[1].inactive = true;
    w.members[2].pending = true;
    expect(accessList(w, "crm")).toHaveLength(1);
    expect(accessList(w, "mail")).toHaveLength(1);
  });
  it("cleans memberships, connections and grants when a member is removed", () => {
    const w = workspace(now);
    appSettings(w, "crm").members = ["theo"];
    w.mcp.push({
      id: "stock",
      name: "Stock",
      enabled: true,
      members: ["theo"],
    });
    removeMember(w, "theo");
    removeMember(w, "ellis");
    expect(w.members.map((m) => m.id)).toEqual(["ellis", "rae"]);
    expect(w.accounts.some((a) => a.user === "theo")).toBe(false);
    expect(w.groups.some((g) => g.members.includes("theo"))).toBe(false);
    expect(w.apps.crm?.members).toEqual([]);
    expect(w.mcp.find((m) => m.id === "stock")?.members).toEqual([]);
  });
  it("shares app edits, hides removed apps, and preserves their records", () => {
    const s = seed(now);
    const count = s.contacts.length;
    appSettings(s.workspace, "crm").name = "Wholesale";
    expect(appInfo(s, "crm").name).toBe("Wholesale");
    expect(appRows(s).find((row) => row.id === "crm")?.name).toBe("Wholesale");
    removeApp(s, "crm");
    expect(apps(s).some((a) => a.id === "crm")).toBe(false);
    expect(s.pinned).not.toContain("crm");
    expect(toolCalls(s)[0].app.removed).toBe(true);
    appSettings(s.workspace, "crm").removed = false;
    expect(apps(s)).toHaveLength(5);
    expect(s.contacts).toHaveLength(count);
  });
  it("bounds the demo audit history and leaves an independent workspace untouched", () => {
    const a = workspace(now),
      b = workspace(now);
    for (let i = 0; i < 110; i++) audit(a, "Updated group", "Sample " + i);
    expect(a.audit).toHaveLength(100);
    expect(a.audit[0].subject).toBe("Sample 109");
    expect(b.audit).toHaveLength(4);
  });
});
describe("Fictional usage", () => {
  it("derives every breakdown from the same data across a year boundary", () => {
    const s = seed(now);
    expect(months(now).slice(0, 3)).toEqual(["2026-01", "2025-12", "2025-11"]);
    for (let i = 0; i < 6; i++) {
      const data = usage(s, i);
      for (const metric of [
        "costMicros",
        "calls",
        "inputTokens",
        "outputTokens",
        "failures",
      ] as const) {
        const total = (
          rows:
            | typeof data.byTarget
            | typeof data.byApp
            | typeof data.byMember
            | typeof data.byModel,
        ) => rows.reduce((sum, row) => sum + row[metric], 0);
        expect(total(data.byMember)).toEqual(total(data.byApp));
        expect(total(data.byTarget)).toEqual(total(data.byApp));
        expect(total(data.byModel)).toEqual(
          total(data.byTarget.filter((r) => r.kind === "ai")),
        );
      }
    }
  });
  it("distinguishes the workspace default, an app cap and unlimited usage", () => {
    const s = seed(now);
    const read = (month = 0) =>
      usage(s, month).byApp.find((app) => app.appRowId === "seo");
    expect(read()).toMatchObject({
      costCapSource: "default",
      effectiveMonthlyCostCapMicros: 50000000,
      paused: false,
    });
    appSettings(s.workspace, "seo").cap = 1;
    expect(read()).toMatchObject({
      costCapSource: "app",
      effectiveMonthlyCostCapMicros: 1000000,
      paused: true,
    });
    expect(read(1)?.paused).toBe(false);
    appSettings(s.workspace, "seo").cap = null;
    expect(read()).toMatchObject({
      costCapSource: null,
      capUnlimited: true,
      paused: false,
    });
  });
});
