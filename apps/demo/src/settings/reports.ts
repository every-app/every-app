import type {
  UsageAppRow,
  UsageMemberRow,
  UsageTargetRow,
  UsageModelRow,
  UsageTotals,
} from "@/types/usage";
import type { AuditRow } from "@/types/audit";
import type { ToolCallRow } from "@/types/activity";
import {
  appInfo,
  apps,
  owner,
  team,
  type AppId,
  type DemoState,
} from "../data/model";
import { dayMs, type Workspace } from "./workspace";

const empty = (): UsageTotals => ({
  calls: 0,
  failures: 0,
  inputTokens: 0,
  outputTokens: 0,
  costMicros: 0,
});
export const micros = (amount?: number | null) =>
  amount == null ? null : Math.round(amount * 1_000_000);
export function months(now: number) {
  const start = new Date(now);
  return Array.from({ length: 6 }, (_, i) =>
    new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() - i, 1))
      .toISOString()
      .slice(0, 7),
  );
}

// All four breakdowns aggregate the same fictional calls. Costs are counted in
// microdollars, just as the Gateway's display tables expect.
type Example = [AppId, string, string, string, number, number, number];
const calls: Example[] = [
  ["scribe", "ellis", "openrouter", "openai/gpt-4.1-mini", 108, 6.78, 14],
  ["scribe", "rae", "openrouter", "openai/gpt-4.1-mini", 53, 2.35, 5],
  ["mail", "ellis", "openrouter", "openai/gpt-4.1-mini", 234, 4.37, 24],
  ["mail", "rae", "google", "", 140, 0, 6],
  ["crm", "rae", "openrouter", "anthropic/claude-sonnet-4", 51, 3.6, 9],
  ["crm", "ellis", "openrouter", "anthropic/claude-sonnet-4", 41, 2.21, 16],
  ["analytics", "theo", "google", "", 80, 0, 4],
  ["seo", "theo", "dataforseo", "", 187, 10.12, 11],
  ["seo", "ellis", "google", "", 88, 0, 13],
  ["seo", "theo", "openrouter", "openai/gpt-4.1-mini", 40, 1.42, 5],
];
function sum(target: UsageTotals, row: UsageTotals) {
  for (const key of Object.keys(row) as (keyof UsageTotals)[])
    target[key] += row[key];
}
export function usage(s: DemoState, monthIndex: number) {
  const w = s.workspace;
  const byApp = new Map<string, UsageAppRow>(),
    byMember = new Map<string, UsageMemberRow>(),
    byTarget = new Map<string, UsageTargetRow>(),
    byModel = new Map<string, UsageModelRow>();
  // The 24-app workspace has one app at its monthly cap (data/moreApps.ts).
  const rows: Example[] =
    s.appCount === 24
      ? [
          ...calls,
          ["receipts", "rae", "openrouter", "openai/gpt-4.1-mini", 940, 50, 0],
        ]
      : calls;
  const factor = [1, 1.24, 0.91, 0.86, 0.69, 0.52][monthIndex] ?? 1;
  const appIds = new Set([
    ...apps(s).map((app) => app.id),
    ...rows.map((c) => c[0]),
  ]);
  for (const id of appIds) {
    const own = w.apps[id]?.cap,
      callable = !w.apps[id]?.removed;
    const limit = own === undefined ? w.defaultCap : own;
    byApp.set(id, {
      ...empty(),
      appRowId: id,
      appSlug: id,
      name: appInfo(s, id).name,
      toolCalls: 0,
      callable,
      metered: true,
      paused: false,
      capUnlimited: own === null,
      monthlyCostCapMicros: micros(own),
      effectiveMonthlyCostCapMicros: callable ? micros(limit) : null,
      costCapSource:
        !callable || limit == null
          ? null
          : own === undefined
            ? "default"
            : "app",
    });
  }
  for (const [id, userId, target, model, count, cost, tools] of rows) {
    const app = byApp.get(id)!;
    const member = w.members.find((m) => m.id === userId);
    const person = byMember.get(userId) ?? {
      ...empty(),
      userId,
      name: member?.name ?? null,
      email: member?.email ?? null,
      toolCalls: 0,
    };
    const provider = byTarget.get(target) ?? {
      ...empty(),
      target,
      kind: model ? "ai" : "capability",
    };
    const n = Math.round(count * factor),
      toolCalls = Math.round(tools * factor);
    const total = {
      calls: n,
      failures: Math.floor(n / 130),
      costMicros: Math.round(cost * factor * 100) * 10000,
      inputTokens: model ? n * 2418 : 0,
      outputTokens: model ? n * 491 : 0,
    };
    sum(app, total);
    sum(person, total);
    sum(provider, total);
    app.toolCalls += toolCalls;
    person.toolCalls += toolCalls;
    byMember.set(userId, person);
    byTarget.set(target, provider);
    if (model) {
      const row = byModel.get(model) ?? { ...empty(), model, provider: target };
      sum(row, total);
      byModel.set(model, row);
    }
  }
  for (const row of byApp.values())
    row.paused =
      monthIndex === 0 &&
      row.effectiveMonthlyCostCapMicros !== null &&
      row.costMicros >= row.effectiveMonthlyCostCapMicros;
  const ranked = <T extends UsageTotals>(rows: Map<string, T>) =>
    Array.from(rows.values()).sort((a, b) => b.costMicros - a.costMicros);
  return {
    byApp: ranked(byApp),
    byMember: ranked(byMember),
    byTarget: ranked(byTarget),
    byModel: ranked(byModel),
  };
}
const actions: [AppId, string, string, "read" | "write", number, boolean?][] = [
  ["crm", "list_contacts", "Claude", "read", 0.2],
  ["mail", "create_draft", "Claude", "write", 0.35],
  ["analytics", "traffic_overview", "ChatGPT", "read", 2],
  ["seo", "list_rankings", "ChatGPT", "read", 3],
  ["seo", "save_keyword", "ChatGPT", "write", 4, true],
  ["scribe", "search_meetings", "Claude", "read", 26],
  ["crm", "create_follow_up", "Claude", "write", 49],
  ["analytics", "list_reports", "ChatGPT", "read", 5 * 24],
  ["crm", "list_deals", "Claude", "read", 12 * 24],
];
export function toolCalls(s: DemoState): ToolCallRow[] {
  return actions.map(([id, name, clientName, risk, age, blocked], i) => ({
    id: "example-" + i,
    createdAt: s.created - (age * dayMs) / 24,
    user: { id: "ellis", ...owner },
    credential: { kind: "oauth", clientName, clientInfo: null },
    app: {
      rowId: id,
      name: appInfo(s, id).name,
      slug: id,
      removed: !!s.workspace.apps[id]?.removed,
    },
    tool: { name, risk, via: null },
    decision: blocked ? "blocked" : "allowed",
    reason: blocked ? "read_only" : null,
    outcome: blocked ? "not_run" : "ok",
    durationMs: blocked ? null : 52 + 17 * i,
    resultBytes: blocked ? null : 805 + 85 * i,
  }));
}
export function auditRows(w: Workspace): AuditRow[] {
  return w.audit.map((item) => {
    const person = team.find((m) => m.name === item.actor);
    return {
      id: item.id,
      time: item.at,
      type: item.action,
      label: item.action,
      summary: "",
      actor: {
        kind: "user",
        id: w.members.find((m) => m.name === item.actor)?.id ?? null,
        name: item.actor,
        email: person?.email ?? null,
      },
      subject: { settings: [item.subject] },
      appEvent: false,
    };
  });
}
