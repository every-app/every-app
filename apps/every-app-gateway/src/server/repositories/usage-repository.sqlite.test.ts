/**
 * The usage counters against a migrated SQLite database: each call adds
 * its deltas to the day's and the month's row, days and months are UTC,
 * the summary comes out three ways, and the hourly maintenance deletes
 * rows past their retention.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TestDb } from "@/test/sqlite-db";

const testDb = vi.hoisted(() => ({ current: null as TestDb | null }));

vi.mock("@/db", async () => {
  const { testDbProxy } = await import("@/test/sqlite-db");
  return { db: testDbProxy(testDb) };
});
// The maintenance module loads the OAuth provider, a Workers-only import.
vi.mock("cloudflare:workers", () => ({
  env: {},
  waitUntil: () => undefined,
  WorkerEntrypoint: class {},
}));

import {
  apps,
  mcpToolCalls,
  orgAppSettings,
  orgSettings,
  usageDaily,
  usageModels,
  usageMonthly,
} from "@/db/schema";
import { runMcpMaintenance } from "@/server/mcp-auth/maintenance";
import { UsageRepository } from "@/server/repositories/UsageRepository";
import type { UsageEvent } from "@/server/usage-event";
import { createTestDb, seedMember, seedOrganization } from "@/test/sqlite-db";

const AT = new Date("2026-10-23T12:00:00.000Z");

function event(overrides: Partial<UsageEvent> = {}): UsageEvent {
  return {
    organizationId: "org-acme",
    appRowId: "app-chef",
    userId: "user-1",
    kind: "ai",
    target: "openai",
    calls: 1,
    status: 200,
    at: AT,
    ...overrides,
  };
}

describe("UsageRepository (SQLite)", () => {
  let db: TestDb;

  beforeEach(async () => {
    db = await createTestDb();
    testDb.current = db;
  });

  it("keeps a model called like the overflow group distinct in storage and reports", async () => {
    await UsageRepository.record(
      event({ model: "(other models)", costMicros: 2 }),
    );
    await UsageRepository.record(
      event({ model: "x".repeat(257), costMicros: 3 }),
    );
    await UsageRepository.record(
      event({ model: "model: (other models)", costMicros: 4 }),
    );
    const summary = await UsageRepository.summarize({
      organizationId: "org-acme",
      month: "2026-10",
    });
    expect(summary.byModel).toHaveLength(3);
    expect(summary.byModel).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ model: "(other models)", costMicros: 3 }),
        expect.objectContaining({
          model: "model: (other models)",
          costMicros: 2,
        }),
        expect.objectContaining({
          model: "model: model: (other models)",
          costMicros: 4,
        }),
      ]),
    );
  });

  it("bounds model labels and keeps late usage and totals for the month", async () => {
    for (let i = 0; i < 130; i++) {
      await UsageRepository.record(event({ model: `model-${i}`, status: 400 }));
    }
    await UsageRepository.record(
      event({ model: "x".repeat(257), costMicros: 3 }),
    );
    await UsageRepository.record(
      event({ model: "model-129", calls: 0, inputTokens: 5 }),
    );
    await UsageRepository.record(
      event({ model: "model-0", calls: 0, inputTokens: 2 }),
    );
    const rows = await db.select().from(usageModels);
    expect(rows).toHaveLength(129);
    expect(rows.find((row) => row.model === "model-0")).toMatchObject({
      calls: 1,
      inputTokens: 2,
    });
    expect(rows.find((row) => row.model === "")).toMatchObject({
      calls: 3,
      failures: 2,
      inputTokens: 5,
      costMicros: 3,
    });
    expect(await db.select().from(usageDaily)).toMatchObject([
      { calls: 131, failures: 130, inputTokens: 7, costMicros: 3 },
    ]);
    await UsageRepository.record(event({ model: "new", appRowId: "another" }));
    expect(await db.select().from(usageModels)).toContainEqual(
      expect.objectContaining({ model: "new" }),
    );
  });

  it("adds what a body reported later to the call already counted, never another call or failure", async () => {
    // The call, the moment the provider answered: a 500, no tokens yet.
    await UsageRepository.record(event({ status: 500 }));
    // Its tail, read later: tokens only. The failure was already counted.
    await UsageRepository.record(
      event({ calls: 0, status: 500, inputTokens: 40, outputTokens: 2 }),
    );
    // A cost read off a capability body, likewise.
    await UsageRepository.record(
      event({
        calls: 0,
        kind: "capability",
        target: "dataforseo",
        costMicros: 1_250,
      }),
    );

    const daily = await db.select().from(usageDaily);
    expect(daily).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          target: "openai",
          calls: 1,
          failures: 1,
          inputTokens: 40,
          outputTokens: 2,
        }),
        // No call was counted for this capability; its cost is still kept.
        expect.objectContaining({
          target: "dataforseo",
          calls: 0,
          failures: 0,
          costMicros: 1_250,
        }),
      ]),
    );
    // The month's row has the cost alone: the call and its tokens
    // reported none.
    expect(await db.select().from(usageMonthly)).toEqual([
      expect.objectContaining({
        calls: 0,
        failures: 0,
        inputTokens: 0,
        outputTokens: 0,
        costMicros: 1_250,
      }),
    ]);
  });

  it("writes nothing for an addition with nothing to add", async () => {
    // A stream read to the end that reported no usage, or a body with no cost.
    await UsageRepository.record(event({ calls: 0 }));
    await UsageRepository.record(
      event({ calls: 0, inputTokens: 0, outputTokens: 0, costMicros: 0 }),
    );
    expect(await db.select().from(usageDaily)).toEqual([]);
    expect(await db.select().from(usageMonthly)).toEqual([]);
  });

  it("leaves the month's row alone for a call that reports no cost", async () => {
    // Most calls: the day counts them, the month (read for its cost alone)
    // has nothing to add.
    await UsageRepository.record(event());
    await UsageRepository.record(event({ inputTokens: 40, outputTokens: 2 }));
    await UsageRepository.record(event({ calls: 0, inputTokens: 10 }));
    expect(await db.select().from(usageDaily)).toEqual([
      expect.objectContaining({ calls: 2, inputTokens: 50, outputTokens: 2 }),
    ]);
    expect(await db.select().from(usageMonthly)).toEqual([]);
    await expect(
      UsageRepository.monthlyCostMicros("org-acme", "app-chef", "2026-10"),
    ).resolves.toBe(0);
  });

  it("adds each call's deltas to the day's row, and a cost to the month's row", async () => {
    await UsageRepository.record(
      event({ inputTokens: 100, outputTokens: 20, costMicros: 0 }),
    );
    await UsageRepository.record(
      event({ inputTokens: 50, outputTokens: 5, status: 500 }),
    );
    // Another user on the same app: its own daily row, the same monthly row.
    await UsageRepository.record(
      event({
        userId: "",
        kind: "capability",
        target: "dataforseo",
        costMicros: 2_500,
      }),
    );

    const daily = await db.select().from(usageDaily);
    expect(daily).toHaveLength(2);
    expect(daily).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          userId: "user-1",
          kind: "ai",
          target: "openai",
          day: "2026-10-23",
          calls: 2,
          failures: 1,
          inputTokens: 150,
          outputTokens: 25,
          costMicros: 0,
          updatedAt: AT,
        }),
        expect.objectContaining({
          userId: "",
          kind: "capability",
          target: "dataforseo",
          day: "2026-10-23",
          calls: 1,
          failures: 0,
          inputTokens: 0,
          outputTokens: 0,
          costMicros: 2_500,
        }),
      ]),
    );
    // Only the call with a cost reaches the month's row.
    expect(await db.select().from(usageMonthly)).toEqual([
      expect.objectContaining({
        organizationId: "org-acme",
        appRowId: "app-chef",
        month: "2026-10",
        calls: 1,
        failures: 0,
        inputTokens: 0,
        outputTokens: 0,
        costMicros: 2_500,
      }),
    ]);
  });

  it("keeps organizations and apps apart", async () => {
    const costMicros = 10;
    await UsageRepository.record(event({ costMicros }));
    await UsageRepository.record(
      event({ organizationId: "org-beta", costMicros }),
    );
    await UsageRepository.record(event({ appRowId: "app-todo", costMicros }));
    const monthly = await db.select().from(usageMonthly);
    expect(
      monthly.map((row) => [row.organizationId, row.appRowId, row.calls]),
    ).toEqual(
      expect.arrayContaining([
        ["org-acme", "app-chef", 1],
        ["org-beta", "app-chef", 1],
        ["org-acme", "app-todo", 1],
      ]),
    );
    expect(monthly).toHaveLength(3);
  });

  it("files a call under its UTC day and month", async () => {
    await UsageRepository.record(
      event({ at: new Date("2026-10-31T23:59:59.999Z"), costMicros: 10 }),
    );
    await UsageRepository.record(
      event({ at: new Date("2026-11-01T00:00:00.000Z"), costMicros: 10 }),
    );
    const daily = await db.select().from(usageDaily);
    expect(daily.map((row) => [row.day, row.calls]).sort()).toEqual([
      ["2026-10-31", 1],
      ["2026-11-01", 1],
    ]);
    const monthly = await db.select().from(usageMonthly);
    expect(monthly.map((row) => [row.month, row.calls]).sort()).toEqual([
      ["2026-10", 1],
      ["2026-11", 1],
    ]);
  });

  it("never stores a negative or fractional count", async () => {
    await UsageRepository.record(
      event({ inputTokens: -5, outputTokens: 2.6, costMicros: Number.NaN }),
    );
    const [row] = await db.select().from(usageDaily);
    expect(row).toMatchObject({
      inputTokens: 0,
      outputTokens: 3,
      costMicros: 0,
    });
  });

  describe("summarize", () => {
    let acme: string;
    let owner: string;

    beforeEach(async () => {
      acme = await seedOrganization(db, "acme");
      owner = await seedMember(db, {
        organizationId: acme,
        role: "owner",
        email: "owner@acme.example",
      });
      await db.insert(apps).values({
        id: "app-chef",
        organizationId: acme,
        appSlug: "chef",
        name: "Chef",
        description: "",
      });
    });

    it("sums the month per app, per member and per target, with tool calls from the audit trail", async () => {
      const base = { organizationId: acme, at: AT };
      await UsageRepository.record(
        event({ ...base, userId: owner, inputTokens: 10, outputTokens: 2 }),
      );
      await UsageRepository.record(
        event({ ...base, userId: owner, status: 429, inputTokens: 0 }),
      );
      await UsageRepository.record(
        event({
          ...base,
          userId: "",
          kind: "capability",
          target: "dataforseo",
          costMicros: 1_200,
        }),
      );
      // An app whose row is gone still shows, by id.
      await UsageRepository.record(
        event({ ...base, appRowId: "app-gone", userId: "user-gone" }),
      );
      // Last month's call is not this month's.
      await UsageRepository.record(
        event({ ...base, userId: owner, at: new Date("2026-09-30T23:00:00Z") }),
      );
      const toolCall = (id: string, decision: string, createdAt = AT) => ({
        id,
        createdAt,
        organizationId: acme,
        userId: owner,
        credentialKind: "pat",
        credentialId: "pat_1",
        surface: "gateway",
        appRowId: "app-chef",
        appSlug: "chef",
        toolName: "chef_list",
        decision,
        outcome: decision === "allowed" ? "ok" : "refused",
      });
      await db
        .insert(mcpToolCalls)
        .values([
          toolCall("call-1", "allowed"),
          toolCall("call-2", "allowed"),
          toolCall("call-3", "blocked"),
          toolCall("call-4", "allowed", new Date("2026-11-01T00:00:00Z")),
        ]);

      const summary = await UsageRepository.summarize({
        organizationId: acme,
        month: "2026-10",
      });
      expect(summary.month).toBe("2026-10");
      expect(summary.byApp).toEqual([
        {
          appRowId: "app-chef",
          name: "Chef",
          appSlug: "chef",
          calls: 3,
          failures: 1,
          inputTokens: 10,
          outputTokens: 2,
          costMicros: 1_200,
          toolCalls: 2,
          capUnlimited: false,
          monthlyCostCapMicros: null,
          effectiveMonthlyCostCapMicros: null,
          costCapSource: null,
          paused: false,
          callable: true,
          metered: true,
        },
        {
          appRowId: "app-gone",
          name: null,
          appSlug: null,
          calls: 1,
          failures: 0,
          inputTokens: 0,
          outputTokens: 0,
          costMicros: 0,
          toolCalls: 0,
          capUnlimited: false,
          monthlyCostCapMicros: null,
          effectiveMonthlyCostCapMicros: null,
          costCapSource: null,
          paused: false,
          callable: false,
          metered: true,
        },
      ]);
      expect(summary.byMember).toEqual([
        {
          userId: owner,
          name: expect.any(String),
          email: "owner@acme.example",
          calls: 2,
          failures: 1,
          inputTokens: 10,
          outputTokens: 2,
          costMicros: 0,
          toolCalls: 2,
        },
        expect.objectContaining({
          userId: "",
          name: null,
          email: null,
          calls: 1,
          costMicros: 1_200,
          toolCalls: 0,
        }),
        expect.objectContaining({ userId: "user-gone", calls: 1 }),
      ]);
      expect(summary.byTarget).toEqual([
        expect.objectContaining({ kind: "ai", target: "openai", calls: 3 }),
        expect.objectContaining({
          kind: "capability",
          target: "dataforseo",
          calls: 1,
          costMicros: 1_200,
        }),
      ]);
    });

    it("shows a person who has left the organization by id, never by the profile they keep elsewhere", async () => {
      // A member of another organization (in hosted mode, everyone keeps a
      // personal one) who used to be a member here: their row stays, their
      // name and email do not come along.
      const other = await seedOrganization(db, "other");
      const former = await seedMember(db, {
        organizationId: other,
        email: "former@personal.example",
      });
      await UsageRepository.record(
        event({ organizationId: acme, userId: former, at: AT }),
      );
      await db.insert(mcpToolCalls).values({
        id: "call-former",
        createdAt: AT,
        organizationId: acme,
        userId: former,
        credentialKind: "pat",
        credentialId: "pat_2",
        surface: "gateway",
        appRowId: "app-chef",
        appSlug: "chef",
        toolName: "chef_list",
        decision: "allowed",
        outcome: "ok",
      });
      // A current member shows by name, as before.
      await UsageRepository.record(
        event({ organizationId: acme, userId: owner, at: AT }),
      );

      const summary = await UsageRepository.summarize({
        organizationId: acme,
        month: "2026-10",
      });
      expect(summary.byMember).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            userId: former,
            name: null,
            email: null,
            calls: 1,
            toolCalls: 1,
          }),
          expect.objectContaining({
            userId: owner,
            email: "owner@acme.example",
            calls: 1,
          }),
        ]),
      );
      expect(summary.byMember).toHaveLength(2);
      // Their own organization's admins still see them by name.
      await UsageRepository.record(
        event({ organizationId: other, userId: former, at: AT }),
      );
      const theirs = await UsageRepository.summarize({
        organizationId: other,
        month: "2026-10",
      });
      expect(theirs.byMember).toEqual([
        expect.objectContaining({
          userId: former,
          email: "former@personal.example",
        }),
      ]);
    });

    it("shows an app agents used this month even before it called a provider", async () => {
      await db.insert(mcpToolCalls).values({
        id: "call-1",
        createdAt: AT,
        organizationId: acme,
        userId: owner,
        credentialKind: "session",
        credentialId: "session",
        surface: "app",
        appRowId: "app-chef",
        appSlug: "chef",
        toolName: "chef_list",
        decision: "allowed",
        outcome: "ok",
      });
      const summary = await UsageRepository.summarize({
        organizationId: acme,
        month: "2026-10",
      });
      expect(summary.byApp).toEqual([
        expect.objectContaining({
          appRowId: "app-chef",
          calls: 0,
          toolCalls: 1,
        }),
      ]);
      expect(summary.byMember).toEqual([
        expect.objectContaining({ userId: owner, calls: 0, toolCalls: 1 }),
      ]);
      expect(summary.byTarget).toEqual([]);
    });

    it("carries each app's monthly cap, and lists a capped app that made no call", async () => {
      const other = await seedOrganization(db, "other");
      await db.insert(apps).values({
        id: "app-quiet",
        organizationId: acme,
        appSlug: "quiet",
        name: "Quiet",
        description: "",
      });
      await db.insert(orgAppSettings).values([
        {
          organizationId: acme,
          appRowId: "app-chef",
          monthlyCostCapMicros: 50_000_000,
          updatedAt: AT,
          updatedBy: owner,
        },
        {
          organizationId: acme,
          appRowId: "app-quiet",
          monthlyCostCapMicros: 10_000_000,
          updatedAt: AT,
          updatedBy: owner,
        },
        // Another organization's cap on the same app row is not this one's.
        {
          organizationId: other,
          appRowId: "app-chef",
          monthlyCostCapMicros: 1_000_000,
          updatedAt: AT,
          updatedBy: null,
        },
      ]);
      await UsageRepository.record(event({ organizationId: acme, at: AT }));
      const summary = await UsageRepository.summarize({
        organizationId: acme,
        month: "2026-10",
      });
      expect(summary.byApp).toEqual([
        expect.objectContaining({
          appRowId: "app-chef",
          calls: 1,
          monthlyCostCapMicros: 50_000_000,
        }),
        {
          appRowId: "app-quiet",
          name: "Quiet",
          appSlug: "quiet",
          calls: 0,
          failures: 0,
          inputTokens: 0,
          outputTokens: 0,
          costMicros: 0,
          toolCalls: 0,
          capUnlimited: false,
          monthlyCostCapMicros: 10_000_000,
          effectiveMonthlyCostCapMicros: 10_000_000,
          costCapSource: "app",
          paused: false,
          callable: true,
          metered: true,
        },
      ]);
      expect(summary.defaultMonthlyCostCapMicros).toBeNull();
      // Caps are not the month's: a past month shows the same cap.
      const past = await UsageRepository.summarize({
        organizationId: acme,
        month: "2026-09",
      });
      expect(
        past.byApp.map((row) => [row.appRowId, row.monthlyCostCapMicros]),
      ).toEqual([
        ["app-chef", 50_000_000],
        ["app-quiet", 10_000_000],
      ]);
    });

    it("lists every app the organization can call, with zeros before it spends", async () => {
      const platform = await seedOrganization(db, "every-app");
      const other = await seedOrganization(db, "other");
      await db.insert(apps).values([
        // The organization's own apps, one not deployed yet.
        {
          id: "app-quiet",
          organizationId: acme,
          appSlug: "quiet",
          name: "Quiet",
          description: "",
          status: "pending",
        },
        // A shared app, the platform organization's row.
        {
          id: "app-openseo",
          organizationId: platform,
          appSlug: "openseo",
          name: "OpenSEO",
          description: "",
          scope: "shared",
        },
        // Another organization's own app: not this organization's to see.
        {
          id: "app-theirs",
          organizationId: other,
          appSlug: "theirs",
          name: "Theirs",
          description: "",
        },
      ]);
      await db.insert(orgAppSettings).values({
        organizationId: acme,
        appRowId: "app-openseo",
        monthlyCostCapMicros: 300_000_000,
        updatedAt: AT,
        updatedBy: owner,
      });
      await UsageRepository.record(event({ organizationId: acme, at: AT }));
      const summary = await UsageRepository.summarize({
        organizationId: acme,
        month: "2026-10",
      });
      // The app that spent first, then the rest by name.
      expect(
        summary.byApp.map((row) => [
          row.appRowId,
          row.calls,
          row.monthlyCostCapMicros,
          row.callable,
        ]),
      ).toEqual([
        ["app-chef", 1, null, true],
        ["app-openseo", 0, 300_000_000, true],
        ["app-quiet", 0, null, true],
      ]);
      // Nothing of the other tables: the zero rows are not usage.
      expect(summary.byMember).toHaveLength(1);
      expect(summary.byTarget).toHaveLength(1);
      // The same apps in a month nothing was counted.
      const past = await UsageRepository.summarize({
        organizationId: acme,
        month: "2026-09",
      });
      expect(past.byApp.map((row) => [row.appRowId, row.calls])).toEqual([
        ["app-chef", 0],
        ["app-openseo", 0],
        ["app-quiet", 0],
      ]);
      expect(past.byMember).toEqual([]);
    });

    it("drops a deleted app from the list, and never shows a cap on one", async () => {
      await db.insert(apps).values({
        id: "app-old",
        organizationId: acme,
        appSlug: "old",
        name: "Old",
        description: "",
        status: "deleted",
      });
      // A stale row (the delete paths remove it; the view never trusts that).
      await db.insert(orgAppSettings).values({
        organizationId: acme,
        appRowId: "app-old",
        monthlyCostCapMicros: 100_000_000,
        updatedAt: AT,
        updatedBy: owner,
      });
      const quiet = await UsageRepository.summarize({
        organizationId: acme,
        month: "2026-10",
      });
      expect(quiet.byApp.map((row) => row.appRowId)).toEqual(["app-chef"]);

      // In a month it spent, it shows as not callable, with no cap to clear.
      await UsageRepository.record(
        event({ organizationId: acme, appRowId: "app-old", at: AT }),
      );
      const spent = await UsageRepository.summarize({
        organizationId: acme,
        month: "2026-10",
      });
      expect(spent.byApp).toEqual([
        expect.objectContaining({
          appRowId: "app-old",
          name: "Old",
          calls: 1,
          monthlyCostCapMicros: null,
          callable: false,
          metered: true,
        }),
        expect.objectContaining({ appRowId: "app-chef", callable: true }),
      ]);
    });

    it("carries the default, each app's effective cap and its source, and paused in the current month only", async () => {
      await db.insert(apps).values([
        {
          id: "app-free",
          organizationId: acme,
          appSlug: "free",
          name: "Free",
          description: "",
        },
        {
          id: "app-quiet",
          organizationId: acme,
          appSlug: "quiet",
          name: "Quiet",
          description: "",
        },
      ]);
      await db.insert(orgSettings).values({
        organizationId: acme,
        defaultMonthlyCostCapMicros: 2_000_000,
        updatedAt: AT,
        updatedBy: owner,
      });
      await db.insert(orgAppSettings).values({
        organizationId: acme,
        appRowId: "app-free",
        monthlyCostCapMicros: null,
        unlimited: true,
        updatedAt: AT,
        updatedBy: owner,
      });
      // Chef, under the default, has spent it; Free is unlimited; Quiet
      // is under the default with nothing spent. A dollar a call.
      const dollar = { organizationId: acme, at: AT, costMicros: 1_000_000 };
      await UsageRepository.record(event(dollar));
      await UsageRepository.record(event(dollar));
      for (let i = 0; i < 3; i += 1) {
        await UsageRepository.record(
          event({ ...dollar, appRowId: "app-free" }),
        );
      }
      const summary = await UsageRepository.summarize({
        organizationId: acme,
        month: "2026-10",
        now: AT,
      });
      expect(summary.defaultMonthlyCostCapMicros).toBe(2_000_000);
      expect(
        summary.byApp.map((row) => [
          row.appRowId,
          row.monthlyCostCapMicros,
          row.capUnlimited,
          row.effectiveMonthlyCostCapMicros,
          row.costCapSource,
          row.paused,
        ]),
      ).toEqual([
        ["app-free", null, true, null, null, false],
        ["app-chef", null, false, 2_000_000, "default", true],
        ["app-quiet", null, false, 2_000_000, "default", false],
      ]);
      // Its own cap over the default, and over the spend.
      await db.insert(orgAppSettings).values({
        organizationId: acme,
        appRowId: "app-chef",
        monthlyCostCapMicros: 5_000_000,
        unlimited: false,
        updatedAt: AT,
        updatedBy: owner,
      });
      const own = await UsageRepository.summarize({
        organizationId: acme,
        month: "2026-10",
        now: AT,
      });
      expect(
        own.byApp.find((row) => row.appRowId === "app-chef"),
      ).toMatchObject({
        monthlyCostCapMicros: 5_000_000,
        effectiveMonthlyCostCapMicros: 5_000_000,
        costCapSource: "app",
        paused: false,
      });
      // A past month's count against today's cap says nothing.
      const past = await UsageRepository.summarize({
        organizationId: acme,
        month: "2026-10",
        now: new Date("2026-11-02T00:00:00.000Z"),
      });
      expect(past.byApp.every((row) => !row.paused)).toBe(true);
      expect(
        past.byApp.find((row) => row.appRowId === "app-quiet"),
      ).toMatchObject({
        effectiveMonthlyCostCapMicros: 2_000_000,
        costCapSource: "default",
      });
    });

    it("lists the apps the organization has paused this month, in one batch", async () => {
      const platform = await seedOrganization(db, "every-app");
      await db.insert(apps).values([
        {
          id: "app-shared",
          organizationId: platform,
          appSlug: "openseo",
          name: "OpenSEO",
          description: "",
          scope: "shared",
        },
        {
          id: "app-free",
          organizationId: acme,
          appSlug: "free",
          name: "Free",
          description: "",
        },
      ]);
      await db.insert(orgSettings).values({
        organizationId: acme,
        defaultMonthlyCostCapMicros: 1_000_000,
        updatedAt: AT,
        updatedBy: owner,
      });
      await db.insert(orgAppSettings).values([
        {
          organizationId: acme,
          appRowId: "app-free",
          monthlyCostCapMicros: null,
          unlimited: true,
          updatedAt: AT,
          updatedBy: owner,
        },
        {
          organizationId: acme,
          appRowId: "app-shared",
          monthlyCostCapMicros: 2_000_000,
          unlimited: false,
          updatedAt: AT,
          updatedBy: owner,
        },
      ]);
      // app-unlisted is at the default too, but the launcher doesn't list
      // it: the ids are matched in memory, never bound into the query.
      for (const appRowId of [
        "app-chef",
        "app-free",
        "app-shared",
        "app-shared",
        "app-unlisted",
      ]) {
        await UsageRepository.record(
          event({ organizationId: acme, appRowId, at: AT, costMicros: 1e6 }),
        );
      }
      // The platform organization's own use of the shared app is not acme's.
      await UsageRepository.record(
        event({
          organizationId: platform,
          appRowId: "app-shared",
          at: AT,
          costMicros: 1e6,
        }),
      );
      const ids = ["app-chef", "app-free", "app-shared", "app-none"];
      expect([...(await UsageRepository.pausedApps(acme, ids, AT))]).toEqual([
        "app-chef",
        "app-shared",
      ]);
      expect([
        ...(await UsageRepository.pausedApps(platform, ids, AT)),
      ]).toEqual([]);
      expect([
        ...(await UsageRepository.pausedApps(
          acme,
          ids,
          new Date("2026-11-01T00:00:00.000Z"),
        )),
      ]).toEqual([]);
      expect([...(await UsageRepository.pausedApps(acme, [], AT))]).toEqual([]);
    });

    it("counts a remote MCP app's calls but never caps or pauses it: Not metered", async () => {
      await db.insert(apps).values({
        id: "app-treg",
        organizationId: acme,
        appSlug: "treg",
        name: "Treg",
        description: "",
        tier: "provider",
        status: "active",
        manifest: JSON.stringify({
          id: "treg",
          name: "Treg",
          description: "Treg's MCP server.",
          remote: {
            url: "https://treg.to/mcp",
            auth: { kind: "none" },
            risk: "annotations",
            tools: {},
            rev: 1,
          },
        }),
      });
      await db.insert(orgSettings).values({
        organizationId: acme,
        defaultMonthlyCostCapMicros: 1,
        updatedAt: AT,
        updatedBy: owner,
      });
      // A cap row left from before binds nothing either.
      await db.insert(orgAppSettings).values({
        organizationId: acme,
        appRowId: "app-treg",
        monthlyCostCapMicros: 1,
        unlimited: false,
        updatedAt: AT,
        updatedBy: owner,
      });
      for (const appRowId of ["app-treg", "app-treg", "app-chef"]) {
        await UsageRepository.record(
          event({
            organizationId: acme,
            appRowId,
            userId: owner,
            at: AT,
            costMicros: 1,
          }),
        );
      }
      expect([
        ...(await UsageRepository.pausedApps(
          acme,
          ["app-treg", "app-chef"],
          AT,
        )),
      ]).toEqual(["app-chef"]);
      const summary = await UsageRepository.summarize({
        organizationId: acme,
        month: "2026-10",
        now: AT,
      });
      const treg = summary.byApp.find((row) => row.appRowId === "app-treg");
      expect(treg).toMatchObject({
        calls: 2,
        callable: true,
        metered: false,
        monthlyCostCapMicros: null,
        effectiveMonthlyCostCapMicros: null,
        costCapSource: null,
        paused: false,
      });
      expect(
        summary.byApp.find((row) => row.appRowId === "app-chef"),
      ).toMatchObject({
        metered: true,
        effectiveMonthlyCostCapMicros: 1,
        paused: true,
      });
    });

    it("reads the month's reported cost for the caps from the one monthly row", async () => {
      await UsageRepository.record(
        event({ organizationId: acme, at: AT, costMicros: 1_250 }),
      );
      await UsageRepository.record(
        event({ organizationId: acme, at: AT, userId: "", status: 500 }),
      );
      // What a body reported later adds cost, not a call.
      await UsageRepository.record(
        event({ organizationId: acme, at: AT, calls: 0, costMicros: 750 }),
      );
      await UsageRepository.record(
        event({
          organizationId: acme,
          at: new Date("2026-09-30T23:59:59.000Z"),
        }),
      );
      await UsageRepository.record(
        event({
          organizationId: acme,
          at: new Date("2026-09-30T23:59:59.000Z"),
          costMicros: 5,
        }),
      );
      await expect(
        UsageRepository.monthlyCostMicros(acme, "app-chef", "2026-10"),
      ).resolves.toBe(2_000);
      await expect(
        UsageRepository.monthlyCostMicros(acme, "app-chef", "2026-09"),
      ).resolves.toBe(5);
      await expect(
        UsageRepository.monthlyCostMicros(acme, "app-chef", "2026-08"),
      ).resolves.toBe(0);
      await expect(
        UsageRepository.monthlyCostMicros("org-other", "app-chef", "2026-10"),
      ).resolves.toBe(0);
    });

    it("pauses an app at its cap, its own or the default, on reported cost alone", async () => {
      await db.insert(apps).values({
        id: "app-free",
        organizationId: acme,
        appSlug: "free",
        name: "Free",
        description: "",
      });
      await db.insert(orgSettings).values({
        organizationId: acme,
        defaultMonthlyCostCapMicros: 10_000,
        updatedAt: AT,
        updatedBy: owner,
      });
      await db.insert(orgAppSettings).values({
        organizationId: acme,
        appRowId: "app-free",
        monthlyCostCapMicros: 50_000,
        unlimited: false,
        updatedAt: AT,
        updatedBy: owner,
      });
      for (const appRowId of ["app-chef", "app-free"]) {
        await UsageRepository.record(
          event({ organizationId: acme, appRowId, at: AT, costMicros: 10_000 }),
        );
      }
      expect([
        ...(await UsageRepository.pausedApps(
          acme,
          ["app-chef", "app-free"],
          AT,
        )),
      ]).toEqual(["app-chef"]);
      const summary = await UsageRepository.summarize({
        organizationId: acme,
        month: "2026-10",
        now: AT,
      });
      expect(summary.defaultMonthlyCostCapMicros).toBe(10_000);
      expect(
        summary.byApp.map((row) => ({
          app: row.appRowId,
          own: row.monthlyCostCapMicros,
          binds: row.effectiveMonthlyCostCapMicros,
          from: row.costCapSource,
          paused: row.paused,
        })),
      ).toEqual([
        {
          app: "app-chef",
          own: null,
          binds: 10_000,
          from: "default",
          paused: true,
        },
        {
          app: "app-free",
          own: 50_000,
          binds: 50_000,
          from: "app",
          paused: false,
        },
      ]);
    });

    it("is empty for another organization and refuses a malformed month", async () => {
      await UsageRepository.record(event({ organizationId: acme, at: AT }));
      const other = await UsageRepository.summarize({
        organizationId: "org-other",
        month: "2026-10",
      });
      expect(other).toEqual({
        month: "2026-10",
        defaultMonthlyCostCapMicros: null,
        byApp: [],

        byMember: [],
        byTarget: [],
        byModel: [],
      });
      await expect(
        UsageRepository.summarize({ organizationId: acme, month: "2026-13" }),
      ).rejects.toThrow("not a month");
    });
  });

  describe("retention", () => {
    it("deletes daily rows past 13 months and monthly rows past 25", async () => {
      const now = new Date("2026-10-23T03:00:00Z");
      // With a cost, so each month has its row too.
      const at = (iso: string) => ({ at: new Date(iso), costMicros: 10 });
      await UsageRepository.record(event(at("2025-08-31T23:59:59Z")));
      await UsageRepository.record(event(at("2025-09-01T00:00:00Z")));
      await UsageRepository.record(event(at("2024-08-31T23:59:59Z")));
      await UsageRepository.record(event(at("2024-09-01T00:00:00Z")));
      await UsageRepository.record(event({ at: now, costMicros: 10 }));

      expect(await UsageRepository.deleteOlderThan(now)).toEqual({
        daily: 3,
        monthly: 1,
        done: true,
      });
      expect(
        (await db.select({ day: usageDaily.day }).from(usageDaily)).map(
          (row) => row.day,
        ),
      ).toEqual(["2025-09-01", "2026-10-23"]);
      expect(
        (await db.select({ month: usageMonthly.month }).from(usageMonthly)).map(
          (row) => row.month,
        ),
      ).toEqual(["2024-09", "2025-08", "2025-09", "2026-10"]);
      expect(await UsageRepository.deleteOlderThan(now)).toEqual({
        daily: 0,
        monthly: 0,
        done: true,
      });
    });

    it("deletes in batches of a thousand rows and picks up where it stopped", async () => {
      const now = new Date("2026-10-23T03:00:00Z");
      // A month's worth of daily rows past the retention, and one live row.
      const expired = Array.from({ length: 2_100 }, (_, index) => ({
        organizationId: `org-${index % 70}`,
        appRowId: `app-${index % 3}`,
        userId: `user-${index}`,
        kind: "ai",
        target: "openai",
        day: `2025-08-${String(1 + (index % 28)).padStart(2, "0")}`,
        calls: 1,
        updatedAt: now,
      }));
      for (let start = 0; start < expired.length; start += 100) {
        await db.insert(usageDaily).values(expired.slice(start, start + 100));
      }
      await UsageRepository.record(event({ at: now, costMicros: 10 }));
      await UsageRepository.record(
        event({ at: new Date("2024-08-15T00:00:00Z"), costMicros: 10 }),
      );

      // One statement per table: a thousand daily rows, the one monthly row.
      expect(await UsageRepository.deleteOlderThan(now, 1)).toEqual({
        daily: 1_000,
        monthly: 1,
        done: false,
      });
      expect(await db.select().from(usageDaily)).toHaveLength(1_102);
      // The next run finishes the job.
      expect(await UsageRepository.deleteOlderThan(now)).toEqual({
        daily: 1_101,
        monthly: 0,
        done: true,
      });
      expect(
        (await db.select({ day: usageDaily.day }).from(usageDaily)).map(
          (row) => row.day,
        ),
      ).toEqual(["2026-10-23"]);
    });

    it("runs in the hourly maintenance, with its counts in the summary line", async () => {
      const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
      const now = new Date("2026-10-23T03:00:00Z");
      await UsageRepository.record(
        event({ at: new Date("2024-01-15T00:00:00Z"), costMicros: 10 }),
      );
      await UsageRepository.record(event({ at: now, costMicros: 10 }));
      await runMcpMaintenance({} as Cloudflare.Env, now);
      const line = log.mock.calls
        .map(([entry]) => JSON.parse(String(entry)) as Record<string, unknown>)
        .find((entry) => entry["evt"] === "mcp.maintenance");
      expect(line).toMatchObject({
        usage_daily_deleted: 1,
        usage_monthly_deleted: 1,
      });
      expect(await db.select().from(usageDaily)).toHaveLength(1);
      expect(await db.select().from(usageMonthly)).toHaveLength(1);
    });
  });
});
