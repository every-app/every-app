/**
 * `everyapp setup` end to end, against a fake
 * Cloudflare account: real gateway migrations on SQLite, Build Outputs
 * validated with cf's schema, nothing spawned or sent.
 */
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACCESS_SETTINGS } from "@/lib/access/settings";
import { cfD1Database } from "@/lib/cf/d1";
import { GatewayWorker } from "@/test/gatewayWorker";
import { probeHttps } from "@/lib/domains/https";
import { rollbackFor } from "@/lib/errors";
import { CLI } from "@/lib/output/command";
import { createNdjsonSink } from "@/lib/output/events";
import {
  ACCOUNT_ID,
  customDomainsSkipped,
  FakeCloudflare,
} from "@/test/fakeCloudflare";
import { buildGatewayRelease } from "@/test/gatewayRelease";
import { makeTestHome } from "@/test/home";
import { loseLeaseAtCheck, OTHER_HOLDER } from "@/test/loseLease";
import { handleInterrupt, resetInterruptsForTests } from "@/lib/interrupt";
import { applyGateway, checkCheckout } from "./apply";
import { readInstall, writeInstall } from "./install";
import { holdLease } from "@/test/holdLease";
import { LeasePurpose } from "./lease";
import { reconcileGateway } from "./reconcile";
import { openRelease, type CandidateRelease, type GatewayRelease } from "./release";
import { ensureGatewayResources } from "./resources";
import { readRestorePoint } from "./restorePoints";

let account: FakeCloudflare;
let tarball: string;
let release: GatewayRelease;
let events: Array<Record<string, any>>;
let home: string;

const out = () =>
  createNdjsonSink((line) => events.push(JSON.parse(line)));
const noSleep = async () => undefined;

beforeEach(async () => {
  account = new FakeCloudflare();
  events = [];
  home = makeTestHome();
  vi.stubEnv("HOME", home);
  tarball = await buildGatewayRelease();
  release = await openRelease(tarball);
});

