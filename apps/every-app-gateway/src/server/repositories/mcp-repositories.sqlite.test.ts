/**
 * The MCP repositories against a migrated SQLite database: the audit prune's
 * bounded batches, how often a connection's last use is written, what
 * superseding a connection retires, and that a sync which finds an app's
 * tools unchanged leaves their rows alone.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TestDb } from "@/test/sqlite-db";

const testDb = vi.hoisted(() => ({ current: null as TestDb | null }));

vi.mock("cloudflare:workers", () => ({ env: {} }));
vi.mock("@/db", async () => {
  const { testDbProxy } = await import("@/test/sqlite-db");
  const schema = await import("@/db/schema");
  return { db: testDbProxy(testDb), schema };
});

import { asc, sql } from "drizzle-orm";
import type { ToolBusTool } from "@every-app/toolbus";
import type { RemoteToolRecord } from "@every-app/toolbus/remote";
import {
  appToolCatalogs,
  appTools,
  apps,
  mcpConnections,
  mcpToolCalls,
  members,
  remoteMcpTools,
} from "@/db/schema";
import { createTestDb, seedMember, seedOrganization } from "@/test/sqlite-db";
import { AppToolRepository } from "./AppToolRepository";
import { McpConnectionRepository } from "./McpConnectionRepository";
import { McpToolCallRepository } from "./McpToolCallRepository";
import { RemoteMcpRepository } from "./RemoteMcpRepository";

const DAY_MS = 86_400_000;
let db: TestDb;

beforeEach(async () => {
  db = await createTestDb();
  testDb.current = db;
});

afterEach(() => {
  vi.useRealTimers();
});

describe("McpToolCallRepository.deleteRecordedBefore", () => {
  it("deletes every old row in bounded batches and keeps the rest", async () => {
    const now = Date.now();
    const row = (id: string, ageDays: number) => ({
      id,
      createdAt: new Date(now - ageDays * DAY_MS),
      organizationId: "org",
      userId: "user",
      credentialKind: "pat",
      credentialId: "pat_1",
      surface: "gateway",
      toolName: "todo_list_todos",
      decision: "allowed",
      outcome: "ok",
    });
    const old = Array.from({ length: 2_500 }, (_, i) => row(`old-${i}`, 100));
    // D1 binds at most 100 parameters; insert in small slices.
    for (let i = 0; i < old.length; i += 8) {
      await db.insert(mcpToolCalls).values(old.slice(i, i + 8));
    }
    await db.insert(mcpToolCalls).values([row("recent", 10)]);

    await expect(
      McpToolCallRepository.deleteRecordedBefore(new Date(now - 90 * DAY_MS)),
    ).resolves.toEqual({ deleted: 2_500, done: true });
    expect(await db.select({ id: mcpToolCalls.id }).from(mcpToolCalls)).toEqual(
      [{ id: "recent" }],
    );
  });
});

describe("McpConnectionRepository.touchLastUsed", () => {
  it("writes a use at most every ten minutes", async () => {
    const organizationId = await seedOrganization(db, "acme");
    const userId = await seedMember(db, { organizationId });
    await McpConnectionRepository.create({
      id: "mcpc_1",
      userId,
      organizationId,
      clientId: "client",
      clientName: "Claude",
      clientDomain: null,
      redirectUri: "http://localhost:1/cb",
      redirectHost: "localhost",
      appScope: "all",
      appRowIds: [],
      access: "write",
      createdAt: new Date(),
    });
    const lastUsed = async () =>
      (await db.select().from(mcpConnections))[0]!.lastUsedAt?.getTime();

    const t0 = Date.now();
    await McpConnectionRepository.touchLastUsed("mcpc_1", new Date(t0));
    expect(await lastUsed()).toBe(t0);
    await McpConnectionRepository.touchLastUsed(
      "mcpc_1",
      new Date(t0 + 9 * 60_000),
    );
    expect(await lastUsed()).toBe(t0);
    await McpConnectionRepository.touchLastUsed(
      "mcpc_1",
      new Date(t0 + 11 * 60_000),
    );
    expect(await lastUsed()).toBe(t0 + 11 * 60_000);
  });
});

describe("McpConnectionRepository.supersedeEarlier", () => {
  it("two orgs, two connections for the same client", async () => {
    const orgA = await seedOrganization(db, "org-a");
    const orgB = await seedOrganization(db, "org-b");
    const userId = await seedMember(db, { organizationId: orgA });
    await db.insert(members).values({
      id: "member-b",
      organizationId: orgB,
      userId,
      role: "member",
      createdAt: new Date(),
    });
    const t0 = Date.now();
    const connect = (id: string, organizationId: string, at: number) =>
      McpConnectionRepository.create({
        id,
        userId,
        organizationId,
        clientId: "https://claude.ai/oauth/claude-code-client-metadata",
        clientName: "Claude Code",
        clientDomain: "claude.ai",
        redirectUri: "http://localhost:1/callback",
        redirectHost: "localhost",
        appScope: "all",
        appRowIds: [],
        access: "write",
        createdAt: new Date(at),
      });
    await connect("mcpc_a1", orgA, t0);
    await connect("mcpc_b1", orgB, t0 + 1);
    await connect("mcpc_a2", orgA, t0 + 2);

    // Connecting the same client in org A again retires org A's earlier
    // connection and never org B's, though B's was made in between.
    await expect(
      McpConnectionRepository.supersedeEarlier(
        {
          userId,
          organizationId: orgA,
          clientId: "https://claude.ai/oauth/claude-code-client-metadata",
          createdAt: new Date(t0 + 2),
        },
        () => true,
      ),
    ).resolves.toEqual([expect.objectContaining({ id: "mcpc_a1" })]);
    const rows = await db
      .select({
        id: mcpConnections.id,
        revokedReason: mcpConnections.revokedReason,
      })
      .from(mcpConnections)
      .orderBy(mcpConnections.createdAt);
    expect(rows).toEqual([
      { id: "mcpc_a1", revokedReason: "superseded" },
      { id: "mcpc_b1", revokedReason: null },
      { id: "mcpc_a2", revokedReason: null },
    ]);
  });
});

/** An app row to hang a catalog on; its id. */
async function seedApp(): Promise<{
  appRowId: string;
  organizationId: string;
}> {
  const organizationId = await seedOrganization(db);
  const appRowId = `app-${organizationId}`;
  await db.insert(apps).values({
    id: appRowId,
    organizationId,
    appSlug: "todo",
    name: "Todo",
    description: "Todos",
  });
  return { appRowId, organizationId };
}

