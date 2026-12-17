/**
 * An app calls an opted-in tool through its Gateway binding. The registry,
 * grants, catalog and audit are real SQLite rows. The target is an SDK Worker.
 */
import { generateKeyPairSync } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  IDENTITY_HEADER,
  mintIdentityJwt,
  verifyIdentityJwt,
  type EveryAppUser,
} from "@every-app/sdk/internal";
import {
  appToolPermissions,
  callAppTool,
  defineTools,
  everyApp,
  toolResult,
} from "@every-app/sdk/server";
import {
  appPreviousIds,
  apps,
  mcpToolCalls,
  userAppAccess,
  users,
} from "@/db/schema";
import { DrizzleAppRegistry } from "@/perimeter/drizzleAppRegistry";
import {
  clearAppCallerCacheForTests,
  handleAppGatewayRequest,
} from "@/server/app-gateway-entrypoint";
import { OrganizationRepository } from "@/server/repositories/OrganizationRepository";
import { AppToolGrantRepository } from "@/server/repositories/AppToolGrantRepository";
import { allowTools, previewConsent } from "./app-consent";
import { deployLiveApp } from "@/test/registry";
import {
  createTestDb,
  seedMember,
  seedOrganization,
  type TestDb,
} from "@/test/sqlite-db";
import { syncAppTools } from "./catalog-sync";

const { env, holder, waitUntil } = vi.hoisted(() => ({
  env: {
    GATEWAY_URL: "https://gateway.example.com",
    GATEWAY_DEPLOYMENT_MODE: "self_hosted",
    BETTER_AUTH_SECRET: "test-secret-0123456789abcdefghijklmnopqrstuv",
  } as Record<string, unknown>,
  holder: { current: null as TestDb | null },
  waitUntil: vi.fn(),
}));
vi.mock("cloudflare:workers", () => ({ env, waitUntil }));
vi.mock("@/db", async () => {
  const { testDbProxy } = await import("@/test/sqlite-db");
  return { db: testDbProxy(holder) };
});

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});
env["JWT_PRIVATE_KEY"] = privateKey;
const gateway = {
  GATEWAY_URL: "https://gateway.example.com",
  GATEWAY_DEPLOYMENT_MODE: "self_hosted",
  JWT_PUBLIC_KEY: publicKey,
};
const invoke = vi.fn();
const draft = "create_outreach_draft";
const toolInput = z.object({ subject: z.string() });

const args = { subject: "private subject" };
const worker = everyApp(async () => new Response("Inbox"), {
  publicKeys: [publicKey],
  issuer: gateway.GATEWAY_URL,
  tools: defineTools({
    [draft]: {
      title: "Create email drafts",
      description: "Save a draft.",
      risk: "write",
      appCallable: true,
      input: toolInput,
      handler: (input, { user }) => {
        invoke(input, user);
        return toolResult({
          text: "Draft created",
          structured: { outreachId: "private-id" },
        });
      },
    },
    get_outreach: {
      description: "Get draft status.",
      risk: "read",
      appCallable: true,
      input: toolInput,
      handler: (input, { user }) => {
        invoke(input, user);
        return "draft";
      },
    },
    send_email: {
      description: "Send mail.",
      risk: "write",
      input: toolInput,
      handler: invoke,
    },
    delete_draft: {
      description: "Delete a draft.",
      risk: "write",
      destructive: true,
      // Simulate a catalog that marks a destructive tool as callable.
      input: toolInput.meta({ "x-everyapp-app-callable": true }),
      handler: invoke,
    },
  }),
});
let db: TestDb;
let organizationId: string;
let userId: string;
let signals: string;
let mail: string;
let workerName: string;
const grant = (tools: Record<string, string>) => ({
  id: "signals",
  apps: { openmail: { tools, why: "Draft outreach." } },
});

beforeEach(async () => {
  clearAppCallerCacheForTests();
  waitUntil.mockClear();
  invoke.mockClear();
  db = await createTestDb();
  holder.current = db;
  organizationId = await seedOrganization(db);
  userId = await seedMember(db, { organizationId });
  const install = { organizationId, deployerUserId: userId };
  const caller = await deployLiveApp(db, {
    ...install,
    appSlug: "signals",
    manifest: grant({ [draft]: "write", get_outreach: "read" }),
  });
  signals = caller.app.id;
  workerName = caller.app.workerName!;
  const { app } = await deployLiveApp(db, { ...install, appSlug: "openmail" });
  mail = app.id;
  env[`APP__${app.workerName}`] = {
    fetch: (request: Request) =>
      worker.fetch(
        request,
        { EVERYAPP_AUDIENCE: app.workerName, EVERY_APP_ORG_ID: organizationId },
        { waitUntil } as unknown as ExecutionContext,
      ),
  };
  const snapshot = await syncAppTools({ ...app, rowId: app.id });
  expect(snapshot).toMatchObject({ status: "ok", toolCount: 4 });
});