afterEach(async () => {
  await release.cleanup();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

async function deployGateway(
  options: Partial<Parameters<typeof applyGateway>[0]> = {},
) {
  const resources = await ensureGatewayResources(account.cf);
  return applyGateway({
    cf: account.cf,
    out: out(),
    reason: "deploy",
    release,
    accountId: ACCOUNT_ID,
    gatewayHost: "example.com",
    zone: { id: "zone-1", name: "example.com" },
    appBaseDomain: options.gatewayHost ?? "example.com",
    resources,
    db: cfD1Database(account.cf, [...account.databases][0]![0]),
    interactive: false,
    cliVersion: "0.3.0",
    sleep: noSleep,
    leaseWaitMs: 0,
    ...options,
  });
}

/**
 * A reconcile, which deploys the release this checkout builds: here
 * `tarball`, the one the gateway was installed with, unless a test says.
 */
function reconcile(options: Partial<Parameters<typeof reconcileGateway>[0]> = {}) {
  return reconcileGateway({
    cf: account.cf,
    out: out(),
    accountId: ACCOUNT_ID,
    databaseId: gatewayDatabaseId(),
    openRelease: () => openRelease(tarball),
    interactive: false,
    cliVersion: "0.3.0",
    sleep: noSleep,
    leaseWaitMs: 0,
    ...options,
  });
}

const gatewayDb = () => account.database("every-app-gateway");
const gatewayDatabaseId = () =>
  [...account.databases].find(([, db]) => db.name === "every-app-gateway")![0];
const gatewayD1 = () => cfD1Database(account.cf, gatewayDatabaseId());

/** A later build of the same gateway version, as a newer CLI bundles it. */
const laterBuild = async () =>
  openRelease(
    await buildGatewayRelease({ version: "0.2.0", builtAt: "2026-10-13T00:00:00.000Z" }),
  );

/** Rows the registry would hold for these apps, with their Workers uploaded. */
function seedApps(
  rows: Array<{
    slug: string;
    worker: string;
    status: string;
    /** Its Worker was never uploaded, or was deleted by hand. */
    missing?: boolean;
    /** Default: `<slug>.example.com`, one label below the default install's base. */
    hostname?: string;
  }>,
): void {
  const db = gatewayDb().sqlite;
  db.exec(`
    INSERT OR IGNORE INTO organizations (id, name, slug, created_at) VALUES ('org-1', 'Acme', 'acme', 0);
    INSERT OR IGNORE INTO organization_keys (organization_id, org_key) VALUES ('org-1', 'acme');
  `);
  for (const row of rows) {
    db.prepare(
      "INSERT INTO apps (id, organization_id, app_slug, name, description, hostname, worker_name, manifest, status) VALUES (?, 'org-1', ?, ?, ?, ?, ?, ?, ?)",
    ).run(
      `row-${row.slug}`,
      row.slug,
      row.slug,
      row.slug,
      row.hostname ?? `${row.slug}.example.com`,
      row.worker,
      JSON.stringify({ id: row.slug }),
      row.status,
    );
    if (!row.missing) {
      account.workers.set(row.worker, {
        versions: [`${row.worker}-v1`],
        config: { name: row.worker, env: {} },
        secrets: {},
      });
    }
  }
}

describe("applyGateway", () => {
  it("installs a gateway: migrations first, then one upload with its secrets", async () => {
    const result = await deployGateway();

    // The order that keeps a failure safe: lease and migrations
    // all before the upload. Nothing is kept in KV.
    const commands = account.cf.calls.map((call) => call.args.slice(0, 3).join(" "));
    const order = [
      "d1 query", // the lease (and its table)
      "d1 migrations list",
      "d1 migrations apply",
      "deploy --prebuilt --no-provision",
    ].map((command) => commands.findIndex((c) => c.startsWith(command)));
    expect(order.every((index, i) => i === 0 || index > order[i - 1]!)).toBe(true);
    expect(commands.some((command) => command.startsWith("kv keys"))).toBe(false);
    expect(account.namespaces.size).toBe(1);

    const [deploy] = account.deploys;
    expect(account.deploys).toHaveLength(1);
    expect(deploy!.config["env"]).toMatchObject({
      DB: { type: "d1", name: "every-app-gateway", id: [...account.databases][0]![0] },
      OAUTH_KV: { type: "kv", id: account.namespaceId("every-app-gateway-OAUTH_KV") },
      EVERYAPP_RELEASE: {
        type: "json",
        value: { version: "0.2.0", sha256: release.manifest.sha256 },
      },
    });
    // Its host is its one Custom Domain; every app, one label below it,
    // comes through the wildcard route, next to the release's own hourly
    // housekeeping.
    expect(deploy!.config["domains"]).toEqual(["example.com"]);
    expect(deploy!.config["triggers"]).toEqual([
      { type: "scheduled", schedule: "17 * * * *" },
      { type: "fetch", pattern: "*.example.com/*", zone: "example.com" },
    ]);
    expect([...account.routes]).toEqual([["*.example.com/*", "every-app-gateway"]]);
    expect(deploy!.config["env"].APP_BASE_DOMAIN).toEqual({
      type: "text",
      value: "example.com",
    });
    expect(account.gatewayBindings()).toEqual([]);

    // A first deploy sends the generated secrets in a private file, with the
    // upload; none of them is on the command line.
    expect(Object.keys(deploy!.secrets!).sort()).toEqual([
      "BETTER_AUTH_SECRET",
      "CLOUDFLARE_ACCOUNT_ID",
      "GATEWAY_DEPLOYMENT_MODE",
      "GATEWAY_URL",
      "JWT_PRIVATE_KEY",
      "JWT_PUBLIC_KEY",
    ]);
    expect(deploy!.secrets).toMatchObject({
      GATEWAY_URL: "https://example.com",
      GATEWAY_DEPLOYMENT_MODE: "self_hosted",
      CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID,
    });
    expect(deploy!.args).toContain("--secrets-file");
    for (const value of Object.values(deploy!.secrets!)) {
      expect(deploy!.args.join(" ")).not.toContain(value);
    }

    expect(result).toMatchObject({
      firstDeploy: true,
      appWorkers: [],
      domains: ["example.com"],
      newHosts: ["example.com"],
      newWildcard: true,
    });
    const db = gatewayDb();
    expect(db.all("SELECT COUNT(*) AS n FROM d1_migrations")[0]!["n"]).toBe(
      release.manifest.migrations.length,
    );
    // The lease is free again, and the install is recorded.
    expect(db.all("SELECT * FROM _everyapp_deploy_lease")).toEqual([]);
    // With the public half of the identity key, which the apps' deploys hand their
    // Workers: the CLI keeps neither half.
    await expect(readInstall(cfD1Database(account.cf, [...account.databases][0]![0]))).resolves.toMatchObject({
      accountId: ACCOUNT_ID,
      gatewayHost: "example.com",
      zoneId: "zone-1",
      appBaseDomain: "example.com",
      appWildcard: true,
      liveDomains: ["example.com"],
      releaseSha256: release.manifest.sha256,
      liveVersionId: account.workers.get("every-app-gateway")!.versions[0],
      jwtPublicKey: deploy!.secrets!["JWT_PUBLIC_KEY"],
    });
    expect(deploy!.secrets!["JWT_PUBLIC_KEY"]).toMatch(/^-----BEGIN PUBLIC KEY-----/);
    // Nothing about the install is kept on this machine.
    expect(fs.readdirSync(path.join(home, ".everyapp"))).toEqual(["cf"]);
  });

  it("records a new install before anything can stop it, so a resume needs no --domain", async () => {
    account.failNextDeploy = `You need a workers.dev subdomain before your first upload. Register one: https://dash.cloudflare.com/${ACCOUNT_ID}/workers/onboarding`;

    await expect(deployGateway({ gatewayHost: "apps.example.com" })).rejects.toMatchObject({
      action: "register_workers_subdomain",
    });

    // Where it goes, and nothing live yet.
    await expect(readInstall(gatewayD1())).resolves.toMatchObject({
      gatewayHost: "apps.example.com",
      zoneName: "example.com",
      appBaseDomain: "apps.example.com",
      releaseSha256: release.manifest.sha256,
      liveVersionId: null,
      liveDomains: [],
      appWildcard: false,
      jwtPublicKey: null,
    });

    // The resume migrates and uploads, and records the key it generated.
    await deployGateway({ gatewayHost: "apps.example.com" });
    const row = (await readInstall(gatewayD1()))!;
    expect(row).toMatchObject({ liveDomains: ["apps.example.com"], appWildcard: true });
    expect(row.liveVersionId).toBe(account.workers.get("every-app-gateway")!.versions[0]);
    expect(row.jwtPublicKey).toBe(account.deploys.at(-1)!.secrets!["JWT_PUBLIC_KEY"]);
  });

  it("redeploys without secrets, keeping the identity key it recorded", async () => {
    await deployGateway();
    const key = (await readInstall(gatewayD1()))!.jwtPublicKey;
    const result = await deployGateway();

    expect(account.deploys).toHaveLength(2);
    expect(account.deploys[1]!.secrets).toBeNull();
    expect(result).toMatchObject({ firstDeploy: false });
    expect((await readInstall(gatewayD1()))!.jwtPublicKey).toBe(key);
    // What went live is the record: nothing was asked of the gateway.
    expect(account.cf.calls.every((call) => !call.args.join(" ").includes("https://"))).toBe(true);
  });

  it("records the public half of every new key pair it sends, as when the Worker was deleted and comes back", async () => {
    await deployGateway({ deploymentMode: "hosted" });
    const before = (await readInstall(gatewayD1()))!.jwtPublicKey;
    // The gateway Worker deleted by hand: the next deploy sets a new pair.
    account.workers.delete("every-app-gateway");

    // As a repair or a reconcile deploys it: no mode asked for.
    await deployGateway();

    const sent = account.deploys.at(-1)!.secrets!["JWT_PUBLIC_KEY"];
    expect(sent).toMatch(/^-----BEGIN PUBLIC KEY-----/);
    expect(sent).not.toBe(before);
    expect((await readInstall(gatewayD1()))!.jwtPublicKey).toBe(sent);
    // The mode it was installed with comes back with it.
    expect(account.deploys.at(-1)!.secrets).toMatchObject({
      GATEWAY_DEPLOYMENT_MODE: "hosted",
    });
    expect((await readInstall(gatewayD1()))!.deploymentMode).toBe("hosted");
  });

  it("deploys once, even when an app registers meanwhile: that app's own rebind binds it", async () => {
    await deployGateway();
    const deploys = account.deploys.length;
    // An app's deploy marks the app as deployed while this upload runs.
    account.afterUpload = (worker) => {
      if (worker !== "every-app-gateway") return undefined;
      account.afterUpload = null;
      seedApps([{ slug: "todo", worker: "every-acme-todo", status: "binding" }]);
      return undefined;
    };

    await deployGateway({ reason: "upgrade" });

    expect(account.deploys).toHaveLength(deploys + 1);
    expect(account.gatewayBindings()).toEqual([]);
    // Its rebind, once this deploy freed the lease.
    await expect(reconcile({ force: true })).resolves.toMatchObject({
      appWorkers: ["every-acme-todo"],
    });
    expect(account.gatewayBindings()).toEqual(["every-acme-todo"]);
  });

  it("leaves the gateway that is serving alone when a migration fails", async () => {
    await deployGateway();
    const serving = account.workers.get("every-app-gateway")!.versions;
    await release.cleanup();
    release = await openRelease(
      await buildGatewayRelease({
        version: "0.3.0",
        extraMigration: { file: "9999_broken.sql", sql: "ALTER TABLE nope ADD x text;" },
      }),
    );

    await expect(deployGateway({ reason: "upgrade" })).rejects.toMatchObject({
      code: "MIGRATION_FAILED",
      message: expect.stringContaining(`${CLI} db restore --gateway`),
      data: { rollbackCommand: expect.stringContaining("d1 time-travel restore") },
    });
    // Recorded before the migration ran: `db restore --gateway` finds it.
    await expect(readRestorePoint(gatewayDb(), "gateway")).resolves.toMatchObject({
      migrations: ["9999_broken.sql"],
      createdBy: "dev@example.com",
    });
    expect(account.deploys).toHaveLength(1);
    expect(account.workers.get("every-app-gateway")!.versions).toEqual(serving);
    expect(gatewayDb().all("SELECT * FROM _everyapp_deploy_lease")).toEqual([]);
  });

  it("waits for, and then gives up on, a deploy that holds the lease, and goes once it expires", async () => {
    await ensureGatewayResources(account.cf);
    gatewayDb().sqlite.exec(`
      CREATE TABLE _everyapp_deploy_lease (id TEXT PRIMARY KEY, holder TEXT NOT NULL, purpose TEXT NOT NULL, acquired_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);
      INSERT INTO _everyapp_deploy_lease VALUES ('gateway', 'laptop:42:abcd', 'gateway.upgrade', ${Date.now()}, ${Date.now() + 180_000});
    `);

    const held = await deployGateway().catch((error: Error) => error);
    expect(held).toMatchObject({ code: "LEASE_HELD", retryable: true });
    expect((held as Error).message).toContain("It's from laptop. If it stopped");
    expect(held).toMatchObject({ rerunNote: expect.stringContaining("pnpm everyapp status shows it") });
    expect((held as Error).message).not.toContain("--");
    expect(account.deploys).toEqual([]);

    // That deploy died: its lease runs out.
    gatewayDb().sqlite.exec(`UPDATE _everyapp_deploy_lease SET expires_at = ${Date.now() - 1}`);
    await expect(deployGateway()).resolves.toMatchObject({ firstDeploy: true });
  });

  describe("once its lease is lost", () => {
    const migrated = () =>
      account.cf.calls.some((call) => call.args.slice(0, 3).join(" ") === "d1 migrations apply");

    it("stops before migrating", async () => {
      loseLeaseAtCheck(account, "gateway", 1);

      await expect(deployGateway()).rejects.toMatchObject({ code: "LEASE_LOST", retryable: true });
      expect(migrated()).toBe(false);
      expect(account.deploys).toEqual([]);
      // The deploy that has it now keeps it.
      expect(gatewayDb().all("SELECT holder FROM _everyapp_deploy_lease")).toEqual([
        { holder: OTHER_HOLDER },
      ]);
    });

    it("stops before uploading", async () => {
      loseLeaseAtCheck(account, "gateway", 2);

      await expect(deployGateway()).rejects.toMatchObject({ code: "LEASE_LOST" });
      expect(migrated()).toBe(true);
      expect(account.deploys).toEqual([]);
    });

    it("checks again after saving the release and before uploading", async () => {
      loseLeaseAtCheck(account, "gateway", 3);

      await expect(deployGateway()).rejects.toMatchObject({ code: "LEASE_LOST" });
      expect(migrated()).toBe(true);
      expect(account.deploys).toEqual([]);
      expect(gatewayDb().all("SELECT holder FROM _everyapp_deploy_lease")).toEqual([
        { holder: OTHER_HOLDER },
      ]);
    });

    it("stops a reconcile before uploading, under the lease it took", async () => {
      await deployGateway();
      const deploys = account.deploys.length;
      loseLeaseAtCheck(account, "gateway", 1);

      await expect(reconcile({ force: true })).rejects.toMatchObject({ code: "LEASE_LOST" });
      expect(account.deploys).toHaveLength(deploys);
    });
  });

  it("asks for the workers.dev subdomain an account without one needs", async () => {
    account.failNextDeploy = `You need a workers.dev subdomain before your first upload. Register one: https://dash.cloudflare.com/${ACCOUNT_ID}/workers/onboarding`;

    const failure = await deployGateway().catch((error: unknown) => error);
    expect(failure).toMatchObject({
      name: "ActionRequiredError",
      action: "register_workers_subdomain",
      url: `https://dash.cloudflare.com/${ACCOUNT_ID}/workers/onboarding`,
    });
    // Migrated before the upload stopped, but a new install's database was
    // empty: there is nothing to restore.
    expect(rollbackFor(failure)).toBeUndefined();
  });

  it("replaces its own version unattended, though Cloudflare counts it as changed through the API", async () => {
    await deployGateway();
    // What a browser install leaves: the Gateway uploaded itself through
    // Cloudflare's API and recorded the version, and cf refuses a Worker
    // last uploaded that way unless the deploy says --force.
    account.strictAbortNextDeploy = true;

    await deployGateway();

    expect(account.deploys.at(-1)!.args).toContain("--force");
    expect(account.deploys.at(-1)!.mode).toBe("text");
  });

  it("asks for a terminal when the Worker was last changed in the dashboard", async () => {
    await deployGateway();
    // A version the install row doesn't name, which an earlier run's upload
    // could be: cf says so on stdout, with no error box.
    await writeInstall(gatewayD1(), { ...(await readInstall(gatewayD1()))!, liveVersionId: null });
    account.strictAbortNextDeploy = true;

    // The rerun is for a person at a terminal: built without the run's --json.
    const argv = process.argv;
    process.argv = [...argv.slice(0, 2), "update", "--json"];
    try {
      await expect(deployGateway()).rejects.toMatchObject({
        action: "rerun_interactive",
        message: expect.stringContaining("was changed outside everyapp; confirm in a terminal"),
        rerun: "pnpm everyapp update",
        rerunNote: "in a terminal, and confirm cf's prompt",
        data: { needsTerminal: true },
      });
    } finally {
      process.argv = argv;
    }

    // At a terminal, cf runs again attached and asks its own question.
    account.strictAbortNextDeploy = true;
    await deployGateway({ interactive: true });
    expect(account.deploys.at(-1)!.mode).toBe("interactive");
  });

  it("fails, and records nothing, when cf uploads nothing", async () => {
    await deployGateway();
    const before = await readInstall(cfD1Database(account.cf, [...account.databases][0]![0]));
    // A person answered no to one of cf's questions: cf exits 0.
    account.declineNextDeploy = true;

    await expect(deployGateway({ interactive: true })).rejects.toMatchObject({
      code: "DEPLOY_NOT_UPLOADED",
    });
    await expect(
      readInstall(cfD1Database(account.cf, [...account.databases][0]![0])),
    ).resolves.toEqual(before);
  });

  it("refuses an older build of the same version, and deploys it with --downgrade, saying so", async () => {
    const newer = await laterBuild();
    try {
      await deployGateway({ release: newer });
      events.length = 0;
      // An older checkout's release: same version, from before. Refused,
      // with nothing changed, until --downgrade says to.
      await expect(deployGateway({ reason: "upgrade" })).rejects.toMatchObject({
        code: "GATEWAY_DOWNGRADE",
        authorize: true,
        rerun: expect.stringMatching(/ --downgrade$/),
      });
      expect((await readInstall(gatewayD1()))!.releaseSha256).toBe(newer.manifest.sha256);
      await deployGateway({ reason: "upgrade", allowDowngrade: true });
      expect(events).toContainEqual(
        expect.objectContaining({
          type: "warning",
          code: "GATEWAY_DOWNGRADE",
          // A release opened from a file, not a checkout's build.
          message: expect.stringMatching(/^The Gateway from \/.+\.tar\.gz \(0\.2\.0\) is older than the live one\n/),
        }),
      );
      expect((await readInstall(gatewayD1()))!.releaseSha256).toBe(release.manifest.sha256);
    } finally {
      await newer.cleanup();
    }
  });

  it("never replaces a release an upgrade left unrecorded unattended, and tells a person it may be newer", async () => {
    // A, A' (built later, as an older CLI bundles it) and B (later still).
    const middle = await laterBuild();
    const newest = await openRelease(
      await buildGatewayRelease({ version: "0.2.0", builtAt: "2026-10-14T00:00:00.000Z" }),
    );
    try {
      await deployGateway();
      const rowA = await readInstall(gatewayD1());
      // B goes live, but its record is lost: the row still names A.
      await deployGateway({ reason: "upgrade", release: newest });
      await writeInstall(gatewayD1(), rowA!);
      const deploys = account.deploys.length;

      await expect(
        deployGateway({ reason: "upgrade", release: middle }),
      ).rejects.toMatchObject({ action: "rerun_interactive" });
      expect(account.deploys).toHaveLength(deploys);

      const asked: string[] = [];
      await expect(
        deployGateway({
          reason: "upgrade",
          release: middle,
          interactive: true,
          confirm: async (question, context = []) => (asked.push(question, ...context), false),
        }),
      ).rejects.toMatchObject({ code: "CANCELLED" });
      // The live version's own deploy message says it is 0.2.0, newer than this run's.
      expect(asked[1]).toMatch(
        /^The Gateway's live version changed: dev@example\.com deployed “everyapp \S+ gateway 0\.2\.0 \(upgrade\)” with cf, \S+ ago\.$/,
      );
      expect(account.deploys).toHaveLength(deploys);
    } finally {
      await middle.cleanup();
      await newest.cleanup();
    }
  });

  it("records an upload cf finished when Ctrl+C stopped the upgrade then", async () => {
    await deployGateway();
    const newer = await laterBuild();
    try {
      let interrupted: Promise<void> | undefined;
      account.afterUpload = () => {
        account.afterUpload = null;
        interrupted = handleInterrupt("SIGINT", { exit: vi.fn() });
        return { exitCode: 130, stderr: "" };
      };
      await expect(deployGateway({ reason: "upgrade", release: newer })).rejects.toThrow();
      await interrupted;

      const row = (await readInstall(gatewayD1()))!;
      expect(row.releaseSha256).toBe(newer.manifest.sha256);
      expect(row.liveVersionId).toBe(
        account.workers.get("every-app-gateway")!.versions.at(-1),
      );
      // So the next unattended deploy goes ahead (with a release opened
      // anew: the interrupt removed the copies this run had open).
      resetInterruptsForTests();
      const again = await laterBuild();
      try {
        await expect(deployGateway({ reason: "upgrade", release: again })).resolves.toMatchObject({
          versionId: expect.any(String),
        });
      } finally {
        await again.cleanup();
      }
    } finally {
      await newer.cleanup();
    }
  });

  describe("the checkout guard", () => {
    const from = (checkout: CandidateRelease["checkout"]): CandidateRelease => ({
      treeSha256: "tree",
      origin: { kind: "checkout" },
      version: "0.3.0",
      order: { schema: 1, committedAt: 1 },
      ...(checkout ? { checkout } : {}),
    });

    it("rechecks a setup when the install became live before it took the lease", async () => {
      const source = from({ hash: "abc1234", uncommitted: true, notOn: null });
      const checkoutGuard = { source, allowUnmerged: false };
      await deployGateway({ checkoutGuard });
      const before = account.deploys.length;
      await expect(deployGateway({ checkoutGuard })).rejects.toMatchObject({ code: "CHECKOUT_UNCOMMITTED" });
      expect(account.deploys).toHaveLength(before);
      expect(gatewayDb().all("SELECT * FROM _everyapp_deploy_lease")).toEqual([]);
      await deployGateway({ checkoutGuard: { source, allowUnmerged: true } });
      expect(account.deploys).toHaveLength(before + 1);
    });

    it("lets through a checkout on its main branch with nothing uncommitted, and one git can't read", () => {
      expect(() => checkCheckout(from({ hash: "abc1234", uncommitted: false, notOn: null }))).not.toThrow();
      expect(() => checkCheckout(from(undefined))).not.toThrow();
    });

    it("refuses uncommitted Gateway changes, naming --unmerged as the way past", () => {
      expect(() => checkCheckout(from({ hash: "abc1234", uncommitted: true, notOn: null }))).toThrow(
        expect.objectContaining({
          code: "CHECKOUT_UNCOMMITTED",
          message: expect.stringMatching(/^This checkout's Gateway has changes git hasn't committed\nNothing changed\./),
          authorize: true,
          rerun: expect.stringMatching(/ --unmerged$/),
          data: { commit: "abc1234", uncommitted: true, notOn: null },
        }),
      );
    });

    it("refuses a commit that isn't on the remote's main branch", () => {
      expect(() => checkCheckout(from({ hash: "abc1234", uncommitted: false, notOn: "origin/main" }))).toThrow(
        expect.objectContaining({
          code: "CHECKOUT_UNMERGED",
          message: expect.stringMatching(/^This checkout is at abc1234, which isn't on origin\/main\nNothing changed\./),
          authorize: true,
          rerun: expect.stringMatching(/ --unmerged$/),
        }),
      );
    });

    it("deploys either with --unmerged, and never looks at a release that isn't a checkout's", () => {
      expect(() => checkCheckout(from({ hash: "abc1234", uncommitted: true, notOn: "origin/main" }), true)).not.toThrow();
      expect(() =>
        checkCheckout({
          ...from({ hash: "abc1234", uncommitted: true, notOn: "origin/main" }),
          origin: { kind: "file", path: "/tmp/release.tar.gz" },
        }),
      ).not.toThrow();
    });
  });

  it("checks the release again once it holds the lease, and says it puts an older one back", async () => {
    await deployGateway();
    const newer = await laterBuild();
    try {
      // This upgrade waits for the lease while a newer one finishes.
      const other = await holdLease(gatewayD1(), "gateway", LeasePurpose.GatewayUpgrade);
      let raced = false;
      const waiting = deployGateway({
        reason: "upgrade",
        allowDowngrade: true,
        leaseWaitMs: 60_000,
        sleep: async () => {
          if (raced) return;
          raced = true;
          await other.release();
          await deployGateway({ reason: "upgrade", release: newer });
        },
      });

      await waiting;
      expect(events).toContainEqual(expect.objectContaining({ code: "GATEWAY_DOWNGRADE" }));
      expect(account.gatewayRelease()?.sha256).toBe(release.manifest.sha256);
    } finally {
      await newer.cleanup();
    }
  });

  describe("before migrating", () => {
    const migrated = () =>
      account.cf.calls.some((call) => call.args.slice(0, 3).join(" ") === "d1 migrations apply");

    it("stops unattended over a gateway everyapp didn't deploy", async () => {
      // A gateway the wrangler-era CLI deployed: a Worker, no install row.
      account.createDatabase("every-app-gateway");
      account.workers.set("every-app-gateway", {
        versions: ["wrangler-1"],
        config: { name: "every-app-gateway", env: {} },
        secrets: { BETTER_AUTH_SECRET: "s", JWT_PRIVATE_KEY: "k", JWT_PUBLIC_KEY: "p", GATEWAY_URL: "u" },
      });

      await expect(deployGateway()).rejects.toMatchObject({
        action: "rerun_interactive",
        message: expect.stringMatching(/^The Gateway was changed outside everyapp; confirm in a terminal\n.*Nothing changed\.$/),
        data: { workerName: "every-app-gateway", versionId: "wrangler-1", needsTerminal: true },
      });
      expect(migrated()).toBe(false);
      expect(gatewayDb().all("SELECT name FROM sqlite_master WHERE name = 'd1_migrations'")).toEqual([]);

      // At a terminal, a person is asked first; no means nothing changes.
      await expect(
        deployGateway({ interactive: true, confirm: async () => false }),
      ).rejects.toMatchObject({ code: "CANCELLED" });
      expect(migrated()).toBe(false);

      const asked: string[] = [];
      await deployGateway({
        interactive: true,
        confirm: async (question, context = []) => (asked.push(question, ...context), true),
        // Setup's name for a checkout's release that isn't exactly 0.2.0's.
        releaseName: "commit 6236fee4",
      });
      expect(asked).toEqual([
        "Replace it with commit 6236fee4?",
        expect.stringMatching(/^The Gateway's live version changed: someone deployed it, \d+d ago\.$/),
      ]);
      expect(migrated()).toBe(true);
    });

    it("stops unattended when the gateway was changed outside everyapp since", async () => {
      await deployGateway();
      // A version from the dashboard.
      account.workers.get("every-app-gateway")!.versions.push("dashboard-2");
      const calls = account.cf.calls.length;

      await expect(deployGateway({ reason: "upgrade" })).rejects.toMatchObject({
        action: "rerun_interactive",
      });
      expect(
        account.cf.calls.slice(calls).some((call) => call.args.join(" ").startsWith("d1 migrations")),
      ).toBe(false);
    });

    it("stops when the release can't be patched into this gateway", async () => {
      const config = path.join(
        release.dir,
        ".cloudflare/output/v1/workers/default/worker.config.json",
      );
      fs.writeFileSync(
        config,
        JSON.stringify({ ...JSON.parse(fs.readFileSync(config, "utf8")), compatibilityDate: 5 }),
      );

      await expect(deployGateway()).rejects.toMatchObject({ code: "INVALID_BUILD_OUTPUT" });
      expect(migrated()).toBe(false);
      expect(account.deploys).toEqual([]);
    });
  });
});

describe("one address for every app", () => {
  const GW = "apps.example.com";
  const WILDCARD = `*.${GW}`;
  const ROUTE = `*.${GW}/*`;
  const deployOnSubdomain = (options: Partial<Parameters<typeof applyGateway>[0]> = {}) =>
    deployGateway({
      gatewayHost: GW,
      migrationProbe: { probe: (url) => probeHttps(url, new GatewayWorker(account).fetch), maxWaitMs: 0 },
      ...options,
    });
  const dnsCalls = (verb: string) =>
    account.cf.calls.filter((call) => call.args.slice(0, 3).join(" ") === `dns records ${verb}`);
  // The hostnames whose records were read (not the wildcards over them, nor the zone's whole list).
  const hostsChecked = () =>
    dnsCalls("list")
      .filter((call) => call.args.includes("--name-exact"))
      .map((call) => call.args[call.args.indexOf("--name-exact") + 1]!)
      .filter((name) => !name.startsWith("*."));
  /** The wildcard record as everyapp creates it. */
  const wildcardRecord = () =>
    expect.objectContaining({ zoneId: "zone-1", name: WILDCARD, type: "AAAA", content: "100::", proxied: true });
  /** A Custom Domain's own record, which Cloudflare keeps. */
  const placeholder = (name: string) => ({ zoneId: "zone-1", name, type: "AAAA", content: "100::", proxied: true });
  const namesOf = (type?: string) =>
    account.dnsRecords.filter((record) => !type || record.type === type).map((record) => record.name).sort();
  const wildcardSteps = () => events.filter((event) => event["step"] === "gateway.wildcard");
  const warnings = (code: string) => events.filter((event) => event["type"] === "warning" && event["code"] === code);

  const OLD_HOSTS = [`chef.${GW}`, `todo.${GW}`];
  /**
   * A Gateway installed before the wildcard, with two apps: each a Custom
   * Domain on the Gateway Worker, no wildcard record, no route, and the
   * install row as that CLI wrote it.
   */
  async function installedBeforeWildcard(): Promise<void> {
    await deployOnSubdomain();
    seedApps([
      { slug: "todo", worker: "every-acme-todo", status: "active", hostname: `todo.${GW}` },
      { slug: "chef", worker: "every-acme-chef", status: "active", hostname: `chef.${GW}` },
    ]);
    await reconcile();
    account.publishAsBeforeWildcard(GW, OLD_HOSTS);
    await writeInstall(gatewayD1(), {
      ...(await readInstall(gatewayD1()))!,
      appWildcard: false,
      liveDomains: [GW, ...OLD_HOSTS],
    });
    expect(account.gatewayDomains()).toEqual([GW, ...OLD_HOSTS]);
    expect(namesOf()).toEqual([GW, ...OLD_HOSTS]);
    expect(account.routes.size).toBe(0);
    events = [];
  }

  /** What a moved Gateway is: one record, one route, one Custom Domain, and a row that says so. */
  async function expectMoved(): Promise<void> {
    expect(account.dnsRecords).toContainEqual(wildcardRecord());
    // The apps' Custom Domains went with the upload, and their records with them.
    expect(account.gatewayDomains()).toEqual([GW]);
    expect(namesOf()).toEqual([WILDCARD, GW]);
    expect(account.deploys.at(-1)!.config["domains"]).toEqual([GW]);
    expect([...account.routes]).toEqual([[ROUTE, "every-app-gateway"]]);
    expect(account.gatewayBindings()).toEqual(expect.arrayContaining(["every-acme-chef", "every-acme-todo"]));
    await expect(readInstall(gatewayD1())).resolves.toMatchObject({
      appWildcard: true,
      liveDomains: [GW],
    });
  }

  it("installs on a subdomain of a zone the account has: one wildcard record, one route, the rest of the zone alone", async () => {
    account.dnsRecords.push({ zoneId: "zone-1", name: "www.example.com", type: "CNAME", content: "site.example.net" });

    const result = await deployOnSubdomain();

    expect(result).toMatchObject({ domains: [GW], newHosts: [GW], newWildcard: true });
    expect(account.gatewayDomains()).toEqual([GW]);
    expect(account.deploys[0]!.config["env"].APP_BASE_DOMAIN.value).toBe(GW);
    expect(account.deploys[0]!.config["domains"]).toEqual([GW]);
    // The route names the zone, not the Gateway's host.
    expect(account.deploys[0]!.config["triggers"]).toContainEqual({
      type: "fetch",
      pattern: ROUTE,
      zone: "example.com",
    });
    expect([...account.routes]).toEqual([[ROUTE, "every-app-gateway"]]);
    expect(account.certificatePacks).toEqual([
      expect.objectContaining({ zoneId: "zone-1", hosts: ["example.com", GW, WILDCARD] }),
    ]);
    // www's record, the apps' wildcard, and the Custom Domain's own placeholder at the gateway's host.
    expect(account.dnsRecords).toEqual([
      expect.objectContaining({ name: "www.example.com", type: "CNAME" }),
      wildcardRecord(),
      placeholder(GW),
    ]);
    // The record is made before the database changes, and long before the upload.
    const commands = account.cf.calls.map((call) => call.args.slice(0, 3).join(" "));
    const order = ["dns records create", "d1 migrations apply", "deploy --prebuilt --no-provision"].map((command) =>
      commands.findIndex((c) => c.startsWith(command)),
    );
    expect(order.every((index, i) => index >= 0 && (i === 0 || index > order[i - 1]!))).toBe(true);
    expect(dnsCalls("create")).toHaveLength(1);
    await expect(readInstall(gatewayD1())).resolves.toMatchObject({
      gatewayHost: GW,
      zoneName: "example.com",
      appBaseDomain: GW,
      appWildcard: true,
      liveDomains: [GW],
    });
    expect(hostsChecked()).toEqual([GW]);
    // A new install is no move: nothing to say about addresses from before.
    expect(wildcardSteps()).toEqual([]);
  });

  it("puts the wildcard record back, saying so, when someone deleted it", async () => {
    await deployOnSubdomain();
    account.dnsRecords.splice(0, account.dnsRecords.length);
    seedApps([{ slug: "todo", worker: "every-acme-todo", status: "active", hostname: `todo.${GW}` }]);

    await reconcile();

    expect(account.dnsRecords).toEqual([
      expect.objectContaining({ name: `*.${GW}`, type: "AAAA", content: "100::", proxied: true }),
    ]);
    expect(events).toContainEqual(expect.objectContaining({ type: "warning", code: "WILDCARD_RESTORED" }));
  });

  it("stops a rebind if the shared record is known missing and cannot be restored", async () => {
    await deployOnSubdomain();
    account.dnsRecords.splice(0, account.dnsRecords.length);
    account.dnsWriteRefused = () => ({ exitCode: 1, stderr: "┌ Error\n│ Authentication error [code: 10000]\n└\n" });
    const uploads = account.deploys.length;
    await expect(reconcile({ force: true })).rejects.toMatchObject({ code: "DNS_UNREADABLE" });
    expect(account.deploys).toHaveLength(uploads);
  });

  it("binds every app without a Custom Domain, DNS record or certificate of its own", async () => {
    await deployOnSubdomain();
    const dns = dnsCalls("list").length;
    const records = [...account.dnsRecords];
    const packs = [...account.certificatePacks];
    seedApps([
      { slug: "todo", worker: "every-acme-todo", status: "active", hostname: `todo.${GW}` },
      { slug: "chef", worker: "every-acme-chef", status: "binding", hostname: `chef.${GW}` },
      // Not uploaded yet: not bound.
      { slug: "notes", worker: "every-acme-notes", status: "pending", hostname: `notes.${GW}` },
    ]);

    const added = await reconcile();
    expect(added).toMatchObject({
      changed: true,
      appWorkers: ["every-acme-chef", "every-acme-todo"],
      domains: [GW],
      newHosts: [],
      newWildcard: false,
    });
    expect(account.gatewayBindings()).toEqual(["every-acme-chef", "every-acme-todo"]);
    expect(account.gatewayDomains()).toEqual([GW]);
    expect(account.deploys.at(-1)!.config["domains"]).toEqual([GW]);
    expect([...account.routes]).toEqual([[ROUTE, "every-app-gateway"]]);
    await expect(readInstall(gatewayD1())).resolves.toMatchObject({
      appWildcard: true,
      liveDomains: [GW],
      liveAppWorkers: ["every-acme-chef", "every-acme-todo"],
    });
    // One look that the wildcard record is still there; nothing written.
    expect(dnsCalls("list")).toHaveLength(dns + 1);
    expect(dnsCalls("create")).toHaveLength(1);
    expect(account.dnsRecords).toEqual(records);
    expect(account.certificatePacks).toEqual(packs);
    expect(wildcardSteps()).toEqual([]);

    // In sync: nothing to deploy.
    await expect(reconcile()).resolves.toMatchObject({ changed: false, domains: [GW] });

    // A deleted app is unbound by the next deploy; the address stays the one.
    gatewayDb().sqlite.exec("UPDATE apps SET status = 'deleted' WHERE app_slug = 'chef'");
    await expect(reconcile()).resolves.toMatchObject({
      changed: true,
      appWorkers: ["every-acme-todo"],
      domains: [GW],
      newHosts: [],
    });
    expect(account.gatewayDomains()).toEqual([GW]);
    expect([...account.routes]).toEqual([[ROUTE, "every-app-gateway"]]);
    expect(account.dnsRecords).toEqual(records);
  });

  it("republishes its own host when the row never recorded it, and keeps the wildcard", async () => {
    await deployOnSubdomain();
    seedApps([{ slug: "todo", worker: "every-acme-todo", status: "active", hostname: `todo.${GW}` }]);
    await reconcile();
    // As a run that stopped after the upload left the row.
    const install = (await readInstall(gatewayD1()))!;
    await writeInstall(gatewayD1(), { ...install, liveDomains: [] });

    await expect(reconcile()).resolves.toMatchObject({
      changed: true,
      domains: [GW],
      newHosts: [GW],
      newWildcard: false,
    });
    expect(dnsCalls("create")).toHaveLength(1);
    await expect(readInstall(gatewayD1())).resolves.toMatchObject({ appWildcard: true, liveDomains: [GW] });
  });

  describe("a Gateway from before the wildcard", () => {
    it("moves with its next upgrade: the record, the route, and its apps' Custom Domains gone", async () => {
      await installedBeforeWildcard();
      const newer = await laterBuild();
      try {
        const result = await deployOnSubdomain({ reason: "upgrade", release: newer });

        expect(result).toMatchObject({ domains: [GW], newHosts: [], newWildcard: true });
        await expectMoved();
        expect(wildcardSteps()).toEqual([
          expect.objectContaining({
            type: "step",
            status: "ok",
            message: `Apps now share one address, ${WILDCARD}\nExisting URLs still work. New apps no longer need their own DNS record or certificate.`,
            data: { wildcard: WILDCARD, removed: 2 },
          }),
        ]);
        // The record before the database changed.
        const commands = account.cf.calls.map((call) => call.args.slice(0, 3).join(" "));
        expect(commands.indexOf("dns records create")).toBeGreaterThan(-1);
        expect(commands.indexOf("dns records create")).toBeLessThan(commands.lastIndexOf("d1 migrations list"));

        // Moved once: the next deploy says nothing, and touches no record.
        events = [];
        const creates = dnsCalls("create").length;
        await expect(deployOnSubdomain({ reason: "upgrade", release: newer })).resolves.toMatchObject({
          newWildcard: false,
        });
        expect(wildcardSteps()).toEqual([]);
        expect(dnsCalls("create")).toHaveLength(creates);
      } finally {
        await newer.cleanup();
      }
    });

    it("refuses forced and ordinary rebinds without publishing or touching DNS", async () => {
      await installedBeforeWildcard();
      const uploads = account.deploys.length;
      seedApps([{ slug: "notes", worker: "every-acme-notes", status: "binding", hostname: `notes.${GW}` }]);
      for (const force of [true, false]) {
        await expect(reconcile({ force, forceDns: true })).rejects.toMatchObject({ code: "GATEWAY_UPDATE_REQUIRED" });
      }
      expect(account.deploys).toHaveLength(uploads);
      expect(namesOf()).toEqual([GW, ...OLD_HOSTS]);
    });

    it.each([
      ["DNS", { answered: false, kind: "dns", reason: "NXDOMAIN" }, "AAAA"],
      ["certificate", { answered: false, kind: "tls", reason: "TLS" }, "Edge Certificates"],
      ["timeout", { answered: false, kind: "other", reason: "timeout" }, "connectivity"],
      ["Access", { answered: true, status: 302, access: true }, "Access application"],
      ["different Gateway", { answered: true, status: 204, access: false, gatewayVersion: "wrong" }, "Worker route"],
      ["other service", { answered: true, status: 200, access: false }, "Worker route"],
      ["error", { answered: true, status: 503, access: false }, "Worker route"],
    ] as const)("keeps both apps online on %s failure and verifies again on retry", async (_, answer, fix) => {
      await installedBeforeWildcard();
      const worker = new GatewayWorker(account);
      const uploads = account.deploys.length;
      await expect(deployOnSubdomain({
        reason: "upgrade",
        migrationProbe: { maxWaitMs: 0, probe: async (url) => {
          expect(url).toMatch(/^https:\/\/everyapp-check-[a-f0-9-]+\.apps\.example\.com\/\.well-known\/everyapp-gateway$/);
          expect(account.gatewayDomains()).toEqual([GW, ...OLD_HOSTS]);
          expect(account.routes.get(ROUTE)).toBe("every-app-gateway");
          return answer;
        } },
      })).rejects.toMatchObject({ code: "APP_ROUTE_UNVERIFIED", fix: expect.stringContaining(fix), rerun: expect.any(String) });
      expect(account.deploys).toHaveLength(uploads + 1);
      expect(wildcardSteps()).toEqual([]);
      await expect(readInstall(gatewayD1())).resolves.toMatchObject({ appWildcard: false, liveDomains: [GW, ...OLD_HOSTS] });
      for (const host of OLD_HOSTS) await expect(worker.fetch(`https://${host}/`)).resolves.toMatchObject({ status: 200 });
      expect(gatewayDb().all("SELECT * FROM _everyapp_deploy_lease")).toEqual([]);

      const creates = dnsCalls("create").length;
      await deployOnSubdomain({ reason: "upgrade" });
      expect(dnsCalls("create")).toHaveLength(creates);
      await expectMoved();
    });

    it("rechecks conflicts on retry with a staged wildcard, even when the release matches", async () => {
      await installedBeforeWildcard();
      account.dnsRecords.push(placeholder(WILDCARD), placeholder(`blog.${GW}`));
      const uploads = account.deploys.length;
      await expect(deployOnSubdomain({ reason: "upgrade" })).rejects.toMatchObject({
        code: "DNS_RECORD_CONFLICT", message: expect.stringContaining(`blog.${GW}`),
      });
      expect(account.deploys).toHaveLength(uploads);
      expect(account.gatewayDomains()).toEqual([GW, ...OLD_HOSTS]);
      await deployOnSubdomain({ reason: "upgrade", forceDns: true });
      expect(account.gatewayDomains()).toEqual([GW]);
    });

    it("stops before any upload if DNS edit permission is missing", async () => {
      await installedBeforeWildcard();
      account.dnsWriteRefused = () => ({ exitCode: 1, stderr: "┌ Error\n│ Authentication error [code: 10000]\n└\n" });
      const uploads = account.deploys.length;
      await expect(deployOnSubdomain({ reason: "upgrade" })).rejects.toMatchObject({
        code: "DNS_UNREADABLE", fix: expect.stringContaining("DNS → Edit"), authorize: false,
      });
      expect(account.deploys).toHaveLength(uploads);
      expect(account.gatewayDomains()).toEqual([GW, ...OLD_HOSTS]);
      expect(wildcardSteps()).toEqual([]);
    });

    it("names the required permissions when publishing the route is denied", async () => {
      await installedBeforeWildcard();
      account.afterUpload = () => ({ exitCode: 1, stderr: "┌ Error\n│ Authentication error [code: 10000]\n└\n" });
      await expect(deployOnSubdomain({ reason: "upgrade" })).rejects.toMatchObject({
        code: "GATEWAY_UPDATE_PERMISSION",
        fix: expect.stringContaining("Workers Routes Edit"),
        rerun: expect.any(String),
      });
      expect(account.gatewayDomains()).toEqual([GW, ...OLD_HOSTS]);
      expect(wildcardSteps()).toEqual([]);
      await expect(readInstall(gatewayD1())).resolves.toMatchObject({ appWildcard: false });
    });

    function protectApps() {
      const { policies, applications } = account.zeroTrust;
      for (const name of ACCESS_SETTINGS) account.workers.get("every-app-gateway")!.secrets[name] = "set";
      policies.set("members", { id: "members", name: "Every App gateway members", reusable: true });
      const destinations = [
        { type: "public", uri: WILDCARD, overrides: [] },
        { type: "public", uri: OLD_HOSTS[0]!, overrides: [{ path_pattern: "/public", behavior: "public" }] },
      ];
      applications.set("apps", {
        id: "apps", aud: "apps-aud", name: "Every App apps", type: "self_hosted", destinations,
        policies: ["members"], allowed_idps: [], session_duration: "720h", enable_binding_cookie: true,
      });
      return { destinations, read: () => applications.get("apps")! };
    }

    it("checks a protected Gateway without opening the wildcard, then restores Access before removing domains", async () => {
      await installedBeforeWildcard();
      const { destinations, read } = protectApps();
      const worker = new GatewayWorker(account);
      let attempts = 0;
      let uploads = 0;
      account.afterUpload = () => {
        if (++uploads === 2) expect(read()["destinations"]).toEqual(destinations);
        return undefined;
      };
      await deployOnSubdomain({
        reason: "upgrade",
        migrationProbe: { sleep: noSleep, probe: async (url) => {
          expect(account.gatewayDomains()).toEqual([GW, ...OLD_HOSTS]);
          const { hostname, pathname } = new URL(url);
          expect(hostname).toMatch(/^everyapp-check--[a-f0-9]{32}\.apps\.example\.com$/);
          expect(pathname).toBe("/.well-known/everyapp-gateway");
          expect(read()).toMatchObject({
            policies: ["members"], enable_binding_cookie: true,
            destinations: [...destinations, {
              type: "public", uri: hostname, overrides: [{ path_pattern: pathname, behavior: "public" }],
            }],
          });
          if (++attempts === 1) return { answered: true, status: 302, access: true };
          return probeHttps(url, worker.fetch);
        } },
      });
      expect(attempts).toBe(2);
      expect(uploads).toBe(2);
      expect(read()["destinations"]).toEqual(destinations);
      await expectMoved();
    });

    it("never accepts a sign-in redirect and cleans up a check left by a killed update", async () => {
      await installedBeforeWildcard();
      const { destinations, read } = protectApps();
      const check = async () => {
        await expect(deployOnSubdomain({
          reason: "upgrade",
          migrationProbe: { maxWaitMs: 0, probe: async () => ({ answered: true, status: 302, access: true }) },
        })).rejects.toMatchObject({ code: "APP_ROUTE_UNVERIFIED" });
        expect(read()["destinations"]).toEqual(destinations);
        expect(account.gatewayDomains()).toEqual([GW, ...OLD_HOSTS]);
      };
      await check();
      const id = (await readInstall(gatewayD1()))!.wildcardMigration;
      expect(id).toBeTruthy();
      read()["destinations"] = [...destinations, {
        type: "public", uri: `everyapp-check--${id}.${GW}`,
        overrides: [{ path_pattern: "/.well-known/everyapp-gateway", behavior: "public" }],
      }];
      await check();
      const foreign = [...destinations, {
        type: "public", uri: `everyapp-check--${id}.${GW}`, overrides: [{ path_pattern: "/other", behavior: "public" }],
      }];
      read()["destinations"] = foreign;
      await expect(deployOnSubdomain({ reason: "upgrade" })).rejects.toMatchObject({ code: "APP_ROUTE_UNVERIFIED" });
      expect(read()["destinations"]).toEqual(foreign);
      expect(account.gatewayDomains()).toEqual([GW, ...OLD_HOSTS]);
    });

    it("recovers a completed switch after losing its final D1 write, without reattaching old domains", async () => {
      await installedBeforeWildcard();
      let staged: Awaited<ReturnType<typeof readInstall>> = null;
      const worker = new GatewayWorker(account);
      await deployOnSubdomain({
        reason: "upgrade",
        migrationProbe: { maxWaitMs: 0, probe: async (url) => {
          staged = await readInstall(gatewayD1());
          return probeHttps(url, worker.fetch);
        } },
      });
      const current = (await readInstall(gatewayD1()))!;
      expect(current.liveVersionId).not.toBe(staged!.liveVersionId);
      expect(current.wildcardMigration).toBeUndefined();
      // D1 retained the staged version and domain list. Cloudflare applied the entire final upload.
      await writeInstall(gatewayD1(), staged!);
      const uploads = account.deploys.length;
      // A matching upload marker cannot explain only one of the two domains going missing.
      account.customDomains.set(OLD_HOSTS[0]!, "every-app-gateway");
      await expect(deployOnSubdomain({ reason: "upgrade" })).rejects.toMatchObject({ code: "APP_DOMAINS_CHANGED" });
      expect(account.deploys).toHaveLength(uploads);
      account.customDomains.delete(OLD_HOSTS[0]!);
      await expect(deployOnSubdomain({
        reason: "upgrade",
        migrationProbe: { maxWaitMs: 0, probe: async () => ({ answered: true, status: 204, access: false, gatewayVersion: "wrong" }) },
      })).rejects.toMatchObject({ code: "APP_ROUTE_UNVERIFIED" });
      expect(account.deploys).toHaveLength(uploads);
      await expect(readInstall(gatewayD1())).resolves.toMatchObject({ appWildcard: false });
      await deployOnSubdomain({ reason: "upgrade" });
      expect(account.deploys.slice(uploads).map((d) => d.config["domains"])).toEqual([[GW]]);
      await expectMoved();
      for (const host of OLD_HOSTS) await expect(worker.fetch(`https://${host}/`)).resolves.toMatchObject({ status: 200 });
      await writeInstall(gatewayD1(), staged!);
      await expect(deployOnSubdomain({ reason: "upgrade" })).rejects.toMatchObject({ code: "APP_DOMAINS_CHANGED" });
    });

    it("retries a partial final upload without claiming the move succeeded", async () => {
      await installedBeforeWildcard();
      let uploads = 0;
      account.afterUpload = (worker) =>
        worker === "every-app-gateway" && ++uploads === 2 ? customDomainsSkipped(worker, [GW]) : undefined;
      await expect(deployOnSubdomain({ reason: "upgrade", interactive: true })).rejects.toMatchObject({
        code: "GATEWAY_ROUTE_FAILED",
        message: expect.stringContaining("only partially updated"),
        fix: expect.stringContaining(ROUTE),
        rerun: expect.any(String),
      });
      account.afterUpload = null;
      expect(uploads).toBe(2);
      expect(wildcardSteps()).toEqual([]);
      expect(account.gatewayDomains()).toEqual([GW, ...OLD_HOSTS]);
      await expect(readInstall(gatewayD1())).resolves.toMatchObject({ appWildcard: false });
      await deployOnSubdomain({ reason: "upgrade" });
      await expectMoved();
    });

    it("records the new version and pending move when cf stops before publishing", async () => {
      await installedBeforeWildcard();
      const before = (await readInstall(gatewayD1()))!;

      // cf puts the new version live, then stops before its Custom Domains
      // and routes: exit 1.
      account.afterUpload = (worker) =>
        worker === "every-app-gateway" ? customDomainsSkipped(worker, [GW]) : undefined;
      await expect(deployOnSubdomain({ reason: "upgrade", interactive: true })).rejects.toMatchObject({
        code: "GATEWAY_ROUTE_FAILED",
        message: expect.stringContaining("only partially updated"),
        fix: expect.stringContaining(ROUTE),
        rerun: expect.any(String),
      });
      account.afterUpload = null;

      // The version that went live is recorded; how it is published stays
      // as the last finished deploy left it.
      expect(account.gatewayDomains()).toEqual([GW, ...OLD_HOSTS]);
      expect(account.routes.size).toBe(0);
      await expect(readInstall(gatewayD1())).resolves.toEqual({
        ...before,
        wildcardMigration: expect.stringMatching(/^[a-f0-9]{32}$/),
        liveVersionId: account.workers.get("every-app-gateway")!.versions.at(-1),
        updatedAt: expect.any(Number),
        updatedBy: expect.any(String),
      });

      // The wildcard record is there already; the next run publishes the rest.
      events = [];
      const creates = dnsCalls("create").length;
      await expect(deployOnSubdomain({ reason: "upgrade" })).resolves.toMatchObject({ domains: [GW], newWildcard: true });
      expect(dnsCalls("create")).toHaveLength(creates);
      await expectMoved();
      expect(wildcardSteps()).toEqual([
        expect.objectContaining({ status: "ok", data: { wildcard: WILDCARD, removed: 2 } }),
      ]);
    });
  });

  describe("a new install", () => {
    const migrated = () =>
      account.cf.calls.some((call) => call.args.slice(0, 3).join(" ") === "d1 migrations apply");

    it("checks its own host before it migrates anything", async () => {
      account.dnsRecords.push({ zoneId: "zone-1", name: GW, type: "A", content: "192.0.2.1" });

      await expect(deployOnSubdomain()).rejects.toMatchObject({ code: "DNS_RECORD_CONFLICT" });

      expect(migrated()).toBe(false);
      expect(dnsCalls("create")).toEqual([]);
      expect(account.deploys).toEqual([]);
    });

    it("stops before migrating or uploading when someone else's record holds the wildcard's name, --force-dns or not", async () => {
      account.dnsRecords.push({ zoneId: "zone-1", name: WILDCARD, type: "CNAME", content: "site.example.net" });

      for (const forceDns of [false, true]) {
        const refused = await deployOnSubdomain({ forceDns }).catch((error: unknown) => error);
        expect(refused).toMatchObject({
          code: "DNS_NAME_TAKEN",
          message: `${WILDCARD} already points somewhere else (CNAME site.example.net)\nThe Gateway answers every app through that one name.`,
          fix: expect.stringContaining("delete the record in Cloudflare (example.com → DNS)"),
        });
        // Nothing --force-dns could do: no rerun offers it.
        expect((refused as { rerun?: string }).rerun ?? "").not.toContain("--force-dns");
      }

      expect(migrated()).toBe(false);
      expect(dnsCalls("create")).toEqual([]);
      expect(account.deploys).toEqual([]);
      expect(account.workers.has("every-app-gateway")).toBe(false);
      expect(account.dnsRecords).toHaveLength(1);
      expect(gatewayDb().all("SELECT * FROM _everyapp_deploy_lease")).toEqual([]);
    });

    it("stops over a proxied name below its base, and takes it over with --force-dns, saying so", async () => {
      account.dnsRecords.push({ zoneId: "zone-1", name: `blog.${GW}`, type: "A", content: "192.0.2.7", proxied: true });

      await expect(deployOnSubdomain()).rejects.toMatchObject({
        code: "DNS_RECORD_CONFLICT",
        message: `blog.${GW} is proxied to something else\nThe Gateway answers every proxied name below ${GW}, so it would take it over.`,
        fix: `move it off ${GW}, or give the Gateway a domain of its own`,
      });
      expect(migrated()).toBe(false);
      expect(account.deploys).toEqual([]);
      expect(account.workers.has("every-app-gateway")).toBe(false);

      await expect(deployOnSubdomain({ forceDns: true })).resolves.toMatchObject({
        firstDeploy: true,
        domains: [GW],
        newWildcard: true,
      });
      expect(warnings("DNS_RECORD_REPLACED")).toEqual([
        expect.objectContaining({ data: { hosts: [`blog.${GW}`] } }),
      ]);
      expect(namesOf()).toEqual([WILDCARD, GW, `blog.${GW}`].sort());
      expect([...account.routes]).toEqual([[ROUTE, "every-app-gateway"]]);
    });

    it("warns, unattended, that cf moves its host from another Worker without asking", async () => {
      account.customDomains.set(GW, "some-other-worker");

      await deployOnSubdomain();

      expect(events).toContainEqual(
        expect.objectContaining({
          type: "warning",
          code: "CUSTOM_DOMAIN_OWNER_UNCHECKED",
          data: { hosts: [GW] },
        }),
      );
      expect(account.customDomains.get(GW)).toBe("every-app-gateway");
    });
  });

  it("binds, and warns about, a registry host that isn't one label below the base domain", async () => {
    await deployOnSubdomain();
    seedApps([
      { slug: "todo", worker: "every-acme-todo", status: "active", hostname: `todo.${GW}` },
      { slug: "site", worker: "every-acme-site", status: "active", hostname: "www.example.com" },
    ]);

    await reconcile();

    expect(account.gatewayDomains()).toEqual([GW]);
    expect([...account.routes.keys()]).toEqual([ROUTE]);
    expect(warnings("APP_HOST_OUTSIDE_BASE")).toEqual([
      expect.objectContaining({
        message: expect.stringContaining("www.example.com"),
        data: { hosts: ["www.example.com"] },
      }),
    ]);
  });

  it("does not replace a changed set of live domains with the recorded list", async () => {
    await installedBeforeWildcard();
    account.publishAsBeforeWildcard(GW, [`extra.${GW}`]);
    const uploads = account.deploys.length;
    await expect(deployOnSubdomain({ reason: "upgrade" })).rejects.toMatchObject({ code: "APP_DOMAINS_CHANGED" });
    expect(account.deploys).toHaveLength(uploads);
    expect(account.gatewayDomains()).toContain(`extra.${GW}`);
  });

  it("replaces its own upload from a run that stopped after publishing the hostname, without asking", async () => {
    // The account's first Worker: cf put the version, its Custom Domain and
    // its route live, then stopped for the workers.dev subdomain. The
    // install row is as the live run of 2026-10-24 left it: written before
    // the upload, never updated with the version.
    account.workersDevSubdomain = false;
    await expect(deployOnSubdomain()).rejects.toMatchObject({ action: "register_workers_subdomain" });
    expect(account.gatewayDomains()).toEqual([GW]);
    expect(account.dnsRecords).toEqual([wildcardRecord(), placeholder(GW)]);
    gatewayDb().sqlite.exec(
      "UPDATE _everyapp_install SET live_version_id = NULL, jwt_public_key = NULL, deployment_mode = NULL",
    );
    await expect(readInstall(gatewayD1())).resolves.toMatchObject({ liveDomains: [], appWildcard: false });
    const firstVersion = account.workers.get("every-app-gateway")!.versions.at(-1);
    account.workersDevSubdomain = true;
    events = [];

    // Unattended, the same deploy goes through: the hostname's record is
    // the Gateway's own, so is the wildcard's, and so is the Worker.
    const result = await deployOnSubdomain();

    expect(result).toMatchObject({ firstDeploy: false, domains: [GW], newHosts: [GW], newWildcard: true });
    expect(dnsCalls("create")).toHaveLength(1);
    expect(account.dnsRecords).toEqual([wildcardRecord(), expect.objectContaining(placeholder(GW))]);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "progress",
        step: "gateway.domains",
        message: `${GW} is already this Gateway's Custom Domain (an earlier run published it, then stopped)`,
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "step",
        step: "gateway.resume",
        status: "ok",
        message: `Replacing the Gateway an earlier run uploaded at ${GW}\nThat run stopped before it could finish; nothing uses that upload yet.`,
        data: { gatewayHost: GW },
      }),
    );
    expect(events.some((event) => event["code"] === "DNS_RECORD_CONFLICT" || event["action"] === "rerun_interactive")).toBe(false);
    // Nothing moved: it never had an address per app.
    expect(wildcardSteps()).toEqual([]);
    // The row's first upload: a new key pair, recorded with the version.
    const upload = account.deploys.at(-1)!;
    expect(upload.secrets).toHaveProperty("JWT_PUBLIC_KEY");
    const row = (await readInstall(gatewayD1()))!;
    expect(row.liveVersionId).toBe(account.workers.get("every-app-gateway")!.versions.at(-1));
    expect(row.liveVersionId).not.toBe(firstVersion);
    expect(row).toMatchObject({
      liveDomains: [GW],
      appWildcard: true,
      jwtPublicKey: upload.secrets!["JWT_PUBLIC_KEY"],
      deploymentMode: "self_hosted",
    });
  });

  it("still asks before replacing a Gateway Worker that doesn't hold the row's hostname", async () => {
    // A row that never recorded an upload, and a Worker by the Gateway's
    // name whose Custom Domain is some other hostname: not this install's.
    account.failNextDeploy = `You need a workers.dev subdomain before your first upload. Register one: https://dash.cloudflare.com/${ACCOUNT_ID}/workers/onboarding`;
    await expect(deployOnSubdomain()).rejects.toMatchObject({ action: "register_workers_subdomain" });
    account.workers.set("every-app-gateway", {
      versions: ["elsewhere-1"],
      config: { name: "every-app-gateway", env: {} },
      secrets: {},
    });
    account.customDomains.set("tools.example.com", "every-app-gateway");
    const deploys = account.deploys.length;

    await expect(deployOnSubdomain()).rejects.toMatchObject({
      action: "rerun_interactive",
      data: { workerName: "every-app-gateway", versionId: "elsewhere-1" },
    });
    expect(account.deploys).toHaveLength(deploys);
    expect(events.some((event) => event["step"] === "gateway.resume")).toBe(false);
  });
});

describe("reconcileGateway", () => {
  beforeEach(async () => {
    await deployGateway();
  });

  it("binds the apps that are uploaded, and nothing else", async () => {
    seedApps([
      { slug: "todo", worker: "every-acme-todo", status: "active" },
      { slug: "chef", worker: "every-acme-chef", status: "binding" },
      { slug: "gym", worker: "every-acme-gym", status: "disabled" },
      { slug: "notes", worker: "every-acme-notes", status: "pending" },
      { slug: "gone", worker: "every-acme-gone", status: "deleted" },
      // A row pointing at someone else's Worker is never bound.
      { slug: "billing", worker: "billing-api", status: "active" },
    ]);

    const result = await reconcile();

    expect(result.changed).toBe(true);
    expect(account.gatewayBindings()).toEqual([
      "every-acme-chef",
      "every-acme-gym",
      "every-acme-todo",
    ]);
    expect(events).toContainEqual(
      expect.objectContaining({ type: "warning", code: "APP_NOT_BOUND" }),
    );
    // The same release, untouched by the reconcile.
    expect(account.deploys.at(-1)!.config["env"].EVERYAPP_RELEASE.value.sha256).toBe(
      release.manifest.sha256,
    );
    expect(account.deploys.at(-1)!.secrets).toBeNull();
  });

  it("skips an app whose Worker is gone, and binds the rest", async () => {
    seedApps([
      { slug: "todo", worker: "every-acme-todo", status: "active" },
      // Marked deployed, but its Worker was deleted by hand.
      { slug: "chef", worker: "every-acme-chef", status: "active", missing: true },
    ]);

    await expect(reconcile()).resolves.toMatchObject({ changed: true });

    expect(account.gatewayBindings()).toEqual(["every-acme-todo"]);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "warning",
        code: "APP_WORKER_MISSING",
        message: expect.stringMatching(/^Skipping chef: its Worker is missing\n/),
      }),
    );
    // Bound as the registry says, less the missing one: nothing to redo.
    await expect(reconcile()).resolves.toMatchObject({ changed: false });
  });

  it("does nothing when the live gateway already binds the registry's apps", async () => {
    seedApps([{ slug: "todo", worker: "every-acme-todo", status: "active" }]);
    await reconcile();
    const deploys = account.deploys.length;

    await expect(reconcile()).resolves.toMatchObject({ changed: false });
    expect(account.deploys).toHaveLength(deploys);
  });

  const migrations = () =>
    account.cf.calls.filter(
      (call) => call.args.slice(0, 3).join(" ") === "d1 migrations list",
    ).length;

  it("redeploys the release that is live without migrating anything", async () => {
    seedApps([{ slug: "todo", worker: "every-acme-todo", status: "active" }]);
    const before = migrations();

    await reconcile();

    expect(migrations()).toBe(before);
    expect(account.deploys.at(-1)!.config["env"].EVERYAPP_RELEASE.value).toEqual({
      version: "0.2.0",
      sha256: release.manifest.sha256,
    });
  });

  it("takes another build of the live sources as the live release, since builds differ byte for byte", async () => {
    // Installed from sources whose tree hash is "tree-1".
    gatewayDb().sqlite.exec("UPDATE _everyapp_install SET source_tree_sha256 = 'tree-1'");
    seedApps([{ slug: "todo", worker: "every-acme-todo", status: "active" }]);
    // Another machine's build of the same tree: another SHA-256.
    const rebuilt = await buildGatewayRelease({ builtAt: "2026-10-12T06:00:00.000Z" });
    const before = migrations();

    await reconcile({
      force: true,
      openRelease: () => openRelease(rebuilt, { origin: { kind: "checkout" }, treeSha256: "tree-1", committedAt: null }),
    });

    // A rebind, not an upgrade: nothing migrated, nothing asked.
    expect(migrations()).toBe(before);
    expect(account.gatewayBindings()).toEqual(["every-acme-todo"]);
  });

  it("marks only a release Every App published, so only those Gateways send usage reports", async () => {
    const stamp = () => account.deploys.at(-1)!.config["env"].EVERYAPP_RELEASE.value;
    const newer = await buildGatewayRelease({ version: "0.2.0", builtAt: "2026-10-13T00:00:00.000Z" });
    const from = (origin: GatewayRelease["source"]["origin"]) =>
      reconcile({ force: true, openRelease: () => openRelease(newer, { origin }) });

    // A build from a checkout, a fork's release, a URL and a file: never.
    await from({ kind: "checkout" });
    expect(stamp()).not.toHaveProperty("published");
    await from({ kind: "github", repo: "acme/every-app", tag: "gateway-v0.2.0" });
    expect(stamp()).not.toHaveProperty("published");
    await from({ kind: "file", path: newer });
    expect(stamp()).not.toHaveProperty("published");

    await from({ kind: "github", repo: "every-app/every-app", tag: "gateway-v0.2.0" });
    expect(stamp()).toMatchObject({ version: "0.2.0", published: true });
  });

  it("deploys the release this checkout builds, upgrading the gateway when it is newer", async () => {
    seedApps([{ slug: "todo", worker: "every-acme-todo", status: "active" }]);
    const newer = await buildGatewayRelease({
      version: "0.2.0",
      builtAt: "2026-10-13T00:00:00.000Z",
    });
    const before = migrations();

    await reconcile({ force: true, openRelease: () => openRelease(newer) });

    // Bookmarked and migrated first, as any upgrade.
    expect(migrations()).toBe(before + 1);
    const live = account.deploys.at(-1)!.config["env"].EVERYAPP_RELEASE.value;
    expect(live.sha256).not.toBe(release.manifest.sha256);
    expect((await readInstall(gatewayD1()))!).toMatchObject({
      releaseSha256: live.sha256,
      liveAppWorkers: ["every-acme-todo"],
    });
  });

  it("refuses, under the lease, to put back a release older than one an upgrade made live meanwhile", async () => {
    seedApps([{ slug: "todo", worker: "every-acme-todo", status: "active" }]);
    const newer = await laterBuild();
    try {
      // An upgrade holds the lease; the install row still names release A.
      const upgrade = await holdLease(gatewayD1(), "gateway", LeasePurpose.GatewayUpgrade);
      let upgraded = false;

      await expect(
        reconcile({
          force: true,
          leaseWaitMs: 60_000,
          // While the reconcile waits for the lease, the upgrade finishes.
          sleep: async () => {
            if (upgraded) return;
            upgraded = true;
            await upgrade.release();
            await deployGateway({ reason: "upgrade", release: newer });
          },
        }),
      ).rejects.toMatchObject({ code: "GATEWAY_UPDATED", retryable: true });

      expect(upgraded).toBe(true);
      expect(account.gatewayRelease()?.sha256).toBe(newer.manifest.sha256);
      expect((await readInstall(gatewayD1()))!.releaseSha256).toBe(newer.manifest.sha256);
    } finally {
      await newer.cleanup();
    }
  });

  it("takes the install row's word for what is live: cf alone stops it over a dashboard edit", async () => {
    seedApps([{ slug: "todo", worker: "every-acme-todo", status: "active" }]);
    // A version the row doesn't name.
    account.workers.get("every-app-gateway")!.versions.push("dashboard-2");
    account.strictAbortNextDeploy = true;

    await expect(reconcile()).rejects.toMatchObject({ action: "rerun_interactive" });

    // At a terminal, cf runs again attached and asks its own question; the
    // row's release goes live.
    account.strictAbortNextDeploy = true;
    await reconcile({ interactive: true });
    expect(account.deploys.at(-1)!.mode).toBe("interactive");
    expect((await readInstall(gatewayD1()))!.liveVersionId).toBe(
      account.workers.get("every-app-gateway")!.versions.at(-1),
    );
  });

  it("leaves no release it opened behind when it fails", async () => {
    const older = await buildGatewayRelease({
      version: "0.2.0",
      builtAt: "2026-10-11T00:00:00.000Z",
    });
    const opened = () =>
      fs
        .readdirSync(path.join(home, ".everyapp", "cf", "tmp"))
        .filter((entry) => entry.startsWith("gateway-release-"));
    const before = opened();

    await expect(
      reconcile({ force: true, openRelease: () => openRelease(older) }),
    ).rejects.toMatchObject({ code: "GATEWAY_UPDATED" });

    expect(opened()).toEqual(before);
  });

  it("sends a setting with the redeploy, in the secrets file", async () => {
    await reconcile({ stagedSecrets: { OPENAI_API_KEY: "sk-test" } });

    expect(account.deploys.at(-1)!.secrets).toEqual({ OPENAI_API_KEY: "sk-test" });
    expect(account.deploys.at(-1)!.args.join(" ")).not.toContain("sk-test");
  });
});
