import { and, eq, gte, inArray, lt, ne, or, sql, type SQL } from "drizzle-orm";
import type { SQLiteColumn, SQLiteTable } from "drizzle-orm/sqlite-core";
import { db } from "@/db";
import {
  apps,
  mcpToolCalls,
  members,
  orgAppSettings,
  orgSettings,
  usageDaily,
  usageModels,
  usageMonthly,
  users,
} from "@/db/schema";
import {
  DELETED_APP_STATUS,
  isMeteredAppRow,
} from "@every-app/perimeter/registry";
import {
  utcDay,
  utcMonth,
  type UsageEvent,
  type UsageRecorder,
} from "@/server/usage-event";
import { effectiveMonthlyCap, type MonthlyCostCounter } from "@/server/app-cap";
import type {
  UsageAppRow,
  UsageModelRow,
  UsageSummary,
  UsageTotals,
} from "@/types/usage";

/** Daily rows are kept this many months, monthly rows this many. */
const DAILY_RETENTION_MONTHS = 13;
const MONTHLY_RETENTION_MONTHS = 25;
/** Rows deleted per statement when pruning, so one prune never runs long. */
const PRUNE_BATCH_SIZE = 1000;
/**
 * Statements per table per prune run (the hourly cron's): 10,000 rows an
 * hour each, inside D1's queries-per-invocation budget next to the audit
 * trail's 20. A month of daily rows ages out over the hours after the
 * month boundary; whatever is left goes on the next run.
 */
const PRUNE_MAX_BATCHES = 10;

// Keep the breakdown finite while preserving every call and cost. Check
// capacity in the insert itself so concurrent first calls share the limit.
const MODEL_LABEL_LIMIT = 128;
// An empty model never produces a model row. Reserve that key for overflow
// and keep every nonempty provider label, including the display name, distinct.
const OTHER_MODELS = "";
const OTHER_MODELS_LABEL = "(other models)";
const MODEL_PREFIX = "model: ";

function displayModel(model: string): string {
  if (model === OTHER_MODELS) return OTHER_MODELS_LABEL;
  return model === OTHER_MODELS_LABEL || model.startsWith(MODEL_PREFIX)
    ? MODEL_PREFIX + model
    : model;
}

function modelLabel(event: UsageEvent, model: string, month: string) {
  if (model.length > 256 || /[\x00-\x1f\x7f]/.test(model)) return OTHER_MODELS;
  const scope = sql`organization_id = ${event.organizationId}
    AND app_row_id = ${event.appRowId} AND provider = ${event.target} AND month = ${month}`;
  return sql<string>`CASE
    WHEN EXISTS (SELECT 1 FROM usage_models WHERE ${scope} AND model = ${model}) THEN ${model}
    WHEN EXISTS (SELECT 1 FROM usage_models WHERE ${scope} AND model <> ${OTHER_MODELS}
      LIMIT 1 OFFSET ${MODEL_LABEL_LIMIT - 1}) THEN ${OTHER_MODELS}
    ELSE ${model} END`;
}

/**
 * Count one provider call, or add to one: the day's row for (organization,
 * app, user, kind, target), upserted with the event's deltas, and the
 * month's row for (organization, app) in the same batch when the event
 * carries a cost. The month's row is read only for its cost (the monthly
 * cap, the launcher's paused apps), and most calls report none, so a
 * cost-free event leaves it alone: a missing row reads as no cost. A call
 * (`calls` 1) is written as soon as the provider answers; what its body
 * reported later (`calls` 0: tokens, a cost) is added by a second write,
 * and skipped when there is nothing to add.
 */