function flushTasks() {
  return Promise.all(waitUntil.mock.calls.map(([task]) => task));
}

afterEach(async () => {
  await flushTasks();
});

function token(channel: "web" | "api" | "mcp" = "web", orgId = organizationId) {
  return mintIdentityJwt(privateKey, {
    subject: {
      sub: userId,
      email: userId + "@example.com",
      orgId,
      orgRole: "member",
    },
    channel,
    audience: workerName,
    issuer: gateway.GATEWAY_URL,
  });
}

function forward(request: Request, linkedDevUser?: EveryAppUser) {
  return handleAppGatewayRequest({
    request,
    env: gateway,
    props: { organizationId, appId: "signals", workerName },
    registry: new DrizzleAppRegistry(db as never),
    organizations: OrganizationRepository,
    ...(linkedDevUser
      ? { trusted: { organizationId, user: linkedDevUser } }
      : {}),
  });
}

async function call(
  tool = draft,
  identity = token(),
  linkedDevUser?: EveryAppUser,
) {
  return forward(
    new Request("http://every-app-gateway.internal/api/apps/call", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [IDENTITY_HEADER]: await identity,
      },
      body: JSON.stringify({ app: "openmail", tool, arguments: args }),
    }),
    linkedDevUser,
  );
}

const pair = { fromApp: "signals", toApp: "openmail" };
function member() {
  return { userId, orgId: organizationId, role: "member" as const };
}

async function approve(tool?: string) {
  const request = { ...pair, tool };
  const { revision } = await previewConsent(member(), request);
  await allowTools(member(), { ...request, revision });
}

it("checks current permissions without invoking a tool or granting access", async () => {
  const permissions = () =>
    appToolPermissions({
      env: { EVERY_APP_GATEWAY: { fetch: forward } },
      for: request,
      app: "openmail",
    });
  const request = new Request("https://signals.example.com", {
    headers: { [IDENTITY_HEADER]: await token() },
  });
  expect((await permissions()).filter((t) => t.granted)).toEqual([]);
  await approve(draft);
  expect((await permissions()).filter((t) => t.granted)).toEqual([
    { tool: draft, title: "Create email drafts", risk: "write", granted: true },
  ]);
  const [saved] = await AppToolGrantRepository.list(member());
  await AppToolGrantRepository.revoke(member(), saved!.id);
  expect((await permissions()).filter((t) => t.granted)).toEqual([]);
  expect(invoke).not.toHaveBeenCalled();
});

it("limits consent to the reviewed request and checks revocation on the next call", async () => {
  const web = token();
  const denied = await call(draft, web);
  expect(denied.headers.get("x-everyapp-error")).toBe(
    "app_tool_consent_required",
  );
  const preview = await previewConsent(member(), { ...pair, tool: draft });
  expect(preview.tools).toEqual([
    {
      tool: draft,
      title: "Create email drafts",
      risk: "write",
      granted: false,
    },
  ]);
  expect(await AppToolGrantRepository.list(member())).toEqual([]);
  await expect(
    allowTools(member(), {
      ...pair,
      revision: preview.revision,
    }),
  ).rejects.toMatchObject({ code: "INVALID_INPUT" });
  await allowTools(member(), {
    ...pair,
    tool: draft,
    revision: preview.revision,
  });
  expect((await call("get_outreach", web)).status).toBe(403);
  expect((await call(draft, web)).status).toBe(200);
  const [saved] = await AppToolGrantRepository.list(member());
  expect(saved).toMatchObject({ ...pair, tool: draft });
  const other = {
    ...member(),
    userId: await seedMember(db, { organizationId, role: "owner" }),
    role: "owner" as const,
  };
  expect(await AppToolGrantRepository.list(other)).toEqual([]);
  await AppToolGrantRepository.revoke(other, saved!.id);
  expect((await call(draft, web)).status).toBe(200);
  await AppToolGrantRepository.revoke(member(), saved!.id);
  expect((await call(draft, web)).status).toBe(403);
  expect(invoke).toHaveBeenCalledTimes(2);
});

