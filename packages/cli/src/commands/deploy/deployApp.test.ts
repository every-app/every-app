/**
 * `everyapp deploy` and `delete` end to end: a fake Cloudflare
 * account behind FakeCf (real SQLite D1, Build Outputs validated with cf's
 * schema, the app's Worker built by the SDK's real everyAppWorker()). The
 * registry is the gateway's D1 there, which the CLI writes itself; the
 * deployed gateway Worker answers the live wait and activates apps it binds
 * (test/gatewayWorker.ts).
 */
import { bodyJson } from "@/test/cfBody";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { execa } from "execa";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deletionSummary, removeApp } from "@/commands/delete";
import { queryAppD1 } from "@/commands/db";
import { restoreDatabase } from "@/commands/db/restore";
import { readOwnedResources, recordOwnedResource } from "@/lib/app/ownership";
import { DEFAULT_GATEWAY_NAMES, GATEWAY_WORKER_NAME } from "@every-app/perimeter/manifest";
import { cfD1Database } from "@/lib/cf/d1";
import { FakeCf } from "@/lib/cf/fakeCf";
import type { CfRunner } from "@/lib/cf/runner";
import { getWorkerDeployment } from "@/lib/cf/workers";
import { EveryAppError, rollbackFor } from "@/lib/errors";
import { applyGateway } from "@/lib/gateway/apply";
import { readInstall, writeInstall } from "@/lib/gateway/install";
import { reconcileGateway } from "@/lib/gateway/reconcile";
import { deleteApp as deleteFromRegistry } from "@/lib/gateway/registry";
import { mintSetupLink } from "@/lib/gateway/setup-link";
import { handleInterrupt, resetInterruptsForTests } from "@/lib/interrupt";
import { LeasePurpose, readLease } from "@/lib/gateway/lease";
import { holdLease } from "@/test/holdLease";
import { withoutCliVersion } from "@/test/version";
import { openRelease, type GatewayRelease } from "@/lib/gateway/release";
import { ensureGatewayResources } from "@/lib/gateway/resources";
import type { EveryAppCliManifest } from "@/lib/manifest";
import { CLI, thisCommand } from "@/lib/output/command";
import { createHumanSink, createNdjsonSink } from "@/lib/output/events";
import { ACCOUNT_ID, FakeCloudflare } from "@/test/fakeCloudflare";
import { buildGatewayRelease, releaseSource } from "@/test/gatewayRelease";
import { GatewayWorker } from "@/test/gatewayWorker";
import { makeTestHome } from "@/test/home";
import { loseLeaseAtCheck, OTHER_HOLDER } from "@/test/loseLease";
import { sqliteD1Script } from "@/test/sqliteD1";
import { deployApp } from "./deployApp";
import { deployDone } from "./index";

const GATEWAY_URL = "https://example.com";

const REPO = fileURLToPath(new URL("../../../../../", import.meta.url));

const TODO: EveryAppCliManifest = {
  id: "todo",
  name: "Todos",
  resources: {
    d1: ["DB"],
    kv: ["KV"],
    durableObjects: [{ name: "USER_SYNC", className: "UserSyncDO" }],
  },
};

const WITH_WORKFLOW: EveryAppCliManifest = {
  ...TODO,
  resources: {
    ...TODO.resources,
    workflows: [{ name: "RANK_CHECK", className: "RankCheckWorkflow" }],
  },
};

let account: FakeCloudflare;
let worker: GatewayWorker;
let tarball: string;
let release: GatewayRelease;
let appDir: string;
let home: string;
let events: Array<Record<string, any>>;
const otherDirs: string[] = [];

const out = () => createNdjsonSink((line) => events.push(JSON.parse(line)));
const seams = {
  sleep: async () => undefined,
  leaseWaitMs: 0,
};
/** A rebind deploys the release "this checkout builds": the one installed. */
const rebind = {
  ...seams,
  openRelease: () => openRelease(tarball),
  source: () => releaseSource(tarball),
};
/** The live wait reaches the fake gateway Worker, and never sleeps. */
const live = () => ({ fetch: worker.fetch, sleep: async () => undefined });

beforeEach(async () => {
  events = [];
  home = makeTestHome();
  vi.stubEnv("HOME", home);
  // A person's Cloudflare login, not CI's API token.
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "");
  account = new FakeCloudflare();
  worker = new GatewayWorker(account);

  // A gateway this CLI deployed at the zone's apex: each app is at
  // <app>.example.com, through the Gateway's wildcard record and route.
  // (One on a subdomain is below.) It has no owner, and no organization, yet.
  tarball = await buildGatewayRelease();
  release = await openRelease(tarball);
  const resources = await ensureGatewayResources(account.cf);
  await applyGateway({
    cf: account.cf,
    out: out(),
    reason: "deploy",
    release,
    accountId: ACCOUNT_ID,
    gatewayHost: "example.com",
    zone: { id: "zone-1", name: "example.com" },
    appBaseDomain: "example.com",
    resources,
    db: cfD1Database(account.cf, resources.d1Id),
    interactive: false,
    cliVersion: "0.3.0",
    ...seams,
  });

  appDir = fs.mkdtempSync(path.join(os.tmpdir(), "everyapp-app-"));
  fs.writeFileSync(
    path.join(appDir, "cloudflare.config.ts"),
    "export default defineConfig((ctx) => ({ worker: everyAppWorker({ manifest, entrypoint, ctx }) }));\n",
  );
  fs.mkdirSync(path.join(appDir, "drizzle", "meta"), { recursive: true });
  fs.writeFileSync(
    path.join(appDir, "drizzle", "0000_init.sql"),
    "CREATE TABLE todos (id text PRIMARY KEY, title text);",
  );
  fs.writeFileSync(
    path.join(appDir, "drizzle", "meta", "_journal.json"),
    JSON.stringify({ entries: [{ tag: "0000_init", when: 1000 }] }),
  );
  account.apps.set(appDir, TODO);
  events = [];
});

afterEach(async () => {
  await release.cleanup();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(appDir, { recursive: true, force: true });
  for (const dir of otherDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function deploy(
  manifest: EveryAppCliManifest = TODO,
  options: Partial<Parameters<typeof deployApp>[0]> = {},
) {
  account.apps.set(appDir, manifest);
  return deployApp({
    cwd: appDir,
    manifest,
    out: out(),
    createCf: () => account.cf,
    installDeps: async () => undefined,
    reconcile: rebind,
    live: live(),
    ...options,
  });
}

/** `delete`, unattended, in the fake account. */
function remove(appId: string, purge = false) {
  return removeApp({
    appId,
    out: out(),
    interactive: false,
    purge,
    createCf: () => account.cf,
    reconcile: rebind,
  });
}

const gatewayVersions = () =>
  account.workers.get("every-app-gateway")!.versions.length;

/** Another app's project directory. */
function deployOther(manifest: EveryAppCliManifest) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "everyapp-app-"));
  otherDirs.push(dir);
  fs.writeFileSync(path.join(dir, "cloudflare.config.ts"), "everyAppWorker\n");
  account.apps.set(dir, manifest);
  return deployApp({
    cwd: dir,
    manifest,
    out: out(),
    createCf: () => account.cf,
    installDeps: async () => undefined,
    reconcile: rebind,
    live: live(),
  });
}

const gatewayDatabaseId = () =>
  [...account.databases].find(([, db]) => db.name === "every-app-gateway")![0];
const registry = () => cfD1Database(account.cf, gatewayDatabaseId());

const databaseId = (name: string) =>
  [...account.databases].find(([, db]) => db.name === name)?.[0];

/** The registry's row for an app, as the gateway reads it. */
const appRow = (appId: string) =>
  account
    .database("every-app-gateway")
    .all(
      "SELECT id, organization_id, worker_name, hostname, status, version_id, deployed_by_actor FROM apps WHERE app_slug = ?",
      appId,
    )[0];

/** The install's organization, which the first deploy made. */
const organizationId = () =>
  String(account.database("every-app-gateway").all("SELECT id FROM organizations")[0]!["id"]);