async function record(event: UsageEvent): Promise<void> {
  const at = event.at ?? new Date();
  const calls = event.calls;
  const failure = calls === 1 && event.status >= 400 ? 1 : 0;
  const inputTokens = whole(event.inputTokens);
  const outputTokens = whole(event.outputTokens);
  const costMicros = whole(event.costMicros);
  if (calls === 0 && inputTokens + outputTokens + costMicros === 0) return;
  const deltas = {
    calls,
    failures: failure,
    inputTokens,
    outputTokens,
    costMicros,
    updatedAt: at,
  };
  // An AI call with a model is counted per model too, in the same batch.
  const model =
    event.kind === "ai" && event.model
      ? db
          .insert(usageModels)
          .values({
            organizationId: event.organizationId,
            appRowId: event.appRowId,
            provider: event.target,
            model: modelLabel(event, event.model, utcMonth(at)),
            month: utcMonth(at),
            ...deltas,
          })
          .onConflictDoUpdate({
            target: [
              usageModels.organizationId,
              usageModels.appRowId,
              usageModels.provider,
              usageModels.model,
              usageModels.month,
            ],
            set: {
              calls: sql`${usageModels.calls} + ${calls}`,
              failures: sql`${usageModels.failures} + ${failure}`,
              inputTokens: sql`${usageModels.inputTokens} + ${inputTokens}`,
              outputTokens: sql`${usageModels.outputTokens} + ${outputTokens}`,
              costMicros: sql`${usageModels.costMicros} + ${costMicros}`,
              updatedAt: at,
            },
          })
      : null;
  const daily = db
    .insert(usageDaily)
    .values({
      organizationId: event.organizationId,
      appRowId: event.appRowId,
      userId: event.userId,
      kind: event.kind,
      target: event.target,
      day: utcDay(at),
      ...deltas,
    })
    .onConflictDoUpdate({
      target: [
        usageDaily.organizationId,
        usageDaily.appRowId,
        usageDaily.userId,
        usageDaily.kind,
        usageDaily.target,
        usageDaily.day,
      ],
      set: {
        calls: sql`${usageDaily.calls} + ${calls}`,
        failures: sql`${usageDaily.failures} + ${failure}`,
        inputTokens: sql`${usageDaily.inputTokens} + ${inputTokens}`,
        outputTokens: sql`${usageDaily.outputTokens} + ${outputTokens}`,
        costMicros: sql`${usageDaily.costMicros} + ${costMicros}`,
        updatedAt: at,
      },
    });
  const monthly =
    costMicros > 0
      ? db
          .insert(usageMonthly)
          .values({
            organizationId: event.organizationId,
            appRowId: event.appRowId,
            month: utcMonth(at),
            ...deltas,
          })
          .onConflictDoUpdate({
            target: [
              usageMonthly.organizationId,
              usageMonthly.appRowId,
              usageMonthly.month,
            ],
            set: {
              calls: sql`${usageMonthly.calls} + ${calls}`,
              failures: sql`${usageMonthly.failures} + ${failure}`,
              inputTokens: sql`${usageMonthly.inputTokens} + ${inputTokens}`,
              outputTokens: sql`${usageMonthly.outputTokens} + ${outputTokens}`,
              costMicros: sql`${usageMonthly.costMicros} + ${costMicros}`,
              updatedAt: at,
            },
          })
      : null;
  await db.batch([
    daily,
    ...(monthly ? [monthly] : []),
    ...(model ? [model] : []),
  ]);
}

function whole(value: number | undefined): number {
  return Number.isFinite(value) ? Math.max(0, Math.round(value!)) : 0;
}

/**
 * The cost the providers reported for (organization, app)'s calls in the
 * UTC month, in micro-dollars: the one `usage_monthly` row the monthly cap
 * reads; zero without one.
 */
async function monthlyCostMicros(
  organizationId: string,
  appRowId: string,
  month: string,
): Promise<number> {
  const [row] = await db
    .select({ costMicros: usageMonthly.costMicros })
    .from(usageMonthly)
    .where(
      and(
        eq(usageMonthly.organizationId, organizationId),
        eq(usageMonthly.appRowId, appRowId),
        eq(usageMonthly.month, month),
      ),
    )
    .limit(1);
  return row?.costMicros ?? 0;
}

