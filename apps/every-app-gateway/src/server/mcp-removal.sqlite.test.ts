/** Cleanup runs with the tombstone under the same D1 batch. Triggers
 * simulate provider changes between the initial read and the cleanup. */
import { beforeEach, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import {
  apps,
  oauthClients,
  providerAppAccess,
  providerConnections,
  providers,
} from "@/db/schema";
import {
  createTestDb,
  seedMember,
  seedOrganization,
  type TestDb,
} from "@/test/sqlite-db";
import { resetGatewayProvidersForTests } from "@/server/providers";
import { providerInUse } from "@/server/repositories/mcp-provider-cleanup";
import { McpAppRepository } from "@/server/repositories/McpAppRepository";
import { AppRepository } from "@/server/repositories/AppRepository";
import {
  McpAppService,
  setMcpOAuthFetchForTests,
} from "@/server/services/McpAppService";

const testDb = vi.hoisted(() => ({ current: null as TestDb | null }));
vi.mock("@/db", async () => {
  const { testDbProxy } = await import("@/test/sqlite-db");
  return { db: testDbProxy(testDb) };
});
vi.mock("cloudflare:workers", () => ({
  env: {
    GATEWAY_URL: "https://gateway.example.com",
    APP_BASE_DOMAIN: "apps.example.com",
    BETTER_AUTH_SECRET: "test-secret-0123456789abcdefghijklmnopqrstuv",
  },
  waitUntil: () => undefined,
}));
vi.mock("@/server/toolbus/catalog-sync", () => ({
  logToolSync: () => undefined,
  syncAppTools: async () => ({ status: "empty", toolCount: 0, warnings: [] }),
}));

const url = "https://treg.example/mcp/";
const provider = "treg-mcp";
let db: TestDb;
let ctx: { orgId: string; userId: string; role: "admin" };

beforeEach(async () => {
  resetGatewayProvidersForTests();
  db = testDb.current = await createTestDb();
  const orgId = await seedOrganization(db);
  ctx = {
    orgId,
    userId: await seedMember(db, { organizationId: orgId, role: "admin" }),
    role: "admin",
  };
  setMcpOAuthFetchForTests(async (input) => {
    const issuer = "https://auth.treg.example";
    if (input.includes("oauth-protected-resource"))
      return Response.json({ resource: url, authorization_servers: [issuer] });
    if (input.includes("oauth-authorization-server"))
      return Response.json({
        issuer,
        authorization_endpoint: issuer + "/authorize",
        token_endpoint: issuer + "/token",
        code_challenge_methods_supported: ["S256"],
      });
    return new Response(null, { status: 404 });
  });
});

async function connected() {
  const { rowId } = await McpAppService.add(
    ctx,
    {
      url,
      auth: { kind: "oauth", clientId: "pasted", clientSecret: "secret" },
    },
    null,
  );
  const grant = {
    organizationId: ctx.orgId,
    providerId: provider,
    appRowId: rowId,
    userId: ctx.userId,
    scopes: '["mcp"]',
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  await db.insert(providerConnections).values({
    ...grant,
    id: "conn",
    accessTokenEnc: "sealed",
    status: "active",
  });
  await db.insert(providerAppAccess).values(grant);
  return rowId;
}

// Older CLI removals could leave the provider, client and grants behind.
it("replaces a client and clears its old grants atomically even with the same provider spec", async () => {
  const id = await connected();
  await db.update(apps).set({ status: "deleted" }).where(eq(apps.id, id));
  const add = () =>
    McpAppService.add(
      ctx,
      {
        url,
        auth: {
          kind: "oauth",
          clientId: "replacement",
          clientSecret: "new-secret",
        },
      },
      null,
    );
  await db.run(
    sql`CREATE TRIGGER reject_client BEFORE UPDATE ON oauth_clients BEGIN SELECT RAISE(ABORT,'client failed'); END`,
  );
  await expect(add()).rejects.toThrow();
  expect((await db.select().from(apps))[0]?.status).toBe("deleted");
  expect(await db.select().from(providerConnections)).toHaveLength(1);
  expect(await db.select().from(providerAppAccess)).toHaveLength(1);
  expect((await db.select().from(oauthClients))[0]?.clientId).toBe("pasted");
  await db.run(sql`DROP TRIGGER reject_client`);
  await expect(add()).resolves.toMatchObject({ rowId: id });
  expect((await db.select().from(oauthClients))[0]?.clientId).toBe(
    "replacement",
  );
  expect(await db.select().from(providerConnections)).toEqual([]);
  expect(await db.select().from(providerAppAccess)).toEqual([]);
});

it("checks for new users of a provider inside the registration batch", async () => {
  const id = await connected();
  await db.update(apps).set({ status: "deleted" }).where(eq(apps.id, id));
  const write = McpAppRepository.writeRemoteApp;
  const spy = vi
    .spyOn(McpAppRepository, "writeRemoteApp")
    .mockImplementationOnce(async (app, credential) => {
      await db.insert(apps).values({
        id: "other",
        name: "Other",
        appSlug: "other",
        description: "",
        organizationId: ctx.orgId,
        status: "disabled",
        manifest: JSON.stringify({ capabilities: { [provider]: {} } }),
      });
      return write(app, credential);
    });
  const add = () =>
    McpAppService.add(ctx, { url, auth: { kind: "bearer" } }, null);
  try {
    await expect(add()).rejects.toMatchObject({ code: "REMOTE_MCP_INVALID" });
    expect(spy).toHaveBeenCalledOnce();
    expect(await db.select().from(providerConnections)).toHaveLength(1);
    expect(await db.select().from(oauthClients)).toHaveLength(1);
  } finally {
    spy.mockRestore();
  }
  await db.delete(apps).where(eq(apps.id, "other"));
  await expect(add()).resolves.toMatchObject({ rowId: id });
  expect(await db.select().from(oauthClients)).toEqual([]);
  expect(await db.select().from(providerConnections)).toEqual([]);
});

it("confirms only the caller's grant to this app, never another member or a token refresh", async () => {
  const id = await connected();
  const other = await seedMember(db, {
    organizationId: ctx.orgId,
    role: "admin",
    email: "other@example.com",
  });
  const [grant] = await db.select().from(providerAppAccess);
  const read = async (userId: string) =>
    (await McpAppService.get({ ...ctx, userId }, { id })).credential;
  expect(await read(other)).toMatchObject({
    connections: 1,
    connectedAt: null,
  });
  expect((await read(ctx.userId))?.connectedAt).toBe(
    grant!.updatedAt.getTime(),
  );
  await db
    .update(providerConnections)
    .set({ updatedAt: new Date(Date.now() + 10000) });
  expect((await read(ctx.userId))?.connectedAt).toBe(
    grant!.updatedAt.getTime(),
  );
});

it("removes the dedicated sealed client, connection, provider and app access together", async () => {
  const id = await connected();
  expect(await McpAppService.remove(ctx, { id })).toEqual({
    cleanup: { provider, state: "removed", settings: [], connections: 1 },
  });
  expect(await db.select().from(providerAppAccess)).toEqual([]);
  expect(await db.select().from(providerConnections)).toEqual([]);
  expect(await db.select().from(oauthClients)).toEqual([]);
  expect(await db.select().from(providers)).toEqual([]);
});

it("rolls the tombstone and credentials back together if the last write fails", async () => {
  const id = await connected();
  await db.run(
    sql`CREATE TRIGGER reject_cleanup BEFORE DELETE ON providers BEGIN SELECT RAISE(ABORT,'remove failed'); END`,
  );
  await expect(McpAppService.remove(ctx, { id })).rejects.toThrow();
  expect((await AppRepository.findById(id, ctx.orgId))?.status).toBe("active");
  expect(await db.select().from(providerAppAccess)).toHaveLength(1);
  expect(await db.select().from(providerConnections)).toHaveLength(1);
  expect(await db.select().from(oauthClients)).toHaveLength(1);
});

it("does not remove a re-added app using a stale copy of its row", async () => {
  const id = await connected();
  const before = await AppRepository.findById(id, ctx.orgId);
  await db
    .update(apps)
    .set({ updatedAt: new Date(123) })
    .where(eq(apps.id, id));
  await expect(AppRepository.tombstone(before!)).rejects.toThrow(
    /changed during removal/,
  );
  expect(await db.select().from(providerAppAccess)).toHaveLength(1);
  expect(await db.select().from(providerConnections)).toHaveLength(1);
  expect(await db.select().from(oauthClients)).toHaveLength(1);
});

it.each([
  "UPDATE providers SET updated_at = updated_at + 1",
  "UPDATE oauth_clients SET client_id = 'replacement'",
  'UPDATE apps SET manifest = \'{"remote":{"auth":{"provider":"treg-mcp"}}}\' WHERE id=\'other\'',
  "UPDATE apps SET manifest = '{\"capabilities\":{\"treg-mcp\":{}}}' WHERE id='other'",
  "UPDATE provider_app_access SET app_row_id = 'other'",
])(
  "keeps the provider and connections after a concurrent change (%s)",
  async (change) => {
    const id = await connected();
    await db.insert(apps).values({
      id: "other",
      name: "Other",
      appSlug: "other",
      description: "",
      organizationId: ctx.orgId,
      status: "disabled",
    });
    await db.run(
      sql.raw(
        "CREATE TRIGGER concurrent_change AFTER UPDATE OF status ON apps BEGIN " +
          change +
          "; END",
      ),
    );
    expect((await McpAppService.remove(ctx, { id })).cleanup).toEqual({
      provider,
      state: "retained",
      connections: 0,
      settings: [],
    });
    expect(await db.select().from(providers)).toHaveLength(1);
    expect(await db.select().from(oauthClients)).toHaveLength(1);
    expect(await db.select().from(providerConnections)).toHaveLength(1);
  },
);

it("only names the operator's setting and leaves its binding intact", async () => {
  const { rowId } = await McpAppService.add(
    ctx,
    { url, auth: { kind: "bearer" } },
    null,
  );
  await db.update(providers).set({ boundTo: "original" });
  expect((await McpAppService.remove(ctx, { id: rowId })).cleanup).toEqual({
    provider,
    state: "operator",
    settings: ["TREG_MCP_TOKEN"],
    connections: 0,
  });
  expect((await db.select().from(providers))[0]?.boundTo).toBe("original");
});

it("never advises unsetting a shared key, even in another provider's alsoNeeds", async () => {
  const { rowId } = await McpAppService.add(
    ctx,
    { url, auth: { kind: "bearer" } },
    null,
  );
  await db.update(providers).set({ boundTo: "original" });
  await db.insert(providers).values({
    id: "other",
    spec: JSON.stringify({ alsoNeeds: ["TREG_MCP_TOKEN"] }),
    addedAt: new Date(),
    updatedAt: new Date(),
  });
  expect(
    (await McpAppService.remove(ctx, { id: rowId })).cleanup,
  ).toMatchObject({ state: "retained", settings: [] });
  expect(await db.select().from(providers)).toHaveLength(2);
});

it("does not delete credentials for a regular app with the same slug", async () => {
  const id = await connected();
  await db
    .update(apps)
    .set({ tier: "service_binding", manifest: "{}" })
    .where(eq(apps.id, id));
  const app = await AppRepository.findById(id, ctx.orgId);
  expect(await AppRepository.tombstone(app!)).toBeNull();
  expect(await db.select().from(providerConnections)).toHaveLength(1);
  expect(await db.select().from(oauthClients)).toHaveLength(1);
  expect(await db.select().from(providers)).toHaveLength(1);
});

it("keeps a provider with another organization's connection even before it has a grant", async () => {
  const id = await connected();
  await db.update(providerConnections).set({ organizationId: "another-org" });
  expect((await McpAppService.remove(ctx, { id })).cleanup).toMatchObject({
    state: "retained",
    connections: 0,
  });
  expect(await providerInUse(provider, id)).toBe(true);
  expect(await db.select().from(oauthClients)).toHaveLength(1);
});

it("keeps a manually configured provider that happens to have the app's provider id", async () => {
  const id = await connected();
  await db.run(sql`UPDATE providers SET spec=json_remove(spec,'$.tags')`);
  expect((await McpAppService.remove(ctx, { id })).cleanup).toBeNull();
  expect(await db.select().from(providers)).toHaveLength(1);
  expect(await db.select().from(providerConnections)).toHaveLength(1);
});