describe("deploy", () => {
  it("takes a new app from registration to a live, bound Worker", async () => {
    const result = await deploy();

    expect(result).toMatchObject({
      liveUrl: "https://todo.example.com",
      workerName: "every-acme-todo",
    });
    // Its own resources, under the gateway's org-scoped names.
    const appDb = account.database("every-acme-todo");
    expect(appDb.all("SELECT name FROM d1_migrations")).toEqual([
      { name: "0000_init.sql" },
    ]);
    expect(account.namespaceId("every-acme-todo")).toBeTruthy();

    // The upload: the Worker everyAppWorker() builds, with the deploy's ids,
    // the gateway's identity key from its install row, its source maps
    // listed, and the secrets in the same version.
    const install = (await readInstall(registry()))!;
    const upload = account.deploys.find((d) => d.workerName === "every-acme-todo")!;
    expect(upload.config["env"]).toMatchObject({
      DB: { type: "d1", name: "every-acme-todo" },
      // The audience the gateway mints this Worker's identities for.
      EVERYAPP_AUDIENCE: { type: "text", value: "every-acme-todo" },
      EVERYAPP_IDENTITY_ISSUER: { type: "text", value: GATEWAY_URL },
      EVERYAPP_IDENTITY_PUBLIC_KEYS: {
        type: "text",
        value: JSON.stringify([install.jwtPublicKey]),
      },
      EVERY_APP_GATEWAY: {
        type: "worker",
        worker: "every-app-gateway",
        exportName: "AppGateway",
        props: { organizationId: organizationId(), appId: "todo", workerName: "every-acme-todo" },
      },
    });
    // The very key the gateway signs with.
    expect(install.jwtPublicKey).toBe(
      account.deploys.find((d) => d.workerName === "every-app-gateway")!.secrets!["JWT_PUBLIC_KEY"],
    );
    expect(upload.config["env"].EVERYAPP_DEV).toBeUndefined();
    expect(upload.config["manifest"].modules).toEqual({
      "assets/x.js.map": { type: "sourcemap" },
    });
    expect(upload.secrets).toEqual({
      GATEWAY_URL,
      EVERY_APP_ORG_ID: organizationId(),
    });
    // The build was tenant-neutral; the deploy installed every placeholder.
    expect(JSON.stringify(upload.config)).not.toContain("sentinel");

    // The gateway now binds it, and its first request made the app live; the
    // registry records the version (the gateway takes its agent tools from
    // it) and who deployed it.
    expect(account.gatewayBindings()).toEqual(["every-acme-todo"]);
    expect(appRow("todo")).toMatchObject({
      status: "active",
      version_id: account.workers.get("every-acme-todo")!.versions.at(-1),
      deployed_by_actor: "dev@example.com",
    });
    expect(worker.requests).toEqual(["https://todo.example.com/"]);
    // Migrations ran before the upload, the gateway was reconciled after it.
    const steps = events
      .filter((event) => event["type"] === "step" && event["status"] !== "start")
      .map((event) => event["step"]);
    expect(steps).toEqual([
      "app.connect",
      "app.deploy",
      "app.register",
      "app.resources",
      "app.install",
      "app.build",
      "app.migrations",
      "upload.verify",
      "app.upload",
      "app.prepare",
      "gateway.save",
      "upload.verify",
      "gateway.publish",
      "gateway.deploy",
      "app.bind",
      "app.finish",
      "app.live",
    ]);
    // What a person sees of it comes from these events' data. Before the
    // gateway has an owner, the app is in the organization named after the
    // Cloudflare account, and nobody has access to it yet.
    expect(events.find((event) => event["step"] === "app.register")).toMatchObject({
      data: {
        appId: "todo",
        hostname: "todo.example.com",
        existingApp: false,
        defaultAccess: false,
        organizationName: "Acme",
        firstDeploy: true,
        hasOwner: false,
      },
    });
    // A new database: nothing to restore it to.
    expect(events.find((event) => event["step"] === "app.migrations" && event["status"] === "ok")).toEqual(
      expect.objectContaining({ data: { applied: ["0000_init.sql"], fresh: true } }),
    );
    expect(events.find((event) => event["step"] === "app.live" && event["status"] === "ok")).toMatchObject({
      data: { hostname: "todo.example.com", url: "https://todo.example.com" },
    });
    const leases = account.database("every-app-gateway").all(
      "SELECT * FROM _everyapp_deploy_lease",
    );
    expect(leases).toEqual([]);
    // Nothing went to the gateway over HTTPS but the live wait's request.
    expect(account.cf.calls.some((call) => call.args.join(" ").includes("/api/"))).toBe(false);
  });

  it("pins unattended approval to the caller, tools, risk and reason even with --yes", async () => {
    const tools = { get_outreach: "read", create_outreach_draft: "write" } as const;
    const grant = { tools, why: "Manage outreach drafts." };
    const caller = { ...TODO, apps: { openmail: grant } };
    const unattended = { json: true, yes: true };
    const error = await deploy(caller, unattended).catch((cause: unknown) => cause);
    expect(error).toMatchObject({
      code: "CONFIRMATION_REQUIRED",
      authorize: true,
      data: { appId: "todo", gatewayUrl: GATEWAY_URL, appTools: caller.apps },
      message: expect.stringContaining("  App    openmail\n  Read   get_outreach\n  Write  create_outreach_draft\n  Why    Manage outreach drafts."),
    });
    if (!(error instanceof EveryAppError)) throw error;
    const approveAppTools = error.rerun?.match(/--approve-app-tools ([a-f0-9]{64})$/)?.[1];
    expect(approveAppTools).toBeDefined();
    const approved = { ...unattended, approveAppTools };
    for (const changed of [
      { ...caller, id: "another" },
      { ...caller, apps: { openmail: { ...grant, why: "Read replies." } } },
      { ...caller, apps: { openmail: { ...grant, tools: { ...tools, get_outreach: "write" as const } } } },
      { ...caller, apps: { openmail: { ...grant, tools: { ...tools, get_outreach_messages: "read" as const } } } },
    ]) {
      await expect(deploy(changed, approved)).rejects.toMatchObject({ code: "CONFIRMATION_REQUIRED" });
    }
    expect(appRow("todo")).toBeUndefined();
    expect(appRow("another")).toBeUndefined();
    await expect(deploy(caller, approved)).resolves.toMatchObject({ live: true });
  });

  it("discloses public routes and asks for app tool grants even on redeploy", async () => {
    const plain = await deploy();
    expect(plain.publicRoutes).toEqual([]);
    expect(deployDone(plain).data).toMatchObject({ publicRoutes: [] });
    events = [];

    const hooks: EveryAppCliManifest = {
      ...TODO,
      public: [{ path: "/hooks/*" }, { path: "/collect", methods: ["POST"] }],
      apps: { openmail: { tools: { get_outreach: "read" }, why: "Read outreach." } },
    };
    const confirm = vi.fn(async () => true);
    const result = await deploy(hooks, { interactive: true, yes: true, confirm });
    expect(confirm).toHaveBeenCalledExactlyOnceWith(
      "Let todo ask users for this access?",
      ["App permissions for todo on example.com", "  App   openmail", "  Read  get_outreach", "  Why   Read outreach."],
    );
    const routes = [
      { path: "/hooks/*", methods: ["GET"] },
      { path: "/collect", methods: ["POST"] },
    ];
    expect(result.publicRoutes).toEqual(routes);
    // The register step carries them, so a person sees them at the end of
    // the run, first deploy or not.
    expect(events.find((event) => event["step"] === "app.register")).toMatchObject({
      data: { appId: "todo", firstDeploy: false, publicRoutes: routes, appTools: hooks.apps },
    });
    expect(deployDone(result).data).toMatchObject({ url: "https://todo.example.com", publicRoutes: routes });
  });

  it("grants nobody once the gateway has an owner, the deployer included: owners and admins open every app", async () => {
    await deploy();
    // The owner claims the gateway: they adopt the organization todo is in,
    // and open todo through their role.
    const link = await mintSetupLink({ db: registry(), gatewayUrl: GATEWAY_URL });
    const { userId: ownerId, organizationId: claimed } = worker.claim(link.url, {
      email: "owner@example.com",
    });
    expect(claimed).toBe(organizationId());
    // The Cloudflare login's email is a verified member's.
    const db = account.database("every-app-gateway");
    db.sqlite.exec(`
      INSERT INTO users (id, name, email, email_verified, created_at, updated_at) VALUES ('dev', 'Dev', 'dev@example.com', 1, 0, 0);
      INSERT INTO members (id, organization_id, user_id, role, created_at) VALUES ('member-dev', '${claimed}', 'dev', 'member', 0);
    `);
    events = [];

    await deployOther({ id: "chef" });

    const granted = (appId: string) =>
      db
        .all(
          "SELECT user_id FROM user_app_access WHERE app_row_id = (SELECT id FROM apps WHERE app_slug = ?) ORDER BY user_id",
          appId,
        )
        .map((row) => row["user_id"]);
    expect(ownerId).toBeTruthy();
    expect(granted("todo")).toEqual([]);
    expect(granted("chef")).toEqual([]);
    expect(events.find((event) => event["step"] === "app.register")).toMatchObject({
      data: { defaultAccess: false, hasOwner: true, organizationName: "Owner" },
    });
  });

  it("removes a Gateway setting, then redeploys the Gateway as everyapp's own", async () => {
    const reconcile = (change: Partial<Parameters<typeof reconcileGateway>[0]>) =>
      reconcileGateway({
        cf: account.cf,
        out: out(),
        accountId: ACCOUNT_ID,
        databaseId: gatewayDatabaseId(),
        openRelease: () => openRelease(tarball),
        interactive: false,
        cliVersion: "0.3.0",
        force: true,
        ...seams,
        ...change,
      });
    await reconcile({ stagedSecrets: { OPENAI_API_KEY: "sk-test" } });
    expect(account.workers.get("every-app-gateway")!.secrets).toHaveProperty("OPENAI_API_KEY");

    const result = await reconcile({ unsetSecrets: ["OPENAI_API_KEY"] });

    expect(account.workers.get("every-app-gateway")!.secrets).not.toHaveProperty("OPENAI_API_KEY");
    await expect(readInstall(registry())).resolves.toMatchObject({
      liveVersionId: result.versionId,
    });
    expect(result.versionId).toBe(account.workers.get("every-app-gateway")!.versions.at(-1));
  });

  it("redeploys an app's code without touching the gateway", async () => {
    await deploy();
    const before = gatewayVersions();
    worker.requests.length = 0;

    await deploy({ ...TODO, description: "v2" });

    expect(gatewayVersions()).toBe(before);
    expect(account.workers.get("every-acme-todo")!.versions).toHaveLength(2);
    // Live already: no request needed. The new version is recorded, which
    // is how the gateway knows to take the new code's agent tools.
    expect(worker.requests).toEqual([]);
    expect(appRow("todo")).toMatchObject({
      status: "active",
      version_id: account.workers.get("every-acme-todo")!.versions[1],
    });
    expect(events.filter((event) => event["step"] === "app.live" && event["status"] === "ok")).toHaveLength(2);
  });

  it("refuses someone else's database on every attempt, not just the first", async () => {
    const foreign = account.createDatabase("every-acme-todo");
    foreign.db.sqlite.exec("CREATE TABLE theirs (v TEXT); INSERT INTO theirs VALUES ('not yours');");

    await expect(deploy()).rejects.toMatchObject({ code: "RESOURCE_NAME_TAKEN" });
    // The failed attempt left the app registered...
    expect(appRow("todo")).toMatchObject({ status: "pending" });
    // ...and running the deploy again still refuses.
    await expect(deploy()).rejects.toMatchObject({ code: "RESOURCE_NAME_TAKEN" });

    expect(foreign.db.all("SELECT v FROM theirs")).toEqual([{ v: "not yours" }]);
    expect(
      foreign.db.all("SELECT name FROM sqlite_master WHERE name = 'd1_migrations'"),
    ).toEqual([]);
    expect(account.workers.has("every-acme-todo")).toBe(false);
    expect(account.gatewayBindings()).toEqual([]);
  });

  it("refuses someone else's Worker on every attempt", async () => {
    account.workers.set("every-acme-todo", {
      versions: ["theirs-1"],
      config: { name: "every-acme-todo", env: {} },
      secrets: {},
    });

    await expect(deploy()).rejects.toMatchObject({ code: "WORKER_NAME_TAKEN" });
    await expect(deploy()).rejects.toMatchObject({ code: "WORKER_NAME_TAKEN" });

    expect(account.workers.get("every-acme-todo")!.versions).toEqual(["theirs-1"]);
    expect([...account.databases.values()].map((db) => db.name)).toEqual([
      "every-app-gateway",
    ]);
  });

  it("finds a database it created but couldn't record", async () => {
    // The create went through; recording its id didn't.
    await recordOwnedResource(registry(), "every-acme-todo", {
      kind: "d1",
      binding: "DB",
      name: "every-acme-todo",
      resourceId: null,
    });
    const created = account.createDatabase("every-acme-todo");

    await deploy();

    const upload = account.deploys.find((d) => d.workerName === "every-acme-todo")!;
    expect(upload.config["env"].DB.id).toBe(created.uuid);
  });

  it("names app notes' ARCHIVE database so app notes-archive's is never its own", async () => {
    await deployOther({ id: "notes-archive", resources: { d1: ["DB"] } });
    account
      .database("every-acme-notes-archive")
      .sqlite.exec("CREATE TABLE secrets (v TEXT); INSERT INTO secrets VALUES ('notes-archive data');");
    const notes: EveryAppCliManifest = { id: "notes", resources: { d1: ["DB"] } };
    await deployOther(notes);

    // A normal redeploy that adds a binding.
    await deployOther({ ...notes, resources: { d1: ["DB", "ARCHIVE"] } });

    const archive = account.workers.get("every-acme-notes")!.config["env"].ARCHIVE;
    expect(archive).toMatchObject({ name: "every-acme-notes--archive" });
    expect(archive.id).not.toBe(databaseId("every-acme-notes-archive"));

    await remove("notes", true);
    expect([...account.databases.values()].map((db) => db.name).sort()).toEqual([
      "every-acme-notes-archive",
      "every-app-gateway",
    ]);
    expect(account.database("every-acme-notes-archive").all("SELECT v FROM secrets")).toEqual([
      { v: "notes-archive data" },
    ]);
  });

  it("builds and checks the Worker before it migrates the database", async () => {
    account.editBuild = (config) => {
      config["env"].EXTRA = { type: "hyperdrive", id: "h-1" };
    };

    await expect(deploy()).rejects.toMatchObject({ code: "APP_POLICY" });
    expect(
      account
        .database("every-acme-todo")
        .all("SELECT name FROM sqlite_master WHERE name = 'd1_migrations'"),
    ).toEqual([]);
    expect(account.workers.has("every-acme-todo")).toBe(false);
  });

  it("stops unattended over an app Worker version it didn't record deploying, before migrating", async () => {
    await deploy();
    // Edited in the dashboard since, with a migration waiting to run.
    const worker = account.workers.get("every-acme-todo")!;
    worker.versions.push("dashboard-1");
    fs.writeFileSync(path.join(appDir, "drizzle", "0001_more.sql"), "CREATE TABLE more (id text);");
    const migrated = () => account.database("every-acme-todo").all("SELECT name FROM d1_migrations");

    // `needsTerminal` tells an agent to hand the rerun to a person, not loop on it.
    await expect(deploy()).rejects.toMatchObject({
      action: "rerun_interactive",
      rerunNote: "in a terminal",
      data: { workerName: "every-acme-todo", versionId: "dashboard-1", needsTerminal: true },
    });
    expect(migrated()).toEqual([{ name: "0000_init.sql" }]);
    expect(worker.versions.at(-1)).toBe("dashboard-1");

    // At a terminal a person is asked first; once they say yes, the
    // recorded version lets the next unattended deploy go ahead.
    await expect(
      deploy(TODO, { interactive: true, confirm: async () => false }),
    ).rejects.toMatchObject({ code: "CANCELLED" });
    expect(migrated()).toEqual([{ name: "0000_init.sql" }]);
    await deploy(TODO, { interactive: true, confirm: async () => true });
    expect(migrated()).toEqual([{ name: "0000_init.sql" }, { name: "0001_more.sql" }]);
    await expect(deploy()).resolves.toMatchObject({ workerName: "every-acme-todo" });
  });

  it("lets a retry go unattended after a deploy that uploaded but couldn't record it in the registry", async () => {
    await deploy();
    // The next deploy uploads, then D1 can't be reached to record it.
    let failed = false;
    account.cf.override(["d1", "query"], (call) => {
      if (!failed && (call.files["query.json"] ?? "").includes("UPDATE apps SET manifest")) {
        failed = true;
        return { exitCode: 1, stderr: "┌ Error\n│ fetch failed\n└\n" };
      }
      const databaseId = call.args[2]!;
      return sqliteD1Script({ [databaseId]: account.databases.get(databaseId)!.db })(call);
    });
    await expect(deploy({ ...TODO, description: "v2" })).rejects.toThrow("fetch failed");
    const uploaded = account.workers.get("every-acme-todo")!.versions.at(-1);
    expect(appRow("todo")!["version_id"]).not.toBe(uploaded);

    // The upload was recorded on the spot, so this isn't a stranger's version.
    await expect(deploy({ ...TODO, description: "v2" })).resolves.toMatchObject({
      workerName: "every-acme-todo",
    });
  });

  it("tries a Gateway upload the network drops again, and names the rerun when it keeps dropping", async () => {
    await deploy();
    // cf's own words for a dropped connection, as it fails an upload.
    const dropped = await new FakeCf()
      .on(["deploy"], { exitCode: 1, stderr: "┌ Error\n│ fetch failed Envelope Error\n└\n" })
      .run({ plane: "project", mode: "text", args: ["deploy"] })
      .catch((error: unknown) => error);
    let drops = 0;
    const flaky: CfRunner = {
      run: (call) => {
        const args = typeof call.args === "function" ? null : call.args;
        const gatewayUpload = call.cliCf && (args === null || args[0] === "deploy");
        if (gatewayUpload && drops > 0) {
          drops -= 1;
          return Promise.reject(dropped);
        }
        return account.cf.run(call);
      },
      start: (call) => account.cf.start(call),
    };
    const removeWith = (cf: CfRunner) =>
      removeApp({
        appId: "todo",
        out: out(),
        interactive: false,
        purge: true,
        createCf: () => cf,
        reconcile: rebind,
      });

    // Dropped every time (three tries): retryable, the same command again, or update.
    drops = 3;
    const failure = await removeWith(flaky).catch((error: unknown) => error);
    expect(failure).toMatchObject({
      code: "UPLOAD_NETWORK_FAILED",
      retryable: true,
      message: expect.stringContaining("The network dropped while uploading the Gateway (3 tries)\nfetch failed"),
      rerunNote: expect.stringContaining("update brings the Gateway in step"),
    });
    expect(events.filter((event) => event["type"] === "progress" && event["step"] === "gateway.deploy")).toHaveLength(2);
    expect(drops).toBe(0);

    // Dropped twice, then through: the delete finishes, the Gateway in step.
    drops = 2;
    events = [];
    await expect(removeWith(flaky)).resolves.toBeDefined();
    expect(drops).toBe(0);
    expect((await readInstall(registry()))?.liveAppWorkers).not.toContain("every-acme-todo");
  });

  it("records an upload cf finished when Ctrl+C stopped the deploy then", async () => {
    await deploy();
    let interrupted: Promise<void> | undefined;
    const exit = vi.fn();
    account.afterUpload = () => {
      account.afterUpload = null;
      // Ctrl+C as cf finishes the upload: cf is stopped before it exits.
      interrupted = handleInterrupt("SIGINT", { exit });
      return { exitCode: 130, stderr: "" };
    };
    await expect(deploy({ ...TODO, description: "v2" })).rejects.toThrow();
    await interrupted;
    expect(exit).toHaveBeenCalledWith(130);

    const uploaded = account.workers.get("every-acme-todo")!.versions.at(-1);
    const worker = (await readOwnedResources(registry(), "every-acme-todo")).find(
      (resource) => resource.kind === "worker",
    );
    expect(worker?.versionId).toBe(uploaded);
    // So the next unattended deploy knows that version was everyapp's.
    resetInterruptsForTests();
    await expect(deploy({ ...TODO, description: "v3" })).resolves.toMatchObject({
      workerName: "every-acme-todo",
    });
  });

  it("records an upload that went live though cf failed after it", async () => {
    await deploy();
    account.afterUpload = () => {
      account.afterUpload = null;
      return { exitCode: 1, stderr: "\n┌ Error\n│ A request to the Cloudflare API failed.\n└\n" };
    };
    await expect(deploy({ ...TODO, description: "v2" })).rejects.toThrow();

    const uploaded = account.workers.get("every-acme-todo")!.versions.at(-1);
    const worker = (await readOwnedResources(registry(), "every-acme-todo")).find(
      (resource) => resource.kind === "worker",
    );
    expect(worker?.versionId).toBe(uploaded);
    await expect(deploy({ ...TODO, description: "v3" })).resolves.toMatchObject({
      workerName: "every-acme-todo",
    });
  });

  it("keeps the upload when binding waits for a deploy of the gateway, and binds it next time", async () => {
    // An upgrade of the gateway, still running.
    const upgrade = await holdLease(registry(), "gateway", LeasePurpose.GatewayUpgrade);

    const held = await deploy().catch((error: Error) => error);
    expect(held).toMatchObject({ code: "LEASE_HELD", retryable: true });
    // Who holds it: the deployer when that run knew its login, and the machine.
    const machine = upgrade.holder.split(":")[0]!.split(".")[0]!;
    expect((held as Error).message).toMatch(
      new RegExp(`It's from (dev@example\\.com on )?${machine}\\. If it stopped`),
    );
    expect((held as Error).message).toContain("This app's upload is kept");
    expect((held as Error).message).not.toContain("--");
    expect(account.workers.get("every-acme-todo")!.versions).toHaveLength(1);
    await expect(readLease(registry(), "app:every-acme-todo")).resolves.toBeNull();

    await upgrade.release();
    await expect(deploy()).resolves.toMatchObject({ workerName: "every-acme-todo" });
    expect(account.gatewayBindings()).toContain("every-acme-todo");
  });

  it("stops before migrating once its lease is lost", async () => {
    loseLeaseAtCheck(account, "app:every-acme-todo", 1);

    await expect(deploy()).rejects.toMatchObject({ code: "LEASE_LOST", retryable: true });
    expect(
      account.database("every-acme-todo").all("SELECT name FROM sqlite_master WHERE name = 'd1_migrations'"),
    ).toEqual([]);
    expect(account.workers.get("every-acme-todo")).toBeUndefined();
    await expect(readLease(registry(), "app:every-acme-todo")).resolves.toMatchObject({
      holder: OTHER_HOLDER,
    });
  });

  it("stops before uploading once its lease is lost", async () => {
    loseLeaseAtCheck(account, "app:every-acme-todo", 2);

    await expect(deploy()).rejects.toMatchObject({ code: "LEASE_LOST" });
    expect(account.database("every-acme-todo").all("SELECT name FROM d1_migrations")).toEqual([
      { name: "0000_init.sql" },
    ]);
    expect(account.workers.get("every-acme-todo")).toBeUndefined();
  });

  it("refuses to drop a Durable Object class without the flag", async () => {
    await deploy();
    const withoutSync: EveryAppCliManifest = {
      ...TODO,
      resources: { d1: ["DB"], kv: ["KV"] },
    };

    await expect(deploy(withoutSync)).rejects.toMatchObject({
      code: "DURABLE_OBJECT_REMOVED",
    });
    expect(account.workers.get("every-acme-todo")!.versions).toHaveLength(1);

    await deploy(withoutSync, { allowDeleteDurableObjectData: true });
    expect(account.deploys.at(-1)!.config["exports"]).toEqual({
      UserSyncDO: { type: "durable-object", state: "deleted" },
    });
  });

  it("refuses a Workflow name another Worker runs, before migrating or uploading", async () => {
    account.workflows.set("every-acme-todo--rank-check", {
      scriptName: "billing-api",
      className: "Run",
      instances: new Map(),
    });

    await expect(deploy(WITH_WORKFLOW)).rejects.toMatchObject({
      code: "WORKFLOW_NAME_TAKEN",
    });
    expect(account.workflows.get("every-acme-todo--rank-check")!.scriptName).toBe(
      "billing-api",
    );
    expect(
      account
        .database("every-acme-todo")
        .all("SELECT name FROM sqlite_master WHERE name = 'd1_migrations'"),
    ).toEqual([]);
    expect(account.workers.has("every-acme-todo")).toBe(false);

    // Deployed without it, the app neither counts that Workflow as its own
    // nor touches it.
    await deploy();
    expect(account.workflows.get("every-acme-todo--rank-check")!.scriptName).toBe(
      "billing-api",
    );

    // Once the name is free, cf creates it for the app's Worker.
    account.workflows.delete("every-acme-todo--rank-check");
    await deploy(WITH_WORKFLOW);
    expect(account.workflows.get("every-acme-todo--rank-check")).toMatchObject({
      scriptName: "every-acme-todo",
      className: "RankCheckWorkflow",
    });
  });

  it("refuses to drop a Workflow without the flag, then deletes it once the upload is live", async () => {
    await deploy(WITH_WORKFLOW);

    await expect(deploy()).rejects.toMatchObject({ code: "WORKFLOW_REMOVED" });
    expect(account.workers.get("every-acme-todo")!.versions).toHaveLength(1);
    expect(account.workflows.has("every-acme-todo--rank-check")).toBe(true);

    await deploy(TODO, { allowDeleteWorkflows: true });
    expect(account.workflows.has("every-acme-todo--rank-check")).toBe(false);
    const calls = account.cf.calls.map((call) => call.args.slice(0, 2).join(" "));
    expect(calls.lastIndexOf("workflows delete")).toBeGreaterThan(
      calls.lastIndexOf("deploy --prebuilt"),
    );
  });

  it("stops before uploading when the account has no workers.dev subdomain", async () => {
    account.failNextDeploy = `Register a workers.dev subdomain: https://dash.cloudflare.com/${ACCOUNT_ID}/workers/onboarding`;

    const failure = await deploy().catch((error: unknown) => error);
    expect(failure).toMatchObject({ action: "register_workers_subdomain" });
    // The database was migrated first, but it was new: nothing to put back.
    expect(rollbackFor(failure)).toBeUndefined();
    // Registered and provisioned; the next run picks it up, with the same
    // database and namespace it created.
    expect(appRow("todo")).toMatchObject({ status: "pending" });
    const created = databaseId("every-acme-todo");
    await expect(deploy()).resolves.toMatchObject({ workerName: "every-acme-todo" });
    expect(
      account.deploys.find((d) => d.workerName === "every-acme-todo")!.config["env"].DB.id,
    ).toBe(created);
  });

  it("runs SQL against the app's production database", async () => {
    await deploy();
    account.database("every-acme-todo").sqlite.exec(
      "INSERT INTO todos (id, title) VALUES ('1', 'ship it')",
    );
    fs.writeFileSync(
      path.join(appDir, "everyapp.config.ts"),
      `export default ${JSON.stringify(TODO)};\n`,
    );

    await expect(
      queryAppD1({
        cwd: appDir,
        sql: "SELECT title FROM todos",
        local: false,
        out: out(),
        createCf: () => account.cf,
      }),
    ).resolves.toMatchObject([{ rows: [{ title: "ship it" }] }]);

    // A write needs a person to say yes, or --yes.
    const write = {
      cwd: appDir,
      sql: "DELETE FROM todos",
      local: false,
      out: out(),
      createCf: () => account.cf,
      interactive: false,
    };
    await expect(queryAppD1(write)).rejects.toMatchObject({ code: "CONFIRMATION_REQUIRED" });
    await expect(
      queryAppD1({ ...write, interactive: true, confirm: async () => false }),
    ).rejects.toMatchObject({ code: "CANCELLED" });
    expect(account.database("every-acme-todo").all("SELECT title FROM todos")).toHaveLength(1);
    await queryAppD1({ ...write, yes: true });
    expect(account.database("every-acme-todo").all("SELECT title FROM todos")).toEqual([]);

    // The SQL's own error, said as such.
    await expect(
      queryAppD1({ ...write, sql: "SELECT * FROM todo" }),
    ).rejects.toMatchObject({
      code: "QUERY_FAILED",
      message: "Query failed: no such table: todo\nSQLITE_ERROR from the production database.",
    });
  });

  it("saves a restore point when a redeploy migrates the database, and db restore puts it back", async () => {
    await deploy();
    fs.writeFileSync(
      path.join(appDir, "drizzle", "0001_done.sql"),
      "ALTER TABLE todos ADD done integer;",
    );
    fs.writeFileSync(
      path.join(appDir, "everyapp.config.ts"),
      `export default ${JSON.stringify(TODO)};\n`,
    );
    events = [];

    await deploy();

    expect(events.find((event) => event["step"] === "app.migrations" && event["status"] === "ok")).toMatchObject({
      data: {
        applied: ["0001_done.sql"],
        fresh: false,
        restoreCommand: `${CLI} db restore`,
        rollbackCommand: expect.stringContaining("d1 time-travel restore"),
      },
    });
    const registry = account.database("every-app-gateway");
    const [point] = registry.all("SELECT * FROM _everyapp_restore_points");
    expect(point).toMatchObject({
      target: "app:every-acme-todo",
      database_id: databaseId("every-acme-todo"),
      migrations: '["0001_done.sql"]',
      created_by: "dev@example.com",
    });

    const restore = (options: Partial<Parameters<typeof restoreDatabase>[0]> = {}) =>
      restoreDatabase({
        cwd: appDir,
        gateway: false,
        yes: false,
        json: true,
        out: out(),
        createCf: () => account.cf,
        interactive: true,
        ...options,
      });
    const asked: string[] = [];
    await restore({ confirm: async (question) => (asked.push(question), true) });

    expect(asked).toEqual([
      "Put todo's database back to before 1 migration (0001_done.sql) applied 0s ago by dev@example.com?",
    ]);
    expect(account.restores).toEqual([
      { databaseId: databaseId("every-acme-todo"), bookmark: point!["bookmark"] },
    ]);
    // Used up, and the lease freed.
    expect(registry.all("SELECT * FROM _everyapp_restore_points")).toEqual([]);
    expect(registry.all("SELECT * FROM _everyapp_deploy_lease")).toEqual([]);
    await expect(restore({ yes: true })).rejects.toMatchObject({ code: "NO_RESTORE_POINT" });
    // The Gateway was installed into an empty database: nothing to go back to.
    await expect(restore({ gateway: true, yes: true })).rejects.toMatchObject({
      code: "NO_RESTORE_POINT",
      message: expect.stringMatching(/^No restore point for the Gateway's database\n/),
    });
  });

  it("says how to restore the database when the upload fails after a migration", async () => {
    await deploy();
    fs.writeFileSync(
      path.join(appDir, "drizzle", "0001_done.sql"),
      "ALTER TABLE todos ADD done integer;",
    );
    account.failNextDeploy = "an internal error occurred [code: 10013]";

    const failure = await deploy().catch((error: unknown) => error);

    expect(rollbackFor(failure)).toEqual({
      restoreCommand: `${CLI} db restore`,
      rollbackCommand: expect.stringContaining("d1 time-travel restore"),
    });
  });

  it("goes live behind Cloudflare Access right after a short settle, without waiting on the Gateway's cron", async () => {
    worker.accessInFront.add("todo.example.com");
    const sleeps: number[] = [];

    await expect(
      deploy(TODO, {
        live: {
          fetch: worker.fetch,
          sleep: async (ms) => {
            sleeps.push(ms);
          },
        },
      }),
    ).resolves.toMatchObject({ live: true, liveUrl: "https://todo.example.com" });

    expect(account.gatewayBindings()).toEqual(["every-acme-todo"]);
    expect(appRow("todo")).toMatchObject({ status: "active" });
    expect(worker.requests.filter((url) => url.startsWith("https://todo.example.com/"))).toHaveLength(1);
    expect(sleeps).toEqual([5_000]);
    expect(events.filter((event) => event["type"] === "warning" && event["step"] === "app.live")).toEqual([]);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "progress",
        step: "app.live",
        message: "Waiting for todo to go live",
        data: expect.objectContaining({ answered: true, access: true }),
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({ step: "app.live", status: "ok", data: expect.objectContaining({ waited: true }) }),
    );
  });

  it("behind Cloudflare Access, skips the settle pause when the Gateway already bound the app", async () => {
    worker.accessInFront.add("todo.example.com");
    // First deploy bound the Gateway without waiting (left the row `binding`).
    await expect(deploy(TODO, { waitForLive: false })).resolves.toMatchObject({ live: false });
    expect(appRow("todo")).toMatchObject({ status: "binding" });

    // Second deploy skips rebind and marks active immediately once Access answers.
    const sleeps: number[] = [];
    events = [];
    await expect(
      deploy(TODO, {
        live: {
          fetch: worker.fetch,
          sleep: async (ms) => {
            sleeps.push(ms);
          },
        },
      }),
    ).resolves.toMatchObject({ live: true, liveUrl: "https://todo.example.com" });
    expect(appRow("todo")).toMatchObject({ status: "active" });
    expect(sleeps).toEqual([]);
  });

  it("fails with APP_NOT_BOUND instead of marking active behind Access if the Gateway skipped binding the app Worker", async () => {
    worker.accessInFront.add("todo.example.com");

    await expect(
      deploy(TODO, {
        reconcile: {
          openRelease: async () => {
            // Simulate the app Worker disappearing before the Gateway reconciles bindings.
            account.workers.delete("every-acme-todo");
            return openRelease(tarball);
          },
          source: async () => releaseSource(tarball),
        },
        live: { fetch: worker.fetch, sleep: async () => undefined },
      }),
    ).rejects.toMatchObject({
      code: "APP_NOT_BOUND",
      retryable: true,
    });
    expect(appRow("todo")).toMatchObject({ status: "binding" });
  });

  it("waits through a request that gets no answer and a gateway version still rolling out, with no word of certificates", async () => {
    // The wildcard's certificate not at this edge yet (a Gateway minutes old).
    worker.certificatePending.add("*.example.com");
    let requests = 0;
    const rollingOut = (async (input: Parameters<typeof fetch>[0]) => {
      requests += 1;
      if (requests === 2) {
        // It answers now, but the edge still runs the gateway version
        // without the binding.
        worker.certificatePending.clear();
        return Response.json({ code: "app_deploying" }, { status: 503 });
      }
      return worker.fetch(input);
    }) as typeof fetch;

    await expect(
      deploy(TODO, { live: { fetch: rollingOut, sleep: async () => undefined } }),
    ).resolves.toMatchObject({ live: true });
    expect(requests).toBe(3);
    // One wait, said one way: the app going live.
    expect(events.filter((event) => event["type"] === "progress" && event["step"] === "app.live")).toEqual([
      expect.objectContaining({
        message: "Waiting for todo to go live",
        data: expect.objectContaining({ hostname: "todo.example.com", answered: false }),
      }),
    ]);
    expect(events).toContainEqual(
      expect.objectContaining({ step: "app.live", status: "ok", data: expect.objectContaining({ waited: true }) }),
    );
    expect(JSON.stringify(events)).not.toMatch(/certificate|CERT_PENDING|LOCAL_DNS_STALE/i);
  });

  it("fails, naming why nothing answers, when the app's address never does", async () => {
    worker.certificatePending.add("*.example.com");
    let now = 0;

    const failure = await deploy(TODO, {
      live: {
        fetch: worker.fetch,
        maxWaitMs: 30_000,
        now: () => now,
        sleep: async (ms) => {
          now += ms;
        },
      },
    }).catch((error: unknown) => error);

    expect(failure).toMatchObject({
      code: "APP_NOT_LIVE",
      retryable: true,
      message: expect.stringMatching(
        /^todo isn't live after .+: https:\/\/todo\.example\.com\/ doesn't answer \(.+\)\ntodo stays /,
      ),
      rerun: `${CLI} status`,
    });
    // Uploaded and bound all the same: it goes live once the address answers.
    expect(account.gatewayBindings()).toEqual(["every-acme-todo"]);
    expect(appRow("todo")).toMatchObject({ status: "binding" });
    expect(events.filter((event) => event["type"] === "warning" && event["step"] === "app.live")).toEqual([]);
    expect(JSON.stringify(events)).not.toMatch(/CERT_PENDING|LOCAL_DNS_STALE/);
  });

  it("records an API token as the deployer, and grants it nobody", async () => {
    vi.stubEnv("CLOUDFLARE_API_TOKEN", "token-from-ci");

    await deploy();

    expect(appRow("todo")).toMatchObject({ deployed_by_actor: `api-token:${ACCOUNT_ID}` });
  });

  it("logs in through cf's device link under --json, and waits for it, on deploy and delete", async () => {
    let approved = false;
    const logOut = () => {
      approved = false;
    };
    account.cf
      .override(["auth", "whoami"], () => ({
        stdout: JSON.stringify(
          approved
            ? { authenticated: true, email: "dev@example.com", accounts: [{ id: ACCOUNT_ID, name: "Acme" }] }
            : { authenticated: false },
        ),
      }))
      .override(["auth", "login"], () => {
        approved = true;
        return {
          stdout: "please visit:\n\n  https://dash.cloudflare.com/oauth2/device\n\nand enter the code:\n\n  ABCD-EFGH\n",
        };
      });
    const login = expect.objectContaining({
      type: "action_required",
      action: "cloudflare_login",
      data: { url: "https://dash.cloudflare.com/oauth2/device", code: "ABCD-EFGH", expiresAt: expect.any(String), waiting: true, waitingFor: "Cloudflare login" },
    });

    await expect(deploy(TODO, { json: true })).resolves.toMatchObject({ live: true });
    expect(events.filter((event) => event["type"] === "action_required")).toEqual([login]);

    logOut();
    events = [];
    await removeApp({
      appId: "todo",
      out: out(),
      json: true,
      interactive: false,
      purge: false,
      createCf: () => account.cf,
      reconcile: rebind,
    });
    expect(events.filter((event) => event["type"] === "action_required")).toEqual([login]);
    expect(appRow("todo")).toMatchObject({ status: "deleted" });
  });

  it("never changes the Gateway's code: refuses, before anything happens, when the live release can't be had again", async () => {
    // A Gateway built from a checkout whose build this machine doesn't have,
    // last updated before releases were saved in R2.
    const gatewayDb = account.database("every-app-gateway").sqlite;
    gatewayDb.exec(
      `UPDATE _everyapp_install SET release_origin = '{"kind":"checkout"}', source_tree_sha256 = NULL`,
    );
    account.emptyBucket(DEFAULT_GATEWAY_NAMES.releases);
    const versionBefore = (await getWorkerDeployment(account.cf, GATEWAY_WORKER_NAME))?.versionId;

    const refused = await deploy(TODO, { reconcile: seams }).catch((error: unknown) => error);
    expect(refused).toMatchObject({
      code: "GATEWAY_RELEASE_UNAVAILABLE",
      message: expect.stringMatching(/^The live Gateway 0\.2\.0 \(from this checkout\) can't be fetched again: /),
      rerun: `${CLI} update`,
      rerunNote: "then run this again",
    });
    expect(appRow("todo")).toBeUndefined();
    expect(account.workers.has("every-acme-todo")).toBe(false);

    // An app the Gateway already binds redeploys without it; a delete is refused before the registry changes.
    gatewayDb.exec(`UPDATE _everyapp_install SET release_origin = NULL`);
    await deploy();
    gatewayDb.exec(`UPDATE _everyapp_install SET release_origin = '{"kind":"checkout"}', source_tree_sha256 = NULL`);
    account.emptyBucket(DEFAULT_GATEWAY_NAMES.releases);
    const versionBound = (await getWorkerDeployment(account.cf, GATEWAY_WORKER_NAME))?.versionId;
    await expect(deploy(TODO, { reconcile: seams })).resolves.toMatchObject({ live: true });
    await expect(
      removeApp({ appId: "todo", out: out(), interactive: false, purge: false, createCf: () => account.cf, reconcile: seams }),
    ).rejects.toMatchObject({ code: "GATEWAY_RELEASE_UNAVAILABLE" });
    expect(appRow("todo")).toMatchObject({ status: "active" });
    expect((await getWorkerDeployment(account.cf, GATEWAY_WORKER_NAME))?.versionId).toBe(versionBound);
    expect(versionBound).not.toBe(versionBefore);
  });

  it("binds a new app from a machine without the Gateway's build: the live release comes from the account's R2", async () => {
    // Built from a checkout this machine doesn't have; setup saved the release.
    const gatewayDb = account.database("every-app-gateway").sqlite;
    gatewayDb.exec(
      `UPDATE _everyapp_install SET release_origin = '{"kind":"checkout"}', source_tree_sha256 = NULL`,
    );
    const row = () => gatewayDb.prepare("SELECT release_sha256, release_origin FROM _everyapp_install").get();
    const before = row();

    await expect(deploy(TODO, { reconcile: seams })).resolves.toMatchObject({ live: true });
    expect(events.filter((event) => event["step"] === "gateway.release").map((event) => event["message"])).toEqual([
      "Using the live Gateway 0.2.0 from its saved copy in R2",
    ]);
    // The same release is live, bound to the app; nothing was saved again.
    expect(row()).toEqual(before);
    expect(account.cf.calls.filter((call) => call.args.slice(0, 3).join(" ") === "r2 objects put")).toHaveLength(1);
  });

  it("refuses a --gateway that isn't the one in the Cloudflare account, before anything happens", async () => {
    await expect(deploy(TODO, { gateway: "https://other.example.net" })).rejects.toMatchObject({
      code: "GATEWAY_URL_MISMATCH",
    });
    await expect(deploy(TODO, { gateway: `${GATEWAY_URL}/` })).resolves.toMatchObject({
      gatewayUrl: GATEWAY_URL,
    });
  });

  it("needs the gateway's identity key in its install row", async () => {
    account.database("every-app-gateway").sqlite.exec("UPDATE _everyapp_install SET jwt_public_key = NULL");

    await expect(deploy()).rejects.toMatchObject({
      code: "IDENTITY_KEY_UNKNOWN",
      fix: expect.stringContaining("key-rotation.md"),
    });
    expect(appRow("todo")).toBeUndefined();
  });
});

describe("deploy's schema check", { timeout: 30_000 }, () => {
  const SCHEMA = `import { sqliteTable, text } from "drizzle-orm/sqlite-core";
export const todos = sqliteTable("todos", { id: text("id").primaryKey(), title: text("title") });
`;

  /**
   * Turn the fake app into a drizzle app: the starter template's
   * drizzle-kit and drizzle-orm, a schema, its config (which warns on
   * stderr, as the template's does without a local database), and the
   * migration drizzle-kit generates for that schema in place of the
   * fixture's.
   */
  async function useDrizzle(): Promise<void> {
    const template = path.join(REPO, "starter/node_modules");
    fs.mkdirSync(path.join(appDir, "node_modules"));
    for (const name of ["drizzle-kit", "drizzle-orm"]) {
      fs.symlinkSync(
        fs.realpathSync(path.join(template, name)),
        path.join(appDir, "node_modules", name),
        "junction",
      );
    }
    fs.mkdirSync(path.join(appDir, "src", "db"), { recursive: true });
    fs.writeFileSync(path.join(appDir, "src", "db", "schema.ts"), SCHEMA);
    fs.writeFileSync(
      path.join(appDir, "drizzle.config.ts"),
      `import { defineConfig } from "drizzle-kit";
console.error("WARNING: no local D1 database yet");
export default defineConfig({ dialect: "sqlite", schema: "./src/db/schema.ts", out: "./drizzle" });
`,
    );
    fs.rmSync(path.join(appDir, "drizzle"), { recursive: true });
    await execa(process.execPath, [path.join(appDir, "node_modules", "drizzle-kit", "bin.cjs"), "generate"], {
      cwd: appDir,
      stdin: "ignore",
    });
  }

  const migrationsOf = () => fs.readdirSync(path.join(appDir, "drizzle"), { recursive: true }).sort();
  const scratchLeft = () =>
    fs.existsSync(path.join(appDir, ".everyapp"))
      ? fs.readdirSync(path.join(appDir, ".everyapp")).filter((name) => name.startsWith("schema-check-"))
      : [];
  const schemaEvents = () => events.filter((event) => event["step"] === "app.schema");

  it("goes on when the migrations describe the schema", async () => {
    await useDrizzle();
    const before = migrationsOf();

    await deploy();

    expect(schemaEvents()).toEqual([
      expect.objectContaining({ type: "step", status: "start" }),
      expect.objectContaining({ type: "step", status: "ok" }),
    ]);
    expect(account.database("every-acme-todo").all("SELECT name FROM d1_migrations")).toEqual([
      { name: migrationsOf().find((file) => String(file).endsWith(".sql")) },
    ]);
    expect(migrationsOf()).toEqual(before);
    expect(scratchLeft()).toEqual([]);
  });

  it("stops before migrating or uploading when the schema changed without a migration", async () => {
    await useDrizzle();
    const before = migrationsOf();
    fs.writeFileSync(
      path.join(appDir, "src", "db", "schema.ts"),
      SCHEMA.replace('title: text("title")', 'title: text("title"), done: text("done")'),
    );

    await expect(deploy()).rejects.toMatchObject({
      code: "SCHEMA_DRIFT",
      rerun: "pnpm db:generate",
    });
    expect(
      account.database("every-acme-todo").all("SELECT name FROM sqlite_master WHERE name = 'd1_migrations'"),
    ).toEqual([]);
    expect(account.workers.get("every-acme-todo")).toBeUndefined();
    // The app's own migrations are left as they were.
    expect(migrationsOf()).toEqual(before);
    expect(scratchLeft()).toEqual([]);
  });

  it("stops when drizzle-kit can't tell, as on a renamed column it asks about", async () => {
    await useDrizzle();
    fs.writeFileSync(
      path.join(appDir, "src", "db", "schema.ts"),
      SCHEMA.replace('title: text("title")', 'name: text("name")'),
    );

    await expect(deploy()).rejects.toMatchObject({
      code: "SCHEMA_CHECK_FAILED",
      rerun: "pnpm db:generate",
      rerunNote: expect.stringContaining("in a terminal"),
    });
    expect(account.workers.get("every-acme-todo")).toBeUndefined();
    expect(scratchLeft()).toEqual([]);
  });

  it("warns and goes on when the app has no drizzle-kit", async () => {
    await deploy();

    expect(schemaEvents()).toEqual([
      expect.objectContaining({
        type: "warning",
        code: "SCHEMA_CHECK_SKIPPED",
        message: expect.stringContaining("drizzle-kit isn't installed"),
      }),
    ]);
    expect(account.database("every-acme-todo").all("SELECT name FROM d1_migrations")).toEqual([
      { name: "0000_init.sql" },
    ]);
  });

  it("says where a drizzle config elsewhere goes, when there is no drizzle.config.ts", async () => {
    await useDrizzle();
    fs.rmSync(path.join(appDir, "drizzle.config.ts"));

    await deploy();

    expect(schemaEvents()).toEqual([
      expect.objectContaining({
        type: "warning",
        code: "SCHEMA_CHECK_SKIPPED",
        message:
          "Can't check the schema against the migrations: no drizzle.config.ts\n" +
          'An app whose drizzle config lives elsewhere sets migrations.config to its path; an app that writes its SQL by hand sets migrations.engine to "d1-sql".',
      }),
    ]);
  });

  it("checks with the drizzle config migrations.config names", async () => {
    await useDrizzle();
    fs.renameSync(path.join(appDir, "drizzle.config.ts"), path.join(appDir, "drizzle", "sqlite.config.ts"));

    await deploy({ ...TODO, migrations: { engine: "drizzle", config: "drizzle/sqlite.config.ts" } });

    expect(schemaEvents()).toEqual([
      expect.objectContaining({ type: "step", status: "start" }),
      expect.objectContaining({ type: "step", status: "ok" }),
    ]);
    expect(scratchLeft()).toEqual([]);
  });
});

describe("deploy of an app without helper Workers", () => {
  /** Ids and paths that differ on every run, replaced by what they are. */
  function stable(value: unknown): unknown {
    const replacements: Array<[string, string]> = [
      [organizationId(), "<organization>"],
      [appDir, "<app>"],
      [os.tmpdir(), "<tmp>"],
    ];
    let text = withoutCliVersion(JSON.stringify(value));
    for (const [from, to] of replacements) text = text.split(from).join(to);
    text = text
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<uuid>")
      .replace(/[0-9a-f]{32}/g, "<id>")
      .replace(/-----BEGIN PUBLIC KEY-----[^"]*?-----END PUBLIC KEY-----\\\\n/g, "<public key>")
      .replace(/"every-acme-todo-version-\d+"/g, '"<version>"');
    return JSON.parse(text);
  }

  it("builds, uploads and records exactly what it did before helper Workers", async () => {
    account.cf.calls.length = 0;
    await deploy(WITH_WORKFLOW);

    const uploads = account.deploys.filter((upload) =>
      upload.workerName.startsWith("every-acme-todo"),
    );
    expect(
      stable({
        // The registry's own queries are left out: `owned` shows what they record.
        cf: account.cf.calls
          .filter((call) => call.args[0] !== "d1" || call.args[1] !== "query")
          .map((call) => call.args.join(" ")),
        uploads: uploads.map(({ workerName, config, args, secrets }) => ({
          workerName,
          args,
          secrets: Object.keys(secrets ?? {}),
          env: config["env"],
          exports: config["exports"],
          modules: config["manifest"].modules,
        })),
        owned: await readOwnedResources(registry(), "every-acme-todo"),
        built: events.find(
          (event) => event["step"] === "app.build" && event["status"] === "ok",
        )?.["data"],
      }),
    ).toMatchInlineSnapshot(`
      {
        "built": {
          "release": false,
          "workflows": [
            "every-acme-todo--rank-check",
          ],
        },
        "cf": [
          "auth whoami",
          "d1 list --name every-app-gateway --per-page 100 --page 1",
          "dns records list -z zone-1 --name-exact todo.example.com --per-page 100",
          "workers deployments list --worker every-acme-todo --per-page 10",
          "d1 list --name every-acme-todo --per-page 100",
          "d1 create --name every-acme-todo",
          "kv namespaces list --per-page 100 --page 1",
          "kv namespaces create --title every-acme-todo",
          "build --mode production",
          "workflows get every-acme-todo--rank-check",
          "workers deployments list --worker every-acme-todo --per-page 10",
          "d1 migrations list <uuid> --dir <app>/drizzle",
          "d1 migrations apply <uuid> --dir <app>/drizzle",
          "workers deployments list --worker every-acme-todo --per-page 10",
          "deploy --prebuilt --no-provision --mode production --message everyapp <version> todo --secrets-file /fake-cf-files/secrets.json",
          "workers deployments list --worker every-acme-todo --per-page 10",
          "workers secrets list --worker every-acme-todo",
          "dns records list -z zone-1 --name-exact *.example.com --per-page 100",
          "workers deployments list --worker every-app-gateway --per-page 10",
          "workers list --per-page 100 --page 1",
          "r2 objects list --bucket-name every-app-gateway--releases --per-page 100",
          "workers deployments list --worker every-app-gateway --per-page 10",
          "deploy --prebuilt --no-provision --mode production --message everyapp <version> gateway 0.2.0 (reconcile) --force",
          "workers deployments list --worker every-app-gateway --per-page 10",
        ],
        "owned": [
          {
            "binding": "DB",
            "kind": "d1",
            "name": "every-acme-todo",
            "resourceId": "<uuid>",
            "state": null,
            "versionId": null,
          },
          {
            "binding": "KV",
            "kind": "kv",
            "name": "every-acme-todo",
            "resourceId": "<id>",
            "state": null,
            "versionId": null,
          },
          {
            "binding": "",
            "kind": "worker",
            "name": "every-acme-todo",
            "resourceId": "every-acme-todo",
            "state": null,
            "versionId": "<version>",
          },
        ],
        "uploads": [
          {
            "args": [
              "deploy",
              "--prebuilt",
              "--no-provision",
              "--mode",
              "production",
              "--message",
              "everyapp <version> todo",
              "--secrets-file",
              "/fake-cf-files/secrets.json",
            ],
            "env": {
              "CF_VERSION_METADATA": {
                "type": "version-metadata",
              },
              "DB": {
                "id": "<uuid>",
                "name": "every-acme-todo",
                "type": "d1",
              },
              "EVERYAPP_APP_ID": {
                "type": "text",
                "value": "todo",
              },
              "EVERYAPP_AUDIENCE": {
                "type": "text",
                "value": "every-acme-todo",
              },
              "EVERYAPP_IDENTITY_ISSUER": {
                "type": "text",
                "value": "https://example.com",
              },
              "EVERYAPP_IDENTITY_PUBLIC_KEYS": {
                "type": "text",
                "value": "["<public key>"]",
              },
              "EVERY_APP_GATEWAY": {
                "exportName": "AppGateway",
                "props": {
                  "appId": "todo",
                  "organizationId": "<organization>",
                  "workerName": "every-acme-todo",
                },
                "type": "worker",
                "worker": "every-app-gateway",
              },
              "EVERY_APP_ORG_ID": {
                "type": "secret",
              },
              "GATEWAY_URL": {
                "type": "secret",
              },
              "KV": {
                "id": "<id>",
                "type": "kv",
              },
              "RANK_CHECK": {
                "exportName": "RankCheckWorkflow",
                "name": "every-acme-todo--rank-check",
                "type": "workflow",
                "worker": "every-acme-todo",
              },
              "USER_SYNC": {
                "exportName": "UserSyncDO",
                "type": "durable-object",
                "worker": "every-acme-todo",
              },
            },
            "exports": {
              "RankCheckWorkflow": {
                "name": "every-acme-todo--rank-check",
                "type": "workflow",
              },
              "UserSyncDO": {
                "storage": "sqlite",
                "type": "durable-object",
              },
            },
            "modules": {
              "assets/x.js.map": {
                "type": "sourcemap",
              },
            },
            "secrets": [
              "GATEWAY_URL",
              "EVERY_APP_ORG_ID",
            ],
            "workerName": "every-acme-todo",
          },
        ],
      }
    `);
  });
});

describe("apps with helper Workers", () => {
  const SEO: EveryAppCliManifest = {
    id: "seo",
    resources: {
      d1: ["DB"],
      durableObjects: [
        { name: "CHAT", className: "ChatAgent" },
        { name: "SCRATCHPAD", className: "Scratchpad", worker: "audit" },
      ],
      workflows: [
        { name: "RANK_CHECK", className: "RankCheckWorkflow" },
        { name: "SITE_AUDIT", className: "SiteAuditWorkflow", worker: "audit" },
      ],
    },
    workers: [{ name: "audit", binding: "AUDIT_ENGINE" }],
  };
  const HELPER = "every-acme-seo--audit";

  it("uploads each helper Worker before the app's, private and named after it", async () => {
    await deploy(SEO);

    const uploads = account.deploys.filter((upload) =>
      upload.workerName.startsWith("every-acme-seo"),
    );
    expect(uploads.map((upload) => upload.workerName)).toEqual([
      HELPER,
      "every-acme-seo",
    ]);
    const [helper, app] = uploads;
    expect(helper!.args).toEqual(expect.arrayContaining(["--worker", HELPER]));
    expect(app!.args).not.toContain("--worker");
    expect(helper!.config).toMatchObject({
      workersDev: false,
      previewUrls: false,
      env: {
        DB: { type: "d1", name: "every-acme-seo" },
        EVERY_APP_GATEWAY: {
          props: { appId: "seo", workerName: "every-acme-seo" },
        },
      },
      exports: {
        Scratchpad: { type: "durable-object" },
        SiteAuditWorkflow: { type: "workflow", name: "every-acme-seo--site-audit" },
      },
    });
    // The gateway and the organization reach both:
    // a helper's gateway calls are the organization's like the app's.
    for (const upload of [helper!, app!]) {
      expect(Object.keys(upload.secrets!).sort()).toEqual([
        "EVERY_APP_ORG_ID",
        "GATEWAY_URL",
      ]);
    }
    expect(helper!.secrets!["EVERY_APP_ORG_ID"]).toBe(app!.secrets!["EVERY_APP_ORG_ID"]);
    expect(app!.config["env"]).toMatchObject({
      AUDIT_ENGINE: { type: "worker", worker: HELPER },
      SCRATCHPAD: { type: "durable-object", worker: HELPER, exportName: "Scratchpad" },
      SITE_AUDIT: { type: "workflow", worker: HELPER },
    });
    // cf made each Workflow on the Worker that defines it.
    expect(account.workflows.get("every-acme-seo--site-audit")).toMatchObject({
      scriptName: HELPER,
      className: "SiteAuditWorkflow",
    });
    expect(account.workflows.get("every-acme-seo--rank-check")).toMatchObject({
      scriptName: "every-acme-seo",
    });
    expect(events).toContainEqual(
      expect.objectContaining({
        step: "app.build",
        status: "ok",
        data: {
          release: false,
          workflows: ["every-acme-seo--rank-check", "every-acme-seo--site-audit"],
        },
      }),
    );
    // The gateway reaches only the app's Worker.
    expect(account.gatewayBindings()).toEqual(["every-acme-seo"]);
    await expect(readOwnedResources(registry(), "every-acme-seo")).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "worker",
          binding: "audit",
          name: HELPER,
          versionId: account.workers.get(HELPER)!.versions.at(-1),
        }),
        expect.objectContaining({
          kind: "worker",
          binding: "",
          name: "every-acme-seo",
          versionId: account.workers.get("every-acme-seo")!.versions.at(-1),
        }),
      ]),
    );
    expect(appRow("seo")).toMatchObject({ status: "active" });
  });

  it("redeploys unattended, replacing the versions it recorded", async () => {
    await deploy(SEO);
    await deploy(SEO);
    expect(account.workers.get(HELPER)!.versions).toHaveLength(2);
    expect(account.workers.get("every-acme-seo")!.versions).toHaveLength(2);
  });

  it("refuses a helper Worker's name that something else already has", async () => {
    account.workers.set(HELPER, {
      versions: ["someone-elses"],
      config: {},
      secrets: {},
    });
    const before = account.deploys.length;
    await expect(deploy(SEO)).rejects.toMatchObject({ code: "WORKER_NAME_TAKEN" });
    expect(account.deploys.length).toBe(before);
  });

  it("refuses a helper's Workflow name another Worker runs, before uploading", async () => {
    account.workflows.set("every-acme-seo--site-audit", {
      scriptName: "billing-api",
      className: "Run",
      instances: new Map(),
    });
    const before = account.deploys.length;
    await expect(deploy(SEO)).rejects.toMatchObject({ code: "WORKFLOW_NAME_TAKEN" });
    expect(account.deploys.length).toBe(before);
  });

  it("refuses to move a Durable Object class between Workers or drop a helper's", async () => {
    await deploy(SEO);
    const moved: EveryAppCliManifest = {
      ...SEO,
      resources: {
        ...SEO.resources,
        durableObjects: [
          { name: "CHAT", className: "ChatAgent", worker: "audit" },
          { name: "SCRATCHPAD", className: "Scratchpad", worker: "audit" },
        ],
      },
    };
    await expect(deploy(moved)).rejects.toMatchObject({ code: "DURABLE_OBJECT_MOVED" });
    const dropped: EveryAppCliManifest = {
      ...SEO,
      resources: {
        ...SEO.resources,
        durableObjects: [{ name: "CHAT", className: "ChatAgent" }],
      },
    };
    await expect(
      deploy(dropped, { allowDeleteDurableObjectData: true }),
    ).rejects.toMatchObject({ code: "HELPER_DURABLE_OBJECT_REMOVED" });
  });

  it("deletes a helper's dropped Workflow only with --allow-delete-workflows", async () => {
    await deploy(SEO);
    const withoutAudit: EveryAppCliManifest = {
      ...SEO,
      resources: {
        ...SEO.resources,
        workflows: [{ name: "RANK_CHECK", className: "RankCheckWorkflow" }],
      },
    };
    await expect(deploy(withoutAudit)).rejects.toMatchObject({ code: "WORKFLOW_REMOVED" });
    expect(account.workflows.has("every-acme-seo--site-audit")).toBe(true);

    await deploy(withoutAudit, { allowDeleteWorkflows: true });
    expect(account.workflows.has("every-acme-seo--site-audit")).toBe(false);
    expect(account.workflows.has("every-acme-seo--rank-check")).toBe(true);
  });

  it("warns that a helper Worker the manifest dropped keeps running", async () => {
    const plain: EveryAppCliManifest = { id: "seo", resources: { d1: ["DB"] } };
    await deploy({ ...plain, workers: [{ name: "audit" }] });
    await deploy(plain);
    expect(account.workers.has(HELPER)).toBe(true);
    expect(events).toContainEqual(
      expect.objectContaining({ type: "warning", code: "HELPER_WORKER_KEPT" }),
    );
  });

  it("purges the helper Workers and their Workflows with the app", async () => {
    await deploy(SEO);
    const result = await remove("seo", true);

    expect(account.workers.has("every-acme-seo")).toBe(false);
    expect(account.workers.has(HELPER)).toBe(false);
    expect([...account.workflows.keys()]).toEqual([]);
    expect(result.purged?.removed).toEqual(
      expect.arrayContaining([
        'Workflow "every-acme-seo--site-audit"',
        `Worker "${HELPER}"`,
      ]),
    );
    expect(result.purged?.kept).toEqual([]);
    await expect(readOwnedResources(registry(), "every-acme-seo")).resolves.toEqual([]);
  });
});