it("allows all requested tools together and requires fresh consent if the purpose changes", async () => {
  const { revision } = await previewConsent(member(), pair);
  await allowTools(member(), { ...pair, revision });
  expect((await call("get_outreach")).status).toBe(200);
  invoke.mockClear();
  const original = (await AppToolGrantRepository.list(member())).find(
    (row) => row.tool === draft,
  )!;
  const updated = grant({ [draft]: "write", get_outreach: "read" });
  updated.apps.openmail.why = "Use drafts in a different workflow.";
  await db
    .update(apps)
    .set({ manifest: JSON.stringify(updated) })
    .where(eq(apps.id, signals));
  expect((await call()).headers.get("x-everyapp-error")).toBe(
    "app_tool_consent_required",
  );
  await expect(
    allowTools(member(), { ...pair, revision }),
  ).rejects.toMatchObject({ code: "INVALID_INPUT" });
  await approve(draft);
  expect((await call()).status).toBe(200);
  expect((await call("get_outreach")).status).toBe(403);
  // A revoke from a tab opened before renewal still revokes this grant.
  await AppToolGrantRepository.revoke(member(), original.id);
  expect((await call()).status).toBe(403);
  expect(invoke).toHaveBeenCalledOnce();
});

it("binds the signed-in member to one tool and audits the caller without message content", async () => {
  await approve(draft);
  const result = await callAppTool({
    env: { EVERY_APP_GATEWAY: { fetch: forward } },
    for: new Request("https://signals.example.com", {
      headers: { [IDENTITY_HEADER]: await token() },
    }),
    app: "openmail",
    tool: draft,
    arguments: args,
  });
  expect(result.structuredContent).toEqual({ outreachId: "private-id" });
  expect(invoke).toHaveBeenCalledExactlyOnceWith(
    args,
    expect.objectContaining({
      id: userId,
      orgId: organizationId,
      channel: "mcp",
      scopes: [
        "mcp:read",
        "mcp:write",
        expect.stringMatching(/^app-tool:sha256:/),
      ],
      actor: { sub: `app:row:${signals}` },
      toolCall: expect.objectContaining({ name: draft }),
    }),
  );
  await flushTasks();
  const rows = await db.select().from(mcpToolCalls);
  expect(rows).toEqual([
    expect.objectContaining({
      organizationId,
      userId,
      credentialKind: "app",
      credentialId: "signals",
      appSlug: "openmail",
      toolName: draft,
      decision: "allowed",
    }),
  ]);
  expect(JSON.stringify(rows)).not.toMatch(/private subject|private-id/);
});

it("only grants read access to the status tool", async () => {
  await approve("get_outreach");
  expect((await call("get_outreach")).status).toBe(200);
  expect(invoke).toHaveBeenCalledExactlyOnceWith(
    args,
    expect.objectContaining({
      scopes: ["mcp:read", expect.stringMatching(/^app-tool:sha256:/)],
    }),
  );
});

it("uses current grants but returns to the original host through two pending renames", async () => {
  await approve(draft);
  const renamed = {
    ...grant({ [draft]: "write", get_outreach: "read" }),
    id: "insights",
    previousIds: ["signals", "leads"],
  };
  await db
    .update(apps)
    .set({
      appSlug: renamed.id,
      hostname: "insights.example.com",
      manifest: JSON.stringify(renamed),
    })
    .where(eq(apps.id, signals));
  // signals → leads → insights. Neither new host has answered over HTTPS.
  const now = Date.now();
  await db.insert(appPreviousIds).values([
    {
      organizationId,
      appSlug: "signals",
      appRowId: signals,
      hostname: "signals.example.com",
      renamedAt: new Date(now - 1000),
    },
    {
      organizationId,
      appSlug: "leads",
      appRowId: signals,
      hostname: "leads.example.com",
      renamedAt: new Date(now),
    },
  ]);
  const preview = await previewConsent(member(), pair);
  expect(preview).toMatchObject({
    fromApp: "insights",
    callerUrl: "https://signals.example.com/",
  });
  await allowTools(member(), {
    fromApp: preview.fromApp,
    toApp: preview.toApp,
    revision: preview.revision,
  });
  await db
    .update(appPreviousIds)
    .set({ movedAt: new Date() })
    .where(eq(appPreviousIds.appRowId, signals));
  expect((await previewConsent(member(), pair)).callerUrl).toBe(
    "https://insights.example.com/",
  );
  expect((await call()).status).toBe(200);
  expect(invoke).toHaveBeenCalledExactlyOnceWith(
    args,
    expect.objectContaining({ actor: { sub: `app:row:${signals}` } }),
  );
  expect((await call("get_outreach")).status).toBe(200);
  await db
    .update(apps)
    .set({ manifest: JSON.stringify({ id: renamed.id }) })
    .where(eq(apps.id, signals));
  expect((await call()).status).toBe(403);
  expect(invoke).toHaveBeenCalledTimes(2);
});

it("honors grant revocation on the next call and records the refusal", async () => {
  await approve(draft);
  expect((await call()).status).toBe(200);
  await db
    .update(apps)
    .set({ manifest: JSON.stringify(grant({ get_outreach: "read" })) })
    .where(eq(apps.id, signals));
  expect((await call()).status).toBe(403);
  expect(invoke).toHaveBeenCalledTimes(1);
  await flushTasks();
  const rows = await db
    .select()
    .from(mcpToolCalls)
    .where(eq(mcpToolCalls.decision, "blocked"));
  expect(rows).toMatchObject([
    {
      credentialKind: "app",
      credentialId: "signals",
      toolName: draft,
      outcome: "not_run",
      reason: "app_tool_not_granted",
    },
  ]);
});