/** Counts every row written to `table` from now on: inserts and deletes. */
async function countWrites(table: string): Promise<() => Promise<number>> {
  await db.run(sql.raw("CREATE TABLE writes (n INTEGER)"));
  for (const event of ["INSERT", "DELETE", "UPDATE"]) {
    await db.run(
      sql.raw(
        `CREATE TRIGGER ${table}_${event.toLowerCase()} AFTER ${event} ON ${table} BEGIN INSERT INTO writes VALUES (1); END`,
      ),
    );
  }
  return async () => {
    const [row] = await db.all<{ n: number }>(
      sql.raw("SELECT count(*) AS n FROM writes"),
    );
    return Number(row!.n);
  };
}

describe("AppToolRepository.replace", () => {
  const tool = (name: string, description = `${name} things`): ToolBusTool => ({
    name,
    description,
    risk: "read",
    inputSchema: { type: "object", properties: {} },
  });
  const snapshot = (
    app: { appRowId: string; organizationId: string },
    tools: ToolBusTool[],
    overrides: { versionId?: string; catalogHash?: string } = {},
  ) => ({
    ...app,
    versionId: overrides.versionId ?? "v1",
    status: "ok" as const,
    catalogHash: overrides.catalogHash ?? "sha256:one",
    instructions: null,
    sdkVersion: "0.4.3",
    warnings: [],
    lastError: null,
    tools,
  });

  it("writes the tools only when they changed, and the catalog row every time", async () => {
    const app = await seedApp();
    const writes = await countWrites("app_tools");

    await AppToolRepository.replace(snapshot(app, [tool("list"), tool("get")]));
    expect(await writes()).toBe(2);

    // The same tools from a newer version: only the catalog row moves.
    await AppToolRepository.replace(
      snapshot(app, [tool("get"), tool("list")], { versionId: "v2" }),
    );
    expect(await writes()).toBe(2);
    expect(
      await db
        .select({ versionId: appToolCatalogs.versionId })
        .from(appToolCatalogs),
    ).toEqual([{ versionId: "v2" }]);

    // A description changed under the same hash (the app's own claim):
    // rewritten all the same.
    await AppToolRepository.replace(
      snapshot(app, [tool("list", "Lists todos"), tool("get")], {
        versionId: "v2",
      }),
    );
    expect(await writes()).toBe(6);
    // A new hash, the same tools otherwise: every row carries the hash.
    await AppToolRepository.replace(
      snapshot(app, [tool("list", "Lists todos"), tool("get")], {
        versionId: "v3",
        catalogHash: "sha256:two",
      }),
    );
    expect(await writes()).toBe(10);
    expect(
      await db
        .select({
          name: appTools.name,
          description: appTools.description,
          catalogHash: appTools.catalogHash,
        })
        .from(appTools)
        .orderBy(asc(appTools.name)),
    ).toEqual([
      { name: "get", description: "get things", catalogHash: "sha256:two" },
      { name: "list", description: "Lists todos", catalogHash: "sha256:two" },
    ]);
    expect(
      (await AppToolRepository.findByOrgApp(app.organizationId, "todo"))?.tools
        .map((served) => served.name)
        .sort(),
    ).toEqual(["get", "list"]);
  });
});