describe("deploy and delete with the gateway on a subdomain", () => {
  const GW = "apps.example.com";

  /** A new install: the gateway at apps.example.com in zone example.com. */
  beforeEach(async () => {
    account = new FakeCloudflare();
    worker = new GatewayWorker(account);
    const resources = await ensureGatewayResources(account.cf);
    await applyGateway({
      cf: account.cf,
      out: out(),
      reason: "deploy",
      release,
      accountId: ACCOUNT_ID,
      gatewayHost: GW,
      zone: { id: "zone-1", name: "example.com" },
      appBaseDomain: GW,
      resources,
      db: cfD1Database(account.cf, resources.d1Id),
      interactive: false,
      cliVersion: "0.3.0",
      ...seams,
    });
    account.apps.set(appDir, TODO);
    account.cf.calls.length = 0;
    events = [];
  });

  function deployHere(options: Partial<Parameters<typeof deployApp>[0]> = {}) {
    return deployApp({
      cwd: appDir,
      manifest: TODO,
      out: out(),
      createCf: () => account.cf,
      installDeps: async () => undefined,
      reconcile: rebind,
      live: live(),
      ...options,
    });
  }

  const cfCommands = () =>
    account.cf.calls.map((call) => call.args.slice(0, 3).join(" "));

  const WILDCARD = `*.${GW}`;
  const ROUTE = `*.${GW}/*`;
  const recordNames = () => account.dnsRecords.map((record) => record.name).sort();
  const NOTES: EveryAppCliManifest = { ...TODO, id: "notes", resources: { d1: ["DB"] } };
  /** Another app's project directory, deployed to this Gateway. */
  function deployNotes(options: Partial<Parameters<typeof deployApp>[0]> = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "everyapp-app-"));
    otherDirs.push(dir);
    fs.writeFileSync(path.join(dir, "cloudflare.config.ts"), "everyAppWorker\n");
    account.apps.set(dir, NOTES);
    return deployHere({ cwd: dir, manifest: NOTES, ...options });
  }
  /**
   * Make the Gateway one installed before the apps' wildcard address,
   * with todo deployed the old way: its own Custom Domain, no wildcard
   * record or route, and the install row as that CLI wrote it.
   */
  async function asBeforeWildcard(): Promise<void> {
    await deployHere();
    account.publishAsBeforeWildcard(GW, [`todo.${GW}`]);
    await writeInstall(registry(), {
      ...(await readInstall(registry()))!,
      appWildcard: false,
      liveDomains: [GW, `todo.${GW}`],
    });
    expect(account.gatewayDomains()).toEqual([GW, `todo.${GW}`]);
    expect(account.routes.size).toBe(0);
    worker.requests.length = 0;
    account.cf.calls.length = 0;
    events = [];
  }

  it("deploys a new app at <app>.<base> with no address of its own: bound, and live at once through the wildcard", async () => {
    const records = [...account.dnsRecords];
    const packs = [...account.certificatePacks];
    const versions = gatewayVersions();
    expect(recordNames()).toEqual([WILDCARD, GW]);

    const result = await deployHere();

    expect(result).toMatchObject({
      liveUrl: `https://todo.${GW}`,
      hostname: `todo.${GW}`,
      workerName: "every-acme-todo",
      live: true,
    });
    // The rebind still happens, for the service binding alone.
    expect(gatewayVersions()).toBe(versions + 1);
    expect(account.gatewayBindings()).toEqual(["every-acme-todo"]);
    expect(events.find((event) => event["step"] === "app.bind" && event["status"] === "start")).toMatchObject({
      message: "Binding APP__every-acme-todo on the Gateway...",
    });
    expect(events.find((event) => event["step"] === "app.bind" && event["status"] === "ok")).toMatchObject({
      data: { newHosts: [] },
    });
    // No Custom Domain, DNS record or certificate for the app; the one
    // record and the one route as they were.
    expect(account.gatewayDomains()).toEqual([GW]);
    expect(account.customDomains.has(`todo.${GW}`)).toBe(false);
    expect(account.dnsRecords).toEqual(records);
    expect(account.certificatePacks).toEqual(packs);
    expect([...account.routes]).toEqual([[ROUTE, "every-app-gateway"]]);
    expect(account.deploys.filter((d) => d.workerName === "every-app-gateway").at(-1)!.config["domains"]).toEqual([GW]);
    expect(appRow("todo")).toMatchObject({ status: "active" });
    await expect(readInstall(registry())).resolves.toMatchObject({
      appWildcard: true,
      liveDomains: [GW],
      liveAppWorkers: ["every-acme-todo"],
    });
    // Its name was checked before anything was created or uploaded: one
    // read of the records at it, one at the wildcard's name when the
    // Gateway binds the app, and nothing in the zone written.
    const commands = cfCommands();
    const checked = commands.indexOf("dns records list");
    expect(checked).toBeGreaterThanOrEqual(0);
    expect(checked).toBeLessThan(commands.indexOf("d1 create --name"));
    expect(checked).toBeLessThan(commands.indexOf("build --mode production"));
    expect(commands.filter((command) => command === "dns records list")).toHaveLength(2);
    expect(commands).not.toContain("dns records create");
    expect(commands.some((command) => command.startsWith("ssl "))).toBe(false);
    // One request made it live: no wait, and no word of a certificate.
    expect(worker.requests).toEqual([`https://todo.${GW}/`]);
    expect(events.filter((event) => event["type"] === "progress" && event["step"] === "app.live")).toEqual([]);
    expect(events.at(-1)).toMatchObject({ type: "step", step: "app.live", status: "ok" });
    expect(events.at(-1)!["data"]).not.toHaveProperty("waited");
    expect(JSON.stringify(events)).not.toMatch(/certificate|CERT_PENDING|LOCAL_DNS_STALE|publishing its hostname/i);
    expect(events.filter((event) => event["type"] === "warning" && event["code"] !== "SCHEMA_CHECK_SKIPPED")).toEqual([]);
  });

  describe("on a Gateway from before the apps' wildcard address", () => {
    it("redeploys an app it already publishes without moving the Gateway", async () => {
      await asBeforeWildcard();
      const versions = gatewayVersions();

      await expect(deployHere()).resolves.toMatchObject({ live: true });

      expect(gatewayVersions()).toBe(versions);
      expect(account.gatewayDomains()).toEqual([GW, `todo.${GW}`]);
      expect(account.routes.size).toBe(0);
      expect(cfCommands()).not.toContain("dns records list");
      expect(cfCommands()).not.toContain("dns records create");
    });

    it("blocks delete before removing the app or purging data", async () => {
      await asBeforeWildcard();
      const before = appRow("todo");
      await expect(remove("todo", true)).rejects.toMatchObject({ code: "GATEWAY_UPDATE_REQUIRED" });
      expect(appRow("todo")).toEqual(before);
      expect(account.gatewayDomains()).toEqual([GW, `todo.${GW}`]);
      await expect(worker.fetch(`https://todo.${GW}/`)).resolves.toMatchObject({ status: 200 });
    });

    it("requires an explicit update before registering or uploading a new app, even with --yes", async () => {
      await asBeforeWildcard();
      const uploads = account.deploys.length;
      await expect(deployNotes({ yes: true })).rejects.toMatchObject({
        code: "GATEWAY_UPDATE_REQUIRED",
        message: expect.stringContaining("Existing apps keep their URLs"),
        rerun: expect.stringContaining(`everyapp update --gateway https://${GW}`),
      });
      expect(account.deploys).toHaveLength(uploads);
      expect(appRow("notes")).toBeUndefined();
      expect(account.gatewayDomains()).toEqual([GW, `todo.${GW}`]);
      expect(account.routes.size).toBe(0);
      expect(cfCommands()).not.toContain("dns records create");
      expect(cfCommands()).not.toContain("dns records list");
      await expect(worker.fetch(`https://todo.${GW}/`)).resolves.toMatchObject({ status: 200 });
    });
  });

  it("redeploys an app's code without touching the gateway or the zone", async () => {
    await deployHere();
    const versions = gatewayVersions();
    account.cf.calls.length = 0;

    await deployHere();

    expect(gatewayVersions()).toBe(versions);
    expect(cfCommands()).not.toContain("dns records list");
    expect(worker.requests).toHaveLength(1);
  });

  it("never redeploys the gateway for a hostname it doesn't publish, outside the base", async () => {
    // A registry row from before, at a host that isn't one label below the base.
    account.database("every-app-gateway").sqlite.exec(`
      INSERT INTO organizations (id, name, slug, created_at) VALUES ('org-1', 'Acme', 'acme', 0);
      INSERT OR IGNORE INTO organization_keys (organization_id, org_key) VALUES ('org-1', 'acme');
      INSERT INTO apps (id, organization_id, app_slug, name, description, hostname, worker_name, manifest, status)
        VALUES ('row-todo', 'org-1', 'todo', 'todo', 'todo', 'todo.example.com', 'every-acme-todo', '{}', 'pending');
    `);
    await deployHere();
    expect(account.gatewayBindings()).toEqual(["every-acme-todo"]);
    expect(account.gatewayDomains()).toEqual([GW]);
    const versions = gatewayVersions();
    account.cf.calls.length = 0;
    events = [];

    await deployHere();

    // Bound already, and its host is never published: nothing to redeploy,
    // and nothing to wait for.
    expect(gatewayVersions()).toBe(versions);
    expect(cfCommands()).not.toContain("dns records list");
    expect(worker.requests).toEqual([]);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "warning",
        code: "APP_HOST_OUTSIDE_BASE",
        message: expect.stringContaining("todo.example.com isn't one label below apps.example.com"),
      }),
    );

    // Deleting it leaves a certificate for that host alone: not the gateway's.
    account.certificatePacks.push({ id: "pack-site", zoneId: "zone-1", hosts: ["todo.example.com"] });
    await remove("todo", false);
    expect(account.gatewayBindings()).toEqual([]);
    expect(account.certificatePacks.map((pack) => pack.id)).toContain("pack-site");
  });

  /** A record that answers nothing, at the name the app would have. */
  const txtAtTodo = () =>
    account.dnsRecords.push({
      zoneId: "zone-1",
      name: `todo.${GW}`,
      type: "TXT",
      content: "google-site-verification=abc",
    });
  const nameTaken = {
    code: "DNS_NAME_TAKEN",
    message: `todo.${GW} has a DNS record of its own (TXT google-site-verification=abc)\nSo the Gateway's address for its apps, ${WILDCARD}, doesn't answer that name.`,
    fix: "delete the record in Cloudflare (example.com → DNS), or give the app another id",
  };

  it("refuses a new app whose hostname has a DNS record of its own, before creating or uploading anything", async () => {
    // Not even one that answers nothing: with any record at the name, the
    // wildcard no longer answers it.
    txtAtTodo();
    const versions = gatewayVersions();

    const refused = await deployHere().catch((error: unknown) => error);

    expect(refused).toMatchObject(nameTaken);
    expect(databaseId("every-acme-todo")).toBeUndefined();
    expect(account.workers.has("every-acme-todo")).toBe(false);
    expect(account.deploys.some((d) => d.workerName === "every-acme-todo")).toBe(false);
    expect(gatewayVersions()).toBe(versions);
    expect(cfCommands()).not.toContain("build --mode production");
    expect(cfCommands()).not.toContain("dns records create");
    expect(account.dnsRecords.filter((record) => record.type === "TXT")).toHaveLength(1);
    expect(account.database("every-app-gateway").all("SELECT * FROM _everyapp_deploy_lease")).toEqual([]);

    // The person deletes the record: the same deploy goes through.
    account.dnsRecords.splice(
      account.dnsRecords.findIndex((record) => record.type === "TXT"),
      1,
    );
    await expect(deployHere()).resolves.toMatchObject({ hostname: `todo.${GW}`, live: true });
    expect(account.gatewayDomains()).toEqual([GW]);
  });

  it("refuses it again on the rerun, though the first attempt registered the app", async () => {
    txtAtTodo();
    await expect(deployHere()).rejects.toMatchObject(nameTaken);

    // A wait that gives up at once: a run that wrongly went on fails here
    // instead of waiting on a name that never answers.
    const bounded = { fetch: worker.fetch, sleep: async () => undefined, maxWaitMs: 0 };
    await expect(deployHere({ live: bounded })).rejects.toMatchObject(nameTaken);
    expect(databaseId("every-acme-todo")).toBeUndefined();
    expect(account.workers.has("every-acme-todo")).toBe(false);
    expect(account.gatewayBindings()).toEqual([]);
  });

  it("leaves the app to go live on its first visit with --no-wait, and fails when its address never answers", async () => {
    await expect(deployHere({ waitForLive: false })).resolves.toMatchObject({ live: false });
    expect(worker.requests).toEqual([]);
    expect(appRow("todo")).toMatchObject({ status: "binding" });
    const skipped = events.find((event) => event["step"] === "app.live")!;
    expect(skipped).toMatchObject({
      type: "step",
      status: "skip",
      data: { url: `https://todo.${GW}`, reason: "first-visit" },
    });

    // A redeploy of an app that's live says so, waiting or not.
    await expect(deployHere()).resolves.toMatchObject({ live: true });
    events = [];
    await expect(deployHere({ waitForLive: false })).resolves.toMatchObject({ live: true });
    expect(events.find((event) => event["step"] === "app.live")).toMatchObject({ status: "ok" });

    // Another app, when nothing answers at its name in time: an error that
    // says so, never a wait for a certificate it doesn't have.
    events = [];
    worker.certificatePending.add(WILDCARD);
    await expect(
      deployNotes({ live: { fetch: worker.fetch, sleep: async () => undefined, maxWaitMs: 0 } }),
    ).rejects.toMatchObject({
      code: "APP_NOT_LIVE",
      message: expect.stringContaining(`https://notes.${GW}/ doesn't answer (`),
    });
    expect(account.gatewayBindings()).toEqual(["every-acme-notes", "every-acme-todo"]);
    expect(JSON.stringify(events)).not.toMatch(/CERT_PENDING|LOCAL_DNS_STALE/);
  });

  it("unbinds a deleted app, and leaves the Gateway's address, record and certificate as they are", async () => {
    await deployHere();
    const records = [...account.dnsRecords];
    const packs = account.certificatePacks.map((pack) => pack.hosts);
    // The Gateway's own pack is the only one: the app never had any.
    expect(packs).toEqual([["example.com", GW, WILDCARD]]);
    account.cf.calls.length = 0;
    events = [];

    await remove("todo", false);

    expect(appRow("todo")).toMatchObject({ status: "deleted" });
    expect(account.gatewayDomains()).toEqual([GW]);
    expect(account.gatewayBindings()).toEqual([]);
    expect([...account.routes]).toEqual([[ROUTE, "every-app-gateway"]]);
    expect(account.dnsRecords).toEqual(records);
    expect(account.certificatePacks.map((pack) => pack.hosts)).toEqual(packs);
    await expect(readInstall(registry())).resolves.toMatchObject({
      appWildcard: true,
      liveDomains: [GW],
      liveAppWorkers: [],
    });
    // Nothing of a certificate is read, removed or said.
    expect(
      cfCommands().some((command) => command.startsWith("ssl ") || command === "dns records create" || command === "dns records delete"),
    ).toBe(false);
    expect(events.some((event) => event["step"] === "app.certificate" || event["code"] === "CERT_CLEANUP_FAILED")).toBe(false);
    // Its name still reaches the Gateway, which has no app there any more.
    expect(account.customDomains.get(GW)).toBe("every-app-gateway");
  });
});