/**
 * Which of these apps the organization has paused in the month `now` is
 * in: those whose reported cost has reached the cap that binds them (the
 * app's own, else the organization's default unless the app is unlimited).
 * One batch: the organization's cap rows, its default, and the month's
 * rows, all of them. The app ids are matched in memory, not bound into
 * the statements: D1 allows 100 bound parameters per statement (each
 * statement of a batch alone), and the launcher lists every app the
 * organization can call, which can pass that. An organization's own rows
 * are few (one per capped app, one per app called this month), so reading
 * them all costs less than a second batch. The launcher reads it for every
 * app it lists, shared apps included (their row is the platform's, but the
 * count and the cap are this organization's).
 */
async function pausedApps(
  organizationId: string,
  appRowIds: readonly string[],
  now = new Date(),
): Promise<Set<string>> {
  const paused = new Set<string>();
  if (appRowIds.length === 0) return paused;
  const wanted = new Set(appRowIds);
  const [settings, defaults, counts] = await db.batch([
    db
      .select({
        appRowId: orgAppSettings.appRowId,
        appCap: orgAppSettings.monthlyCostCapMicros,
        unlimited: orgAppSettings.unlimited,
      })
      .from(orgAppSettings)
      .where(eq(orgAppSettings.organizationId, organizationId)),
    db
      .select({ defaultCap: orgSettings.defaultMonthlyCostCapMicros })
      .from(orgSettings)
      .where(eq(orgSettings.organizationId, organizationId))
      .limit(1),
    db
      .select({
        appRowId: usageMonthly.appRowId,
        costMicros: usageMonthly.costMicros,
        tier: apps.tier,
        manifest: apps.manifest,
      })
      .from(usageMonthly)
      .leftJoin(apps, eq(apps.id, usageMonthly.appRowId))
      .where(
        and(
          eq(usageMonthly.organizationId, organizationId),
          eq(usageMonthly.month, utcMonth(now)),
        ),
      ),
  ]);
  const defaultCap = defaults[0]?.defaultCap ?? null;
  const rows = new Map(settings.map((row) => [row.appRowId, row]));
  for (const { appRowId, tier, manifest, costMicros } of counts) {
    if (!wanted.has(appRowId)) continue;
    // A remote MCP app is never paused: it isn't metered.
    if (tier !== null && !isMeteredAppRow({ tier, manifest })) continue;
    const row = rows.get(appRowId);
    const { cap } = effectiveMonthlyCap({
      appCap: row?.appCap ?? null,
      unlimited: row?.unlimited ?? false,
      defaultCap,
    });
    if (cap !== null && costMicros >= cap) paused.add(appRowId);
  }
  return paused;
}

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/** The first day of the month `months` after `month` ("YYYY-MM"). */
function addMonths(month: string, months: number): string {
  const [year, index] = month.split("-").map(Number) as [number, number];
  return utcMonth(new Date(Date.UTC(year, index - 1 + months, 1)));
}

const totals = {
  calls: sql<number>`coalesce(sum(${usageDaily.calls}), 0)`.mapWith(Number),
  failures: sql<number>`coalesce(sum(${usageDaily.failures}), 0)`.mapWith(
    Number,
  ),
  inputTokens: sql<number>`coalesce(sum(${usageDaily.inputTokens}), 0)`.mapWith(
    Number,
  ),
  outputTokens:
    sql<number>`coalesce(sum(${usageDaily.outputTokens}), 0)`.mapWith(Number),
  costMicros: sql<number>`coalesce(sum(${usageDaily.costMicros}), 0)`.mapWith(
    Number,
  ),
};

/**
 * The membership a counted call's user holds in the organization it was
 * counted for. Names and emails are read through it, so a person who has
 * since left the organization shows by id, never by the live profile they
 * keep elsewhere.
 */
function memberOf(
  userId: SQLiteColumn,
  organizationId: SQLiteColumn,
): SQL | undefined {
  return and(
    eq(members.userId, userId),
    eq(members.organizationId, organizationId),
  );
}