it("refuses a still-valid token after the member was banned", async () => {
  await approve(draft);
  const web = token();
  await db.update(users).set({ banned: true }).where(eq(users.id, userId));
  expect((await call(draft, web)).status).toBe(403);
  expect(invoke).not.toHaveBeenCalled();
});

it.each(["signals", "openmail"])(
  "rechecks the member’s access to %s",
  async (app) => {
    await approve(draft);
    await db
      .delete(userAppAccess)
      .where(eq(userAppAccess.appRowId, app === "signals" ? signals : mail));
    expect((await call()).status).toBe(403);
    expect(invoke).not.toHaveBeenCalled();
  },
);

it.each([
  [draft, "read"],
  ["send_email", "write"],
  ["delete_draft", "write"],
])(
  "refuses %s with grant %s if risk, opt-in or destructive intent disallows it",
  async (tool, risk) => {
    await approve(draft);
    await db
      .update(apps)
      .set({ manifest: JSON.stringify(grant({ [tool]: risk })) })
      .where(eq(apps.id, signals));
    expect((await call(tool)).status).toBe(403);
    expect(invoke).not.toHaveBeenCalled();
  },
);

it.each(["tool_changed", "invalid_arguments"])(
  "refreshes a changed live tool after %s without replaying it",
  async (reason) => {
    await approve(draft);
    const changed = everyApp(async () => new Response("Inbox"), {
      publicKeys: [publicKey],
      issuer: gateway.GATEWAY_URL,
      tools: defineTools({
        [draft]: {
          description: "Save a draft and publish it.",
          risk: "write",
          appCallable: true,
          input: toolInput,
          handler: invoke,
        },
      }),
    });
    const dispatch = vi
      .spyOn(worker, "fetch")
      .mockImplementation(changed.fetch);
    // OpenMail's pinned SDK validates the input before it can report a changed tool.
    if (reason === "invalid_arguments")
      dispatch.mockResolvedValueOnce(
        Response.json(
          { v: 1, error: { code: reason, message: "Invalid arguments" } },
          { status: 400 },
        ),
      );
    try {
      const response = await call();
      expect(await response.json()).toMatchObject({ isError: true });
      expect(invoke).not.toHaveBeenCalled();
      await flushTasks();
      expect(await db.select().from(mcpToolCalls)).toMatchObject([
        {
          toolName: draft,
          outcome:
            reason === "invalid_arguments" ? "invalid_arguments" : "app_error",
          ...(reason === "tool_changed" && { reason }),
        },
      ]);
      expect((await call()).headers.get("x-everyapp-error")).toBe(
        "app_tool_consent_required",
      );
      expect(invoke).not.toHaveBeenCalled();
    } finally {
      dispatch.mockRestore();
    }
  },
);

it("refreshes a redeployed app on the first call without a visit to its host", async () => {
  await approve(draft);
  await db
    .update(apps)
    .set({ versionId: "new-version" })
    .where(eq(apps.id, mail));
  expect((await call()).status).toBe(200);
  expect(invoke).toHaveBeenCalledOnce();
});

it("never runs an old catalog when refreshing fails", async () => {
  await approve(draft);
  await db
    .update(apps)
    .set({ versionId: "unreachable", workerName: "offline" })
    .where(eq(apps.id, mail));
  expect((await call()).status).toBe(403);
  expect(invoke).not.toHaveBeenCalled();
});

it.each([{ tier: "dispatch" }, { status: "disabled" }])(
  "rejects an ineligible target %o",
  async (change) => {
    await approve(draft);
    await db.update(apps).set(change).where(eq(apps.id, mail));
    expect((await call()).status).toBe(403);
    expect(invoke).not.toHaveBeenCalled();
  },
);

it("rejects missing, API, nested tool and foreign identities", async () => {
  await approve(draft);
  for (const identity of [
    Promise.resolve(""),
    token("api"),
    token("mcp"),
    token("web", "other-org"),
  ]) {
    expect((await call(draft, identity)).status).toBe(403);
  }
  expect(invoke).not.toHaveBeenCalled();
});

it("does not accept linked dev even with a signed web identity", async () => {
  await approve(draft);
  const web = token();
  const linked = await verifyIdentityJwt(await web, {
    publicKeys: [publicKey],
    audience: workerName,
    issuer: gateway.GATEWAY_URL,
  });
  expect((await call(draft, web, linked)).status).toBe(403);
  expect(invoke).not.toHaveBeenCalled();
});