describe("delete", () => {
  beforeEach(async () => {
    await deploy();
  });

  it("deletes the app and drops its binding, keeping its Worker and data", async () => {
    await remove("todo", false);

    expect(appRow("todo")).toMatchObject({ status: "deleted" });
    expect(account.gatewayBindings()).toEqual([]);
    expect(account.workers.has("every-acme-todo")).toBe(true);
    expect(account.namespaceId("every-acme-todo")).toBeTruthy();
    expect(events).toContainEqual(
      expect.objectContaining({ step: "app.delete", status: "ok", data: expect.objectContaining({ hostname: "todo.example.com" }) }),
    );
  });

  it("runs again after a delete that stopped before the gateway dropped the app", async () => {
    // The tombstone was written, then the run stopped.
    await deleteFromRegistry(registry(), "todo", { actor: "dev@example.com", email: "dev@example.com" });
    expect(account.gatewayBindings()).toEqual(["every-acme-todo"]);

    await remove("todo", false);

    expect(account.gatewayBindings()).toEqual([]);
    expect(appRow("todo")).toMatchObject({ status: "deleted" });
  });

  it("refuses an app the registry doesn't have", async () => {
    await expect(remove("nope", false)).rejects.toMatchObject({
      code: "APP_NOT_FOUND",
      message: "No app named nope on this Gateway",
      rerun: "pnpm everyapp status",
    });
  });

  /** `delete` as a person sees it: stdout and stderr, colors stripped. */
  async function removeShown(appId: string, purge = false) {
    let text = "";
    const sink = createHumanSink({ write: (chunk) => (text += chunk), writeProblem: (chunk) => (text += chunk) });
    const result = await removeApp({
      appId,
      out: sink,
      interactive: false,
      purge,
      createCf: () => account.cf,
      reconcile: rebind,
    });
    sink.emit({ type: "done", ...deletionSummary(appId, result) });
    return stripVTControlCharacters(text);
  }

  it("says it removed the app, what stays, and how to delete that too", async () => {
    const shown = await removeShown("todo");

    expect(shown).toMatch(/^✓ Removed todo from the Gateway/m);
    expect(shown).not.toContain("Updating the Gateway");
    expect(shown.endsWith(
      [
        "Kept           its Worker and data",
        "Still running  its cron triggers, Workflows and mail routes",
        "Delete them too:  pnpm everyapp delete todo --purge",
        "",
      ].join("\n"),
    )).toBe(true);
  });

  it("says an app deleted already was, without redeploying the Gateway", async () => {
    await remove("todo", false);
    const versions = gatewayVersions();

    const shown = await removeShown("todo");

    expect(gatewayVersions()).toBe(versions);
    expect(shown).toBe(
      "todo was already removed from the Gateway\nKept  its Worker and data\nDelete them too:  pnpm everyapp delete todo --purge\n",
    );
  });

  it("ticks the purge as its own step, naming the kinds it deleted", async () => {
    const shown = await removeShown("todo", true);

    expect(shown).toMatch(/^✓ Removed todo from the Gateway/m);
    expect(shown).toMatch(/^✓ Deleted todo's Worker(, [\w ]+)* and [\w ]+$/m);
    expect(shown).not.toContain("every-acme-todo");
  });

  it("brings a deleted app back under the same names on its next deploy", async () => {
    const before = appRow("todo")!;
    await remove("todo", false);

    await deploy();

    expect(appRow("todo")).toMatchObject({
      id: before["id"],
      worker_name: "every-acme-todo",
      hostname: "todo.example.com",
      status: "active",
    });
    expect(account.gatewayBindings()).toEqual(["every-acme-todo"]);
  });

  it("purges only what the app recorded, never what merely has its names", async () => {
    // App chef is registered, but its deploy never created anything: the
    // database with its name is someone else's.
    const chef: EveryAppCliManifest = { id: "chef", resources: { d1: ["DB"] } };
    const theirs = account.createDatabase("every-acme-chef");
    await expect(deployOther(chef)).rejects.toMatchObject({ code: "RESOURCE_NAME_TAKEN" });

    const result = await remove("chef", true);

    expect(databaseId("every-acme-chef")).toBe(theirs.uuid);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "warning",
        code: "RESOURCES_KEPT",
        message:
          "Kept the D1 database every-acme-chef\nNo deploy of chef made it, so it may belong to something else.",
        data: {
          kept: ['D1 database "every-acme-chef"'],
          fix: "if it is chef's, delete it in the Cloudflare dashboard (Storage & Databases → D1)",
        },
      }),
    );
    // Nothing was deleted, and the summary says so.
    expect(deletionSummary("chef", result)).toMatchObject({
      message: 'Deleted chef; kept D1 database "every-acme-chef".',
      data: { purged: false, removed: [], kept: ['D1 database "every-acme-chef"'] },
    });
  });

  it("purges the Workflows that run on the app's Worker, and no others", async () => {
    await deploy(WITH_WORKFLOW);
    // Named with this app's Worker name as a prefix, but app todo-archive's.
    account.workflows.set("every-acme-todo-archive--sync", {
      scriptName: "every-acme-todo-archive",
      className: "Sync",
      instances: new Map(),
    });
    // Named like the app's, but another Worker runs it.
    account.workflows.set("every-acme-todo--import", {
      scriptName: "billing-api",
      className: "Import",
      instances: new Map(),
    });

    const result = await remove("todo", true);

    expect([...account.workflows.keys()].sort()).toEqual([
      "every-acme-todo--import",
      "every-acme-todo-archive--sync",
    ]);
    expect(result.purged?.removed).toContain('Workflow "every-acme-todo--rank-check"');
    expect(result.purged?.kept).toEqual([
      `Workflow "every-acme-todo--import" (Worker billing-api's)`,
    ]);
  });

  it("records the R2 buckets a deploy makes and purges them; one with objects, or one it didn't make, is kept and said", async () => {
    const withBucket = (id: string): EveryAppCliManifest => ({ id, resources: { r2: ["R2"] } });

    // Made by its deploy, empty: deleted with the app.
    await deployOther(withBucket("files"));
    expect(account.buckets.has("every-acme-files")).toBe(true);
    await expect(readOwnedResources(registry(), "every-acme-files")).resolves.toContainEqual(
      expect.objectContaining({ kind: "r2", name: "every-acme-files" }),
    );
    const files = await remove("files", true);
    expect(account.buckets.has("every-acme-files")).toBe(false);
    expect(deletionSummary("files", files).data).toMatchObject({
      purged: true,
      removed: expect.arrayContaining([expect.stringContaining("every-acme-files")]),
    });

    // Made by its deploy, but holding objects: R2 refuses, so it's kept and said.
    await deployOther(withBucket("photos"));
    account.buckets.set("every-acme-photos", { objects: 3 });
    events = [];
    const photos = await remove("photos", true);
    expect(account.buckets.has("every-acme-photos")).toBe(true);
    expect(deletionSummary("photos", photos).data).toMatchObject({
      purged: false,
      kept: [expect.stringContaining("every-acme-photos")],
    });
    expect(events).toContainEqual(
      expect.objectContaining({ type: "warning", code: "RESOURCES_KEPT", message: expect.stringContaining("empty it first") }),
    );

    // There before its first deploy: refused, never bound or recorded, kept on purge.
    account.buckets.set("every-acme-notes", { objects: 0 });
    await expect(deployOther(withBucket("notes"))).rejects.toMatchObject({ code: "RESOURCE_NAME_TAKEN" });
    await expect(readOwnedResources(registry(), "every-acme-notes")).resolves.not.toContainEqual(
      expect.objectContaining({ kind: "r2" }),
    );
    const notes = await remove("notes", true);
    expect(account.buckets.has("every-acme-notes")).toBe(true);
    expect(deletionSummary("notes", notes).data).toMatchObject({ kept: [expect.stringContaining("every-acme-notes")] });
  });

  it("purges the Worker, database and namespace on request", async () => {
    const result = await remove("todo", true);

    expect(account.workers.has("every-acme-todo")).toBe(false);
    expect([...account.databases.values()].map((db) => db.name)).toEqual([
      "every-app-gateway",
    ]);
    expect(account.namespaceId("every-acme-todo")).toBeUndefined();
    await expect(readOwnedResources(registry(), "every-acme-todo")).resolves.toEqual([]);
    expect(deletionSummary("todo", result).data).toMatchObject({ purged: true, kept: [] });
  });
});