describe("RemoteMcpRepository.replaceTools", () => {
  const record = (
    upstreamName: string,
    problem: string | null = null,
  ): RemoteToolRecord => ({
    upstreamName,
    localName: problem ? null : upstreamName,
    title: null,
    riskHint: "read",
    risk: problem ? null : "read",
    source: problem ? null : "hint",
    listed: problem === null,
    problem,
  });
  const stored = () =>
    db
      .select({
        upstreamName: remoteMcpTools.upstreamName,
        listed: remoteMcpTools.listed,
        listedAt: remoteMcpTools.listedAt,
      })
      .from(remoteMcpTools)
      .orderBy(asc(remoteMcpTools.upstreamName));

  it("writes nothing for a listing that says what is stored", async () => {
    const { appRowId, organizationId } = await seedApp();
    const replace = (records: RemoteToolRecord[], at: number) =>
      RemoteMcpRepository.replaceTools(
        appRowId,
        organizationId,
        records,
        new Date(at),
      );

    await replace([record("search"), record("fetch")], 1_000);
    await replace([record("fetch"), record("search")], 2_000);
    expect(await stored()).toEqual([
      { upstreamName: "fetch", listed: true, listedAt: new Date(1_000) },
      { upstreamName: "search", listed: true, listedAt: new Date(1_000) },
    ]);

    // One tool can't be listed any more: the listing is stored again.
    await replace([record("search"), record("fetch", "no schema")], 3_000);
    expect(await stored()).toEqual([
      { upstreamName: "fetch", listed: false, listedAt: new Date(3_000) },
      { upstreamName: "search", listed: true, listedAt: new Date(3_000) },
    ]);
    // One is gone.
    await replace([record("search")], 4_000);
    expect(await stored()).toEqual([
      { upstreamName: "search", listed: true, listedAt: new Date(4_000) },
    ]);
  });
});