/**
 * What an organization's apps spent in a UTC month, three ways: per app,
 * per member (with a '' row for the apps' own calls; a former member by
 * id), and per provider or capability. Allowed MCP tool calls come from
 * the audit trail, so an app agents use shows up even before it calls a
 * provider. Each callable app carries the cap that binds it (its own, or
 * the organization's default) and, in the month `now` is in, whether it
 * has reached it.
 */
async function summarize({
  organizationId,
  month,
  now = new Date(),
}: {
  organizationId: string;
  month: string;
  now?: Date;
}): Promise<UsageSummary> {
  if (!MONTH.test(month)) throw new Error(`not a month: ${month}`);
  const from = `${month}-01`;
  const to = `${addMonths(month, 1)}-01`;
  const inMonth = and(
    eq(usageDaily.organizationId, organizationId),
    gte(usageDaily.day, from),
    lt(usageDaily.day, to),
  );
  const fromMs = new Date(`${from}T00:00:00.000Z`);
  const toMs = new Date(`${to}T00:00:00.000Z`);
  const toolCallsInMonth = and(
    eq(mcpToolCalls.organizationId, organizationId),
    eq(mcpToolCalls.decision, "allowed"),
    gte(mcpToolCalls.createdAt, fromMs),
    lt(mcpToolCalls.createdAt, toMs),
  );
  const toolCallCount = sql<number>`count(*)`.mapWith(Number);

  const [
    byApp,
    byMember,
    byTarget,
    toolCallsByApp,
    toolCallsByMember,
    callable,
    defaults,
    byModel,
  ] = await db.batch([
    db
      .select({
        appRowId: usageDaily.appRowId,
        name: apps.name,
        appSlug: apps.appSlug,
        ...totals,
      })
      .from(usageDaily)
      .leftJoin(apps, eq(apps.id, usageDaily.appRowId))
      .where(inMonth)
      .groupBy(usageDaily.appRowId, apps.name, apps.appSlug),
    db
      .select({
        userId: usageDaily.userId,
        name: users.name,
        email: users.email,
        ...totals,
      })
      .from(usageDaily)
      .leftJoin(members, memberOf(usageDaily.userId, usageDaily.organizationId))
      .leftJoin(users, eq(users.id, members.userId))
      .where(inMonth)
      .groupBy(usageDaily.userId, users.name, users.email),
    db
      .select({ kind: usageDaily.kind, target: usageDaily.target, ...totals })
      .from(usageDaily)
      .where(inMonth)
      .groupBy(usageDaily.kind, usageDaily.target),
    db
      .select({
        appRowId: mcpToolCalls.appRowId,
        name: apps.name,
        appSlug: apps.appSlug,
        toolCalls: toolCallCount,
      })
      .from(mcpToolCalls)
      .leftJoin(apps, eq(apps.id, mcpToolCalls.appRowId))
      .where(toolCallsInMonth)
      .groupBy(mcpToolCalls.appRowId, apps.name, apps.appSlug),
    db
      .select({
        userId: mcpToolCalls.userId,
        name: users.name,
        email: users.email,
        toolCalls: toolCallCount,
      })
      .from(mcpToolCalls)
      .leftJoin(
        members,
        memberOf(mcpToolCalls.userId, mcpToolCalls.organizationId),
      )
      .leftJoin(users, eq(users.id, members.userId))
      .where(toolCallsInMonth)
      .groupBy(mcpToolCalls.userId, users.name, users.email),
    // Every app the organization can call today (its own, and the shared
    // ones; never a deleted app's tombstone), with the organization's row
    // on it: an app shows in the month before it made a call, so a cap
    // can be set before the first call and is always visible to clear.
    db
      .select({
        appRowId: apps.id,
        name: apps.name,
        appSlug: apps.appSlug,
        tier: apps.tier,
        manifest: apps.manifest,
        monthlyCostCapMicros: orgAppSettings.monthlyCostCapMicros,
        capUnlimited: orgAppSettings.unlimited,
      })
      .from(apps)
      .leftJoin(
        orgAppSettings,
        and(
          eq(orgAppSettings.appRowId, apps.id),
          eq(orgAppSettings.organizationId, organizationId),
        ),
      )
      .where(
        and(
          or(eq(apps.organizationId, organizationId), eq(apps.scope, "shared")),
          ne(apps.status, DELETED_APP_STATUS),
        ),
      ),
    db
      .select({ costCap: orgSettings.defaultMonthlyCostCapMicros })
      .from(orgSettings)
      .where(eq(orgSettings.organizationId, organizationId))
      .limit(1),
    db
      .select({
        provider: usageModels.provider,
        model: usageModels.model,
        calls: sql<number>`coalesce(sum(${usageModels.calls}), 0)`.mapWith(
          Number,
        ),
        failures:
          sql<number>`coalesce(sum(${usageModels.failures}), 0)`.mapWith(
            Number,
          ),
        inputTokens:
          sql<number>`coalesce(sum(${usageModels.inputTokens}), 0)`.mapWith(
            Number,
          ),
        outputTokens:
          sql<number>`coalesce(sum(${usageModels.outputTokens}), 0)`.mapWith(
            Number,
          ),
        costMicros:
          sql<number>`coalesce(sum(${usageModels.costMicros}), 0)`.mapWith(
            Number,
          ),
      })
      .from(usageModels)
      .where(
        and(
          eq(usageModels.organizationId, organizationId),
          eq(usageModels.month, month),
        ),
      )
      .groupBy(usageModels.provider, usageModels.model),
  ]);

  const defaultMonthlyCostCapMicros = defaults[0]?.costCap ?? null;
  const none: UsageTotals = {
    calls: 0,
    failures: 0,
    inputTokens: 0,
    outputTokens: 0,
    costMicros: 0,
  };
  // Usage rows first (an app that spent, callable today or not), then the
  // callable apps: their cap, and a zero row for one that made no call. A
  // cap only ever shows on a callable app, where it can be set and cleared.
  const uncapped = {
    capUnlimited: false,
    monthlyCostCapMicros: null as number | null,
    effectiveMonthlyCostCapMicros: null as number | null,
    costCapSource: null as UsageAppRow["costCapSource"],
    paused: false,
    metered: true,
  };
  const appRows = new Map<string, UsageAppRow>(
    byApp.map((row) => [
      row.appRowId,
      { ...row, toolCalls: 0, ...uncapped, callable: false },
    ]),
  );
  for (const row of toolCallsByApp) {
    // A gateway-surface call on no app has no app to show under.
    if (!row.appRowId) continue;
    const existing = appRows.get(row.appRowId);
    if (existing) existing.toolCalls = row.toolCalls;
    else {
      appRows.set(row.appRowId, {
        ...none,
        ...row,
        appRowId: row.appRowId,
        ...uncapped,
        callable: false,
      });
    }
  }
  // Paused is this month's state only: a past month's count against
  // today's cap says nothing.
  const current = month === utcMonth(now);
  for (const row of callable) {
    const { monthlyCostCapMicros, capUnlimited, tier, manifest, ...listed } =
      row;
    if (!isMeteredAppRow({ tier, manifest })) {
      // A remote MCP app: counted and shown, never capped, whatever the
      // default or a row left from before say ("Not metered").
      const existing = appRows.get(row.appRowId) ?? {
        ...none,
        ...listed,
        toolCalls: 0,
        ...uncapped,
        callable: true,
      };
      existing.callable = true;
      existing.metered = false;
      appRows.set(row.appRowId, existing);
      continue;
    }
    const effective = effectiveMonthlyCap({
      appCap: monthlyCostCapMicros,
      unlimited: capUnlimited ?? false,
      defaultCap: defaultMonthlyCostCapMicros,
    });
    const existing = appRows.get(row.appRowId) ?? {
      ...none,
      ...listed,
      toolCalls: 0,
      ...uncapped,
      callable: true,
    };
    existing.callable = true;
    existing.capUnlimited = capUnlimited ?? false;
    existing.monthlyCostCapMicros = monthlyCostCapMicros;
    existing.effectiveMonthlyCostCapMicros = effective.cap;
    existing.costCapSource = effective.source;
    existing.paused =
      current && effective.cap !== null && existing.costMicros >= effective.cap;
    appRows.set(row.appRowId, existing);
  }
  const memberRows = new Map(
    byMember.map((row) => [row.userId, { ...row, toolCalls: 0 }]),
  );
  for (const row of toolCallsByMember) {
    const existing = memberRows.get(row.userId);
    if (existing) existing.toolCalls = row.toolCalls;
    else memberRows.set(row.userId, { ...none, ...row });
  }
  const byCalls = <T extends { calls: number; toolCalls: number }>(
    a: T,
    b: T,
  ) => b.calls - a.calls || b.toolCalls - a.toolCalls;
  // Apps that spent the same (the zero rows, mostly) in name order.
  const byCallsThenName = (a: UsageAppRow, b: UsageAppRow) =>
    byCalls(a, b) || (a.name ?? a.appRowId).localeCompare(b.name ?? b.appRowId);
  return {
    month,
    defaultMonthlyCostCapMicros,
    byApp: [...appRows.values()].sort(byCallsThenName),
    byMember: [...memberRows.values()].sort(byCalls),
    byTarget: byTarget.sort((a, b) => b.calls - a.calls),
    byModel: (byModel as UsageModelRow[])
      .map((row) => ({ ...row, model: displayModel(row.model) }))
      .sort((a, b) => b.calls - a.calls),
  };
}