describe("a deploy and a delete of one app take turns", () => {
  const waitingFor = (activity: string) =>
    vi.waitFor(() =>
      expect(events).toContainEqual(
        expect.objectContaining({ step: "app.lease", message: expect.stringContaining(`Waiting for ${activity} to finish`) }),
      ),
    );

  beforeEach(async () => {
    await deploy();
    events = [];
    vi.useFakeTimers({ toFake: ["setTimeout"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("doesn't delete while a deploy holds the app, then deletes once it is done", async () => {
    const deploying = await holdLease(registry(), "app:every-acme-todo", LeasePurpose.AppDeploy, "todo");
    const removing = remove("todo");
    await waitingFor("a deploy of todo");
    expect(appRow("todo")).toMatchObject({ status: "active" });
    expect(account.gatewayBindings()).toEqual(["every-acme-todo"]);

    await deploying.release();
    await vi.advanceTimersByTimeAsync(5_000);
    await removing;
    expect(appRow("todo")).toMatchObject({ status: "deleted" });
    expect(account.gatewayBindings()).toEqual([]);
  });

  it.each([
    { purge: false, purpose: LeasePurpose.AppDelete },
    { purge: true, purpose: LeasePurpose.AppPurge },
  ])("holds the app until the delete is done, so a deploy waits, and frees it after (purge: $purge)", async ({ purge, purpose }) => {
    const held: unknown[] = [];
    account.cf.override(["d1", "query"], async (call) => {
      const databaseId = call.args[2]!;
      const result = await sqliteD1Script({ [databaseId]: account.databases.get(databaseId)!.db })(call);
      if (appRow("todo")?.["status"] === "deleted") {
        held.push(
          account.database("every-app-gateway").all("SELECT purpose FROM _everyapp_deploy_lease WHERE id = 'app:every-acme-todo'")[0]?.["purpose"],
        );
      }
      return result;
    });
    await remove("todo", purge);
    // The last call is the one that frees it.
    expect(held.pop()).toBeUndefined();
    expect(new Set(held)).toEqual(new Set([purpose]));
  });

  it("stops a deploy that waited while the app was deleted, and uploads nothing", async () => {
    const versions = account.workers.get("every-acme-todo")!.versions.length;
    const deleting = await holdLease(registry(), "app:every-acme-todo", LeasePurpose.AppDelete, "todo");
    const deploying = deploy().catch((caught: unknown) => caught);
    await waitingFor("a delete of todo");
    await deleteFromRegistry(registry(), "todo", { actor: "dev@example.com", email: "dev@example.com" });
    await deleting.release();
    await vi.advanceTimersByTimeAsync(5_000);

    expect(await deploying).toMatchObject({
      code: "APP_NOT_FOUND",
      message: "todo was deleted or renamed while this deploy waited for it",
      rerun: thisCommand(),
      rerunNote: "to deploy it again",
    });
    expect(account.workers.get("every-acme-todo")!.versions).toHaveLength(versions);
    expect(appRow("todo")).toMatchObject({ status: "deleted" });
    await expect(readLease(registry(), "app:every-acme-todo")).resolves.toBeNull();
  });

  it("holds the app until a first deploy is bound on the Gateway", async () => {
    await remove("todo");
    const leases: string[] = [];
    account.cf.override(["d1", "query"], async (call) => {
      const databaseId = call.args[2]!;
      const result = await sqliteD1Script({ [databaseId]: account.databases.get(databaseId)!.db })(call);
      leases.push(
        account.database("every-app-gateway").all("SELECT id FROM _everyapp_deploy_lease ORDER BY id").map((row) => row["id"]).join(" and "),
      );
      return result;
    });
    await deploy();
    expect(account.gatewayBindings()).toEqual(["every-acme-todo"]);
    // Never the Gateway's alone, which is when it binds the app.
    expect(new Set(leases)).toEqual(new Set(["", "app:every-acme-todo", "app:every-acme-todo and gateway"]));
  });

  it("deletes nothing of an app first registered after it looked for it", async () => {
    let looked = false;
    account.cf.override(["d1", "query"], async (call) => {
      const databaseId = call.args[2]!;
      const result = await sqliteD1Script({ [databaseId]: account.databases.get(databaseId)!.db })(call);
      if (!looked && JSON.stringify(bodyJson(call)).includes("notes")) {
        looked = true;
        account.database("every-app-gateway").sqlite.exec("UPDATE apps SET app_slug = 'notes' WHERE app_slug = 'todo'");
      }
      return result;
    });
    await expect(remove("notes", true)).rejects.toMatchObject({ code: "APP_NOT_FOUND" });
    expect(looked).toBe(true);
    expect(appRow("notes")).toMatchObject({ status: "active" });
    expect(account.workers.has("every-acme-todo")).toBe(true);
  });

  it("frees the app when the delete fails, and running it again finishes", async () => {
    const upgrade = await holdLease(registry(), "gateway", LeasePurpose.GatewayUpgrade);
    await expect(remove("todo")).rejects.toMatchObject({ code: "LEASE_HELD" });
    await expect(readLease(registry(), "app:every-acme-todo")).resolves.toBeNull();

    await upgrade.release();
    await remove("todo");
    expect(account.gatewayBindings()).toEqual([]);
  });
});

describe("deploy with no Gateway in the account yet", () => {
  /** Every URL the install's certificate wait asked. */
  let probed: string[];
  beforeEach(() => {
    probed = [];
    // GitHub Actions sets CI, which hides the owner link from `setup`;
    // these runs stand in for a person at a terminal.
    vi.stubEnv("CI", "");
    account = new FakeCloudflare();
    worker = new GatewayWorker(account);
  });

  /** setup's own seams, as `deploy` hands them on when it installs one. */
  const setupSeams = (opened: string[] = []) => ({
    prompts: {
      accessInFront: async () => false,
      pickZone: async (): Promise<string> => {
        throw new Error("asked which zone");
      },
      gatewayAddress: async (): Promise<string> => {
        throw new Error("asked for a hostname");
      },
    },
    // The person opens the owner link as soon as it shows.
    openBrowser: async (url: string) => {
      opened.push(url);
      worker.claim(url);
    },
    cliVersion: "0.3.0",
    seams: {
      ...seams,
      certificates: {
        probe: async (url: string) => {
          probed.push(url);
          return { answered: true as const, status: 200, access: false };
        },
        sleep: async () => undefined,
      },
      fetch: worker.fetch,
      owner: { sleep: async () => undefined, timeoutMs: 60_000 },
    },
  });

  it("stops unattended with install_gateway, whose rerun is the setup command", async () => {
    const failure = await deploy(TODO, {
      json: true,
      interactive: false,
      offerInstall: {},
    }).catch((error: unknown) => error);

    expect(failure).toMatchObject({
      action: "install_gateway",
      rerun: "pnpm everyapp setup --domain apps.example.com",
      message: expect.stringContaining("Install a Gateway first: Acme has none yet"),
    });
    expect(account.deploys).toEqual([]);
    expect(account.databases.size).toBe(0);
  });

  it("cancels before setup writes anything when the operator declines app tool access", async () => {
    const caller: EveryAppCliManifest = {
      ...TODO,
      apps: { openmail: { tools: { get_outreach: "read" }, why: "Check draft status." } },
    };
    await expect(deploy(caller, {
      interactive: true,
      offerInstall: { yes: true, setup: setupSeams() },
      confirm: async () => false,
    })).rejects.toThrow("Cancelled. Nothing was installed or deployed.");
    expect(account.deploys).toEqual([]);
    expect(account.databases.size).toBe(0);
  });

  it("cancels before setup writes anything when the operator doesn't allow the app's pipelines", async () => {
    const events: EveryAppCliManifest = {
      ...TODO,
      resources: {
        ...TODO.resources,
        r2: [{ name: "LAKE", catalog: {} }],
        pipelines: [
          { name: "EVENTS", bucket: "LAKE", namespace: "app", table: "events", schema: [{ name: "event", type: "string" }] },
        ],
      },
    };
    await expect(deploy(events, {
      interactive: true,
      offerInstall: { yes: true, setup: setupSeams() },
      confirm: async () => false,
    })).rejects.toThrow("Cancelled. Nothing was installed or deployed.");
    expect(account.deploys).toEqual([]);
    expect(account.databases.size).toBe(0);
  });

  it("offers one at apps.<zone> at a terminal, installs it with its owner, then deploys", async () => {
    const asked: string[] = [];
    const opened: string[] = [];

    const result = await deploy(TODO, {
      interactive: true,
      offerInstall: {
        confirm: async (question) => {
          asked.push(question);
          return true;
        },
        setup: setupSeams(opened),
      },
    });

    expect(asked).toEqual(["Install a Gateway at apps.example.com?"]);
    expect(opened).toEqual([expect.stringMatching(/^https:\/\/apps\.example\.com\/setup#token=est_/)]);
    expect(events).toContainEqual(
      expect.objectContaining({ step: "setup.owner", status: "ok" }),
    );
    expect(result).toMatchObject({ liveUrl: "https://todo.apps.example.com", live: true });
    // The Gateway it installed has the one address for its apps, which the
    // install waited for with its own; the app then needed nothing.
    expect(account.gatewayDomains()).toEqual(["apps.example.com"]);
    expect([...account.routes]).toEqual([["*.apps.example.com/*", "every-app-gateway"]]);
    expect(account.dnsRecords.map((record) => record.name).sort()).toEqual(["*.apps.example.com", "apps.example.com"]);
    expect(probed).toEqual(["https://apps.example.com/", "https://everyapp-check.apps.example.com/"]);
    await expect(readInstall(registry())).resolves.toMatchObject({
      appWildcard: true,
      liveDomains: ["apps.example.com"],
      liveAppWorkers: [result.workerName],
    });
  });

  it("offers Cloudflare Access for the Gateway it installs, as setup does, then deploys behind it", async () => {
    const asked: string[] = [];
    const setup = setupSeams();

    const result = await deploy(TODO, {
      interactive: true,
      offerInstall: {
        confirm: async () => true,
        setup: {
          ...setup,
          prompts: {
            ...setup.prompts,
            accessInFront: async ({ owner }) => {
              asked.push(`Put Cloudflare Access in front of your Gateway? (${owner})`);
              return true;
            },
          },
          askTeam: async (suggested) => `${suggested}-team`,
        },
      },
    });

    expect(asked).toEqual([expect.stringMatching(/^Put Cloudflare Access in front of your Gateway\? \(.+@.+\)$/)]);
    expect(events).toContainEqual(expect.objectContaining({ step: "setup.access", status: "ok" }));
    expect(account.zeroTrust.applications.size).toBe(2);
    expect(result).toMatchObject({ liveUrl: "https://todo.apps.example.com", live: true });
  });

  it("with --yes installs without a question, then deploys behind Access", async () => {
    const asked: string[] = [];
    const setup = setupSeams();

    const result = await deploy(TODO, {
      interactive: true,
      offerInstall: {
        yes: true,
        confirm: async (question) => {
          asked.push(question);
          return true;
        },
        setup: {
          ...setup,
          // --yes skips setup's questions, not the Zero Trust team's name:
          // the account has none, and a person at the terminal picks it.
          askTeam: async (suggested) => {
            asked.push(`Zero Trust team name (${suggested})`);
            return `${suggested}-team`;
          },
        },
      },
    });

    expect(asked).toEqual(["Zero Trust team name (example)"]);
    expect(events).toContainEqual(expect.objectContaining({ step: "setup.access", status: "ok" }));
    expect(account.zeroTrust.applications.size).toBe(2);
    expect(result).toMatchObject({ liveUrl: "https://todo.apps.example.com", live: true });
    expect(account.gatewayDomains()).toEqual(["apps.example.com"]);
    expect([...account.routes]).toEqual([["*.apps.example.com/*", "every-app-gateway"]]);
  });

  it("deploys nothing when the person declines: a cancel that names the setup command", async () => {
    const failure = await deploy(TODO, {
      interactive: true,
      offerInstall: { confirm: async () => false, setup: setupSeams() },
    }).catch((error: unknown) => error);

    expect(failure).toMatchObject({
      code: "CANCELLED",
      message:
        "Cancelled. Nothing deployed.\nApps deploy behind a Gateway. To install one elsewhere: pnpm everyapp setup --domain <hostname>",
    });
    expect(account.deploys).toEqual([]);
  });

  it("never offers a second Gateway: not when one runs already, not when the command names one, not when an account couldn't be asked", async () => {
    const asked: string[] = [];
    const offerInstall = {
      confirm: async (question: string) => {
        asked.push(question);
        return true;
      },
      setup: setupSeams(),
    };

    // The Gateway Worker serves everyapp.team, but its database can't be found.
    account.cf.override(["workers", "list"], (call) => ({
      stdout: JSON.stringify(
        call.args.includes("--page") && call.args[call.args.indexOf("--page") + 1] === "1"
          ? [{ id: "w-1", name: "every-app-gateway", references: { domains: [{ hostname: "everyapp.team" }] } }]
          : [],
      ),
    }));
    await expect(deploy(TODO, { interactive: true, offerInstall })).rejects.toMatchObject({
      code: "GATEWAY_CHECK_FAILED",
      retryable: true,
      message: expect.stringMatching(/^Acme already runs a Gateway at everyapp\.team, but its database couldn't be found\n/),
    });

    // --gateway names one, and no account has it: GATEWAY_NOT_FOUND, naming the host.
    await expect(
      deploy(TODO, { interactive: true, gateway: "https://everyapp.team", offerInstall }),
    ).rejects.toMatchObject({
      code: "GATEWAY_NOT_FOUND",
      message: expect.stringMatching(/^No Gateway at everyapp\.team in Acme, the only account this login sees\n/),
    });

    // cf refuses to list the account's databases, twice: unknown, never "has no Gateway".
    account.cf.override(["d1", "list"], { exitCode: 1, stderr: "┌ APIError\n│ [10000] Authentication error\n└\n" });
    const failure = await deploy(TODO, { interactive: true, offerInstall }).catch((error: unknown) => error);
    expect(failure).toMatchObject({
      code: "GATEWAY_CHECK_FAILED",
      message: expect.stringContaining("Couldn't check Acme for a Gateway\nCloudflare refused to list its databases, twice."),
    });
    expect((failure as Error).message).not.toContain("has no Gateway");

    expect(asked).toEqual([]);
    expect(account.deploys).toEqual([]);
    expect(account.databases.size).toBe(0);
  });

  it("is GATEWAY_NOT_FOUND for the commands that don't offer to install", async () => {
    await expect(deploy(TODO, { interactive: true })).rejects.toMatchObject({
      code: "GATEWAY_NOT_FOUND",
    });
  });
});