/**
 * Delete up to `PRUNE_BATCH_SIZE` rows of `table` matching `condition`, by
 * rowid, up to `maxBatches` times; `done` is false when the run stopped
 * with matching rows left. Bounded like the audit trail's prune, so one
 * run never deletes a whole month of rows in one statement.
 */
async function pruneRows(
  table: SQLiteTable,
  condition: SQL,
  maxBatches: number,
): Promise<{ deleted: number; done: boolean }> {
  let deleted = 0;
  for (let batch = 0; batch < maxBatches; batch += 1) {
    const result = await db
      .delete(table)
      .where(
        inArray(
          sql`rowid`,
          db
            .select({ rowid: sql`rowid` })
            .from(table)
            .where(condition)
            .limit(PRUNE_BATCH_SIZE),
        ),
      )
      .returning({ deleted: sql`1` });
    deleted += result.length;
    if (result.length < PRUNE_BATCH_SIZE) return { deleted, done: true };
  }
  return { deleted, done: false };
}

/**
 * Delete daily rows past 13 months and monthly rows past 25, counted from
 * the first of the month `now` is in, in bounded batches; returns how many
 * of each, and whether the run got through them all (the next hourly run
 * carries on when it did not).
 */
async function deleteOlderThan(
  now = new Date(),
  maxBatches = PRUNE_MAX_BATCHES,
): Promise<{ daily: number; monthly: number; done: boolean }> {
  const month = utcMonth(now);
  const dailyCutoff = `${addMonths(month, -DAILY_RETENTION_MONTHS)}-01`;
  const monthlyCutoff = addMonths(month, -MONTHLY_RETENTION_MONTHS);
  const daily = await pruneRows(
    usageDaily,
    lt(usageDaily.day, dailyCutoff),
    maxBatches,
  );
  const monthly = await pruneRows(
    usageMonthly,
    lt(usageMonthly.month, monthlyCutoff),
    maxBatches,
  );
  const models = await pruneRows(
    usageModels,
    lt(usageModels.month, monthlyCutoff),
    maxBatches,
  );
  return {
    daily: daily.deleted,
    monthly: monthly.deleted + models.deleted,
    done: daily.done && monthly.done && models.done,
  };
}

export const UsageRepository: UsageRecorder &
  MonthlyCostCounter & {
    pausedApps: typeof pausedApps;
    summarize: typeof summarize;
    deleteOlderThan: typeof deleteOlderThan;
  } = {
  record,
  monthlyCostMicros,
  pausedApps,
  summarize,
  deleteOlderThan,
} as const;
