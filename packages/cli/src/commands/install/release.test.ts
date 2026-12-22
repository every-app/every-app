/**
 * App releases end to end: `everyapp release` packs the app the fake
 * Cloudflare builds (the SDK's real everyAppWorker(), tenant-neutral), and
 * `everyapp install <tarball | github url>` installs the release into a
 * Gateway this CLI deployed, with no checkout of the app. The hosted gateway's own reader of a release
 * (apps/every-app-gateway/src/server/deploy/{tar,release}.ts) reads what
 * the packer writes.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BUILD_SENTINEL } from "@every-app/sdk/cloudflare";
import {
  describeAppOrigin,
  fetchAppRelease,
  openAppRelease,
  packAppRelease,
  type AppRelease,
} from "@/lib/app/release";
import { cfD1Database } from "@/lib/cf/d1";
import type { CfCall, CfRunner } from "@/lib/cf/runner";
import { applyGateway } from "@/lib/gateway/apply";
import { LeasePurpose } from "@/lib/gateway/lease";
import { hashReleaseTree, openRelease, type GatewayRelease } from "@/lib/gateway/release";
import { ensureGatewayResources } from "@/lib/gateway/resources";
import type { EveryAppCliManifest } from "@/lib/manifest";
import type { PostgresConnector } from "@/lib/migrations/drizzlePostgres";
import { createNdjsonSink } from "@/lib/output/events";
import { ACCOUNT_ID, FakeCloudflare } from "@/test/fakeCloudflare";
import { fakeGithubReleases } from "@/test/fakeGithub";
import { buildGatewayRelease, releaseSource } from "@/test/gatewayRelease";
import { GatewayWorker } from "@/test/gatewayWorker";
import { holdLease } from "@/test/holdLease";
import { makeTestHome } from "@/test/home";
import { deployApp } from "../deploy/deployApp";
import { bundleApp } from "../release/bundleApp";

// The hosted gateway's release reader, loaded by path: it is another package.
const GATEWAY_DEPLOY = "../../../../../apps/every-app-gateway/src/server/deploy";
interface GatewayReader {
  readTar(archive: Uint8Array, limits: { maxFiles: number }): Map<string, Uint8Array>;
}
interface GatewayRelease_ {
  bundleFromRelease(files: ReadonlyMap<string, Uint8Array>): Promise<{
    release: { appId: string; version: string };
    bundle: {
      worker: Record<string, any>;
      modules: Map<string, Uint8Array>;
      migrations: Array<{ name: string; sql: string }>;
      manifest: Record<string, unknown>;
    };
  }>;
}

const TODO: EveryAppCliManifest = {
  id: "todo",
  name: "Todos",
  resources: {
    d1: ["DB"],
    kv: ["KV"],
    durableObjects: [{ name: "USER_SYNC", className: "UserSyncDO" }],
  },
};

let account: FakeCloudflare;
let worker: GatewayWorker;
let gatewayTarball: string;
let gatewayRelease: GatewayRelease;
let appDir: string;
let elsewhere: string;
let home: string;
let events: Array<Record<string, any>>;
const opened: AppRelease[] = [];

const out = () => createNdjsonSink((line) => events.push(JSON.parse(line)));
const seams = { sleep: async () => undefined, leaseWaitMs: 0 };
const rebind = {
  ...seams,
  openRelease: () => openRelease(gatewayTarball),
  source: () => releaseSource(gatewayTarball),
};
const live = () => ({ fetch: worker.fetch, sleep: async () => undefined });

beforeEach(async () => {
  events = [];
  home = makeTestHome();
  vi.stubEnv("HOME", home);
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "");
  account = new FakeCloudflare();
  worker = new GatewayWorker(account);
  gatewayTarball = await buildGatewayRelease();
  gatewayRelease = await openRelease(gatewayTarball);
  const resources = await ensureGatewayResources(account.cf);
  await applyGateway({
    cf: account.cf,
    out: out(),
    reason: "deploy",
    release: gatewayRelease,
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
  fs.writeFileSync(path.join(appDir, "package.json"), JSON.stringify({ name: "todo", version: "1.4.0" }));
  fs.mkdirSync(path.join(appDir, "drizzle", "meta"), { recursive: true });
  fs.writeFileSync(
    path.join(appDir, "drizzle", "0000_init.sql"),
    "CREATE TABLE todos (id text PRIMARY KEY, title text);",
  );
  fs.writeFileSync(
    path.join(appDir, "drizzle", "meta", "_journal.json"),
    JSON.stringify({ entries: [{ tag: "0000_init", when: 1000 }] }),
  );
  // Where a person deploys a release from: no app there.
  elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), "everyapp-elsewhere-"));
  events = [];
});

afterEach(async () => {
  for (const release of opened.splice(0)) await release.cleanup();
  await gatewayRelease.cleanup();
  vi.unstubAllEnvs();
  for (const dir of [home, appDir, elsewhere]) fs.rmSync(dir, { recursive: true, force: true });
});

/** `everyapp release` in the app's directory. */
function bundle(manifest: EveryAppCliManifest = TODO) {
  account.apps.set(appDir, manifest);
  return bundleApp({
    cwd: appDir,
    manifest,
    outFile: "everyapp-release.tar.gz",
    out: out(),
    createCf: () => account.cf,
    installDeps: async () => undefined,
  });
}

function repack(tarball: string, edit: (json: any) => unknown): string {
  const staged = fs.mkdtempSync(path.join(home, "release-"));
  execFileSync("tar", ["-xzf", tarball, "-C", staged]);
  const file = path.join(staged, "release.json");
  fs.writeFileSync(file, JSON.stringify(edit(JSON.parse(fs.readFileSync(file, "utf8")))));
  const repacked = `${staged}.tar.gz`;
  execFileSync("tar", ["-czf", repacked, "-C", staged, "."]);
  return repacked;
}

async function open(tarball: string, options?: Parameters<typeof openAppRelease>[1]) {
  const release = await openAppRelease(tarball, options);
  opened.push(release);
  return release;
}

/** The release the Gateway recorded for todo, and whether it is the version it runs. */
function recordedRelease() {
  const [row] = account.database("every-app-gateway").all(
    `SELECT release_repo_url AS repoUrl, release_tag AS tag, release_sha256 AS sha256,
  release_version_id = version_id AS current FROM apps WHERE app_slug = 'todo'`,
  );
  return row;
}

/** `everyapp install <source>` from a directory with no app in it. */
function installRelease(release: AppRelease, options: { postgres?: PostgresConnector } = {}) {
  return deployApp({
    cwd: elsewhere,
    release,
    ...options,
    out: out(),
    createCf: () => account.cf,
    installDeps: async () => {
      throw new Error("a release installs no dependencies");
    },
    reconcile: rebind,
    live: live(),
  });
}

const builds = () => account.cf.calls.filter((call) => call.args[0] === "build").length;
const upload = (index = -1) =>
  account.deploys.filter((d) => d.workerName === "every-acme-todo").at(index)!;

describe("everyapp release", () => {
  it("refuses unsafe Worker config before packing the release", async () => {
    account.editBuild = (worker) => {
      worker["unsafe"] = { metadata: {} };
    };
    await expect(bundle()).rejects.toMatchObject({
      code: "APP_POLICY",
      message: expect.stringContaining("unsafe"),
    });
    expect(fs.existsSync(path.join(appDir, "everyapp-release.tar.gz"))).toBe(false);
  });

  it("checks the Worker files actually staged for packing, including linked directories", async () => {
    await bundle();
    const workers = path.join(appDir, ".cloudflare/output/v1/workers");
    const linked = path.join(appDir, "linked");
    fs.mkdirSync(linked);
    fs.writeFileSync(path.join(linked, "worker.config.json"), JSON.stringify({ unsafe: {} }));
    fs.symlinkSync(linked, path.join(workers, "linked"), "dir");

    const outFile = path.join(appDir, "again.tar.gz");
    await expect(packAppRelease({ cwd: appDir, manifest: TODO, outFile, cfVersion: "1.0.0" })).rejects.toMatchObject({
      code: "RELEASE_INVALID",
      message: expect.stringContaining("linked Worker sets unsafe"),
    });
    expect(fs.existsSync(outFile)).toBe(false);
  });

  it("packs a release of the app's tenant-neutral build that the CLI and the hosted gateway both read", async () => {
    const result = await bundle();
    const tarball = path.join(appDir, "everyapp-release.tar.gz");
    expect(result).toMatchObject({ tarball, version: "1.4.0", sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });

    // Only a release's own entries, without macOS's ._ files.
    const listing = execFileSync("tar", ["-tzf", tarball], { encoding: "utf8" }).split("\n").filter(Boolean);
    expect(new Set(listing.map((entry) => entry.replace(/^\.\//, "").split("/")[0]).filter(Boolean))).toEqual(
      new Set([".cloudflare", "migrations", "release.json"]),
    );
    expect(listing.some((entry) => path.basename(entry).startsWith("._"))).toBe(false);

    const release = await open(tarball);
    expect(release.release).toMatchObject({
      schema: 1,
      kind: "app",
      appId: "todo",
      version: "1.4.0",
      gitSha: "unknown",
      buildOutputVersion: "v1",
      sha256: result.sha256,
      migrations: [{ tag: "0000_init", when: 1000 }],
      cliVersion: expect.any(String),
    });
    // Its migrations are the release's migrations/.
    expect(release.manifest).toEqual({ ...TODO, migrations: { engine: "drizzle", dir: "migrations" } });
    expect(fs.readFileSync(path.join(release.dir, "migrations/0000_init.sql"), "utf8")).toContain("CREATE TABLE todos");
    const config = JSON.parse(
      fs.readFileSync(path.join(release.dir, ".cloudflare/output/v1/workers/default/worker.config.json"), "utf8"),
    );
    expect(config.name).toBe(BUILD_SENTINEL.workerName);
    expect(config.env.EVERYAPP_IDENTITY_ISSUER.value).toBe(BUILD_SENTINEL.gatewayUrl);
    expect(events.find((event) => event["step"] === "app.release")?.["message"]).toContain(
      `Packed todo 1.4.0 (${result.sha256.slice(0, 12)})`,
    );

    // The hosted gateway's reader agrees on every file and the hash.
    const { readTar } = (await import(/* @vite-ignore */ `${GATEWAY_DEPLOY}/tar.ts`)) as GatewayReader;
    const { bundleFromRelease } = (await import(/* @vite-ignore */ `${GATEWAY_DEPLOY}/release.ts`)) as GatewayRelease_;
    const files = readTar(gunzipSync(fs.readFileSync(tarball)), { maxFiles: 10_000 });
    const read = await bundleFromRelease(files);
    expect(read.release).toMatchObject({ appId: "todo", version: "1.4.0" });
    expect(read.bundle.worker["name"]).toBe(BUILD_SENTINEL.workerName);
    expect(read.bundle.migrations.map((migration) => migration.name)).toEqual(["0000_init.sql"]);
    expect([...read.bundle.modules.keys()]).toContain("index.js");
  });

  it("carries the provider specs the app bundles in release.json, and refuses one that isn't JSON", async () => {
    await bundle();
    const specsDir = path.join(appDir, ".everyapp", "providers");
    fs.mkdirSync(specsDir, { recursive: true });
    const northwind = {
      id: "northwind",
      name: "Northwind",
      docs: "https://developer.northwind.io/keys",
      hosts: ["api.northwind.io"],
      auth: { kind: "bearer", secret: "NORTHWIND_API_KEY" },
    };
    fs.writeFileSync(path.join(specsDir, "northwind.json"), JSON.stringify(northwind));
    const outFile = path.join(appDir, "with-providers.tar.gz");
    const packed = await packAppRelease({ cwd: appDir, manifest: TODO, outFile, cfVersion: "1.0.0" });
    expect(packed.providers).toEqual([northwind]);
    const opened = await openAppRelease(outFile);
    try {
      expect(opened.release.providers).toEqual([northwind]);
      // `.everyapp/` itself never ships: the specs ride in release.json alone.
      expect(fs.existsSync(path.join(opened.dir, ".everyapp"))).toBe(false);
    } finally {
      await opened.cleanup();
    }
    fs.writeFileSync(path.join(specsDir, "broken.json"), "{ not json");
    await expect(packAppRelease({ cwd: appDir, manifest: TODO, outFile, cfVersion: "1.0.0" })).rejects.toMatchObject({
      code: "RELEASE_PACK_FAILED",
      message: expect.stringContaining("broken.json isn't JSON"),
    });
    fs.rmSync(specsDir, { recursive: true });
  });

  it("refuses local state, a build that isn't production's, and Prisma migrations", async () => {
    await bundle();
    const outFile = path.join(appDir, "again.tar.gz");
    const pack = (manifest: EveryAppCliManifest = TODO) =>
      packAppRelease({ cwd: appDir, manifest, outFile, cfVersion: "1.0.0" });

    const devVars = path.join(appDir, ".cloudflare/output/v1/workers/default/assets/.dev.vars");
    fs.mkdirSync(path.dirname(devVars), { recursive: true });
    fs.writeFileSync(devVars, "SECRET=1");
    await expect(pack()).rejects.toMatchObject({
      code: "RELEASE_LOCAL_STATE",
      message: expect.stringContaining("assets/.dev.vars"),
    });
    fs.rmSync(devVars);

    fs.writeFileSync(
      path.join(appDir, ".cloudflare/output/v1/config.json"),
      JSON.stringify({ buildContext: { isPreview: false, mode: "development" } }),
    );
    await expect(pack()).rejects.toMatchObject({
      code: "RELEASE_PACK_FAILED",
      message: expect.stringContaining("isn't a production build"),
    });
    fs.writeFileSync(
      path.join(appDir, ".cloudflare/output/v1/config.json"),
      JSON.stringify({ buildContext: { isPreview: false, mode: "production" } }),
    );

    await expect(
      pack({
        id: "todo",
        database: { provider: "postgres" },
        migrations: { engine: "prisma", dialect: "postgresql" },
      } as EveryAppCliManifest),
    ).rejects.toMatchObject({ code: "RELEASE_MIGRATIONS_UNSUPPORTED" });
    expect(fs.existsSync(outFile)).toBe(false);
  });
});

describe("everyapp install <release>", () => {
  it.each([
    { version: "v1", directory: "default", unsafe: { capnp: { compiledSchema: "example.bin" } } },
    { version: "v0", directory: `${BUILD_SENTINEL.workerName}--audit`, unsafe: { metadata: {} } },
  ] as const)("refuses unsafe on $version Worker $directory even for an offline check", async ({ version, directory, unsafe }) => {
    account.buildOutputVersion = version;
    const { tarball } = await bundle({ ...TODO, workers: [{ name: "audit" }] });
    execFileSync("tar", ["-xzf", tarball, "-C", elsewhere]);
    const file = path.join(elsewhere, ".cloudflare/output", version, "workers", directory, "worker.config.json");
    const config = JSON.parse(fs.readFileSync(file, "utf8"));
    fs.writeFileSync(file, JSON.stringify({ ...config, unsafe }));
    // The publisher controls the checksum too.
    const manifest = path.join(elsewhere, "release.json");
    const release = JSON.parse(fs.readFileSync(manifest, "utf8"));
    fs.writeFileSync(manifest, JSON.stringify({ ...release, sha256: await hashReleaseTree(elsewhere) }));
    execFileSync("tar", ["-czf", tarball, "-C", elsewhere, "."]);

    // Both install and install --dry-run fetch and check the release first.
    await expect(fetchAppRelease(tarball, { out: out() })).rejects.toMatchObject({
      code: "RELEASE_INVALID",
      message: expect.stringContaining(`${directory} Worker sets unsafe`),
    });
  });

  it("requires approval for tool access declared inside the fetched release", async () => {
    const apps = { openmail: { tools: { get_outreach_messages: "read" as const }, why: "Show replies." } };
    const { tarball } = await bundle({ ...TODO, apps });
    const release = await open(tarball);
    await expect(deployApp({
      cwd: elsewhere,
      release,
      out: out(),
      createCf: () => account.cf,
      json: true,
      yes: true,
    })).rejects.toMatchObject({
      code: "CONFIRMATION_REQUIRED",
      data: { appId: "todo", appTools: apps },
    });
    expect(upload()).toBeUndefined();
  });

  it("installs a release with no checkout of the app, uploading what a deploy from its directory uploads", async () => {
    const { tarball } = await bundle();
    const release = await open(tarball);
    const before = builds();
    events = [];

    const result = await installRelease(release);

    expect(result).toMatchObject({ liveUrl: "https://todo.example.com", workerName: "every-acme-todo", live: true });
    // Nothing built or installed; the release's migrations applied.
    expect(builds()).toBe(before);
    expect(account.database("every-acme-todo").all("SELECT name FROM d1_migrations")).toEqual([
      { name: "0000_init.sql" },
    ]);
    expect(events.find((event) => event["step"] === "app.deploy")).toMatchObject({
      type: "step",
      data: { appId: "todo", version: "1.4.0", origin: tarball, firstDeploy: true },
    });
    // Nothing was built: the release was checked.
    expect(events.find((event) => event["step"] === "app.build")).toMatchObject({
      status: "ok",
      data: { release: true },
    });
    expect(
      events.find((event) => event["step"] === "app.schema" && event["type"] === "progress")?.["message"],
    ).toContain("publisher checked its migrations");
    // A file names no repository; its release.json has its SHA-256.
    expect(recordedRelease()).toEqual({ repoUrl: null, tag: null, sha256: release.release.sha256, current: 1 });
    const fromRelease = upload().config;
    expect(JSON.stringify(fromRelease)).not.toContain("sentinel");
    expect(fromRelease["name"]).toBe("every-acme-todo");
    // Its first recorded upload is the app's install, from a release.
    const queued = () =>
      account
        .database("every-app-gateway")
        .all("SELECT type, data FROM events ORDER BY rowid")
        .map((row) => ({ type: row["type"], data: JSON.parse(String(row["data"])) }));
    expect(queued()).toEqual([
      { type: "app.installed", data: expect.objectContaining({ app: expect.objectContaining({ id: "todo" }), source: "release" }) },
    ]);

    // The same app deployed from its directory uploads the same Worker.
    account.apps.set(appDir, TODO);
    await deployApp({
      cwd: appDir,
      manifest: TODO,
      out: out(),
      createCf: () => account.cf,
      installDeps: async () => undefined,
      reconcile: rebind,
      live: live(),
    });
    expect(upload().config).toEqual(fromRelease);
    // It no longer runs the release.
    expect(recordedRelease()).toEqual({ repoUrl: null, tag: null, sha256: null, current: null });
    expect(queued().map((event) => event.type)).toEqual(["app.installed", "app.updated"]);
  });

  it("records the release of an upload it keeps when binding the app fails", async () => {
    const { tarball } = await bundle();
    const release = await open(tarball);
    const { d1Id } = await ensureGatewayResources(account.cf);
    const upgrade = await holdLease(cfD1Database(account.cf, d1Id), "gateway", LeasePurpose.GatewayUpgrade);

    await expect(installRelease(release)).rejects.toMatchObject({ code: "LEASE_HELD" });
    await upgrade.release();
    // The version it records is that release's code, whenever the app goes live.
    expect(recordedRelease()).toEqual({ repoUrl: null, tag: null, sha256: release.release.sha256, current: 1 });
  });

  it("changes nothing on a Gateway from before releases were recorded, and says to update it", async () => {
    const { tarball } = await bundle();
    const gateway = account.database("every-app-gateway");
    gateway.sqlite.exec("DELETE FROM d1_migrations WHERE name = '0040_app_release_source.sql'");

    await expect(installRelease(await open(tarball))).rejects.toMatchObject({
      code: "GATEWAY_OUTDATED",
      rerun: expect.stringContaining("everyapp update"),
    });
    expect(gateway.all("SELECT id FROM apps")).toEqual([]);
    expect(upload()).toBeUndefined();
  });

  it("takes a GitHub repository's latest release, and directs missing releases to the publisher", async () => {
    const { tarball } = await bundle();
    const github = fakeGithubReleases({
      "acme/todo": [{ tag: "v1.4.0", assets: { "everyapp-release.tar.gz": tarball } }],
    });

    const release = await fetchAppRelease("https://github.com/acme/todo", { out: out(), fetch: github.fetch });
    opened.push(release);
    expect(release.origin).toEqual({ kind: "github", repo: "acme/todo", tag: "v1.4.0" });
    expect(describeAppOrigin(release.origin)).toBe("github.com/acme/todo (release v1.4.0)");
    // Redirected to the tag's asset, then to the asset host; anonymously.
    expect(github.requests.map((request) => new URL(request.url).hostname)).toEqual([
      "github.com",
      "github.com",
      "release-assets.githubusercontent.com",
    ]);
    expect(github.requests.every((request) => request.init?.credentials === "omit")).toBe(true);

    events = [];
    await installRelease(release);
    expect(events.find((event) => event["step"] === "app.deploy")?.["data"]).toMatchObject({
      version: "1.4.0",
      origin: "github.com/acme/todo (release v1.4.0)",
    });
    const recorded = {
      repoUrl: "https://github.com/acme/todo",
      tag: "v1.4.0",
      sha256: release.release.sha256,
      current: 1,
    };
    expect(recordedRelease()).toEqual(recorded);

    // An install that fails leaves the release that still runs.
    account.failNextDeploy = "Upload failed.";
    await expect(installRelease(await open(tarball))).rejects.toThrow();
    expect(recordedRelease()).toEqual(recorded);

    await expect(
      fetchAppRelease("https://github.com/acme/notes", { out: out(), fetch: github.fetch }),
    ).rejects.toMatchObject({
      code: "NO_RELEASE",
      message: "Couldn't find a public everyapp-release.tar.gz for acme/notes (latest release)",
      fix: "ask the maintainer to run everyapp release and attach everyapp-release.tar.gz to the GitHub release. In GitHub Actions, they can use everyapp release --publish.",
      rerun: undefined,
    });
    await expect(
      fetchAppRelease("https://github.com/acme/todo/releases/tag/v2", { out: out(), fetch: github.fetch }),
    ).rejects.toMatchObject({
      code: "NO_RELEASE",
      message: "Couldn't find a public everyapp-release.tar.gz for acme/todo release v2",
      fix: expect.stringContaining("everyapp release"),
    });
  });

  it("packs and installs an app that still builds with a cf beta, in Build Output v0", async () => {
    // The app's own cf writes v0; the CLI's cf 1.0 refuses v0 (the fake too).
    account.buildOutputVersion = "v0";
    const { tarball } = await bundle();
    const release = await open(tarball);
    expect(release.release.buildOutputVersion).toBe("v0");
    expect(fs.readdirSync(path.join(release.dir, ".cloudflare/output"))).toEqual(["v1"]);

    // The hosted gateway reads it as it is.
    const { readTar } = (await import(/* @vite-ignore */ `${GATEWAY_DEPLOY}/tar.ts`)) as GatewayReader;
    const { bundleFromRelease } = (await import(/* @vite-ignore */ `${GATEWAY_DEPLOY}/release.ts`)) as GatewayRelease_;
    const read = await bundleFromRelease(readTar(gunzipSync(fs.readFileSync(tarball)), { maxFiles: 10_000 }));
    expect(read.bundle.worker["name"]).toBe(BUILD_SENTINEL.workerName);

    // Installed with the CLI's cf, from the release upgraded to v1.
    await installRelease(release);
    const deploy = account.cf.calls.filter((call) => call.args[0] === "deploy").at(-1);
    expect(deploy?.cliCf).toBe(true);
    const fromRelease = upload().config;
    expect(fromRelease["name"]).toBe("every-acme-todo");

    // Deployed from its directory, with its own cf, at v0 as it built.
    account.apps.set(appDir, TODO);
    await deployApp({
      cwd: appDir,
      manifest: TODO,
      out: out(),
      createCf: () => account.cf,
      installDeps: async () => undefined,
      reconcile: rebind,
      live: live(),
    });
    expect(account.cf.calls.filter((call) => call.args[0] === "deploy").at(-1)?.cliCf).toBeUndefined();
    expect(upload().config).toEqual(fromRelease);
  });

  it("tells the person installing that a release this everyapp refuses needs a new release", async () => {
    const { tarball } = await bundle();
    // An older everyapp's release, with a field this one refuses.
    const stale = repack(tarball, (json) => ({
      ...json,
      cliVersion: "0.3.0-rc.3",
      manifest: {
        ...json.manifest,
        capabilities: { "google-workspace": { access: "write", scopes: ["gmail.readonly"], why: "Mail." } },
      },
    }));
    const github = fakeGithubReleases({
      "acme/todo": [{ tag: "v1.4.0", assets: { "everyapp-release.tar.gz": stale } }],
    });

    const refused = await fetchAppRelease("https://github.com/acme/todo", { out: out(), fetch: github.fetch }).catch(
      (error: unknown) => error,
    );
    expect(refused).toMatchObject({
      code: "RELEASE_INVALID",
      message: expect.stringMatching(
        /^acme\/todo v1\.4\.0 \(built with everyapp 0\.3\.0-rc\.3\) is refused by this everyapp \(.+\): .*an OAuth provider takes scopes, not both/,
      ),
      fix: expect.stringContaining("ask the maintainers of https://github.com/acme/todo to rebuild and publish"),
      rerun: undefined,
      data: { builtWith: "0.3.0-rc.3" },
    });
  });

  it("refuses a Gateway's release, and opening an app's as a Gateway's", async () => {
    const { tarball } = await bundle();
    await expect(openAppRelease(gatewayTarball)).rejects.toMatchObject({
      code: "RELEASE_INVALID",
      message: expect.stringContaining("is a gateway release, not an app release"),
    });
    await expect(openRelease(tarball)).rejects.toMatchObject({
      code: "RELEASE_INVALID",
      message: expect.stringContaining("is an app release, not a Gateway release"),
    });
  });

  it("uploads nothing when the Postgres connection stalls past the migration deadline", async () => {
    fs.writeFileSync(path.join(appDir, "drizzle.config.ts"), 'export default { dialect: "postgresql" };\n');
    const { tarball } = await bundle({
      id: "todo",
      name: "Todos",
      database: { provider: "postgres" },
      resources: { hyperdrive: [{ name: "HYPERDRIVE" }] },
      migrations: { engine: "drizzle", dialect: "postgresql", dir: "drizzle" },
    });
    const release = await open(tarball);
    fs.mkdirSync(path.join(elsewhere, ".everyapp"), { recursive: true });
    fs.writeFileSync(path.join(elsewhere, ".everyapp", "secrets.env"), "POSTGRES_DATABASE_URL=postgres://todo:pw@db.example.net:5432/todo\n");
    const uploadsBefore = account.deploys.length;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await expect(installRelease(release, {
        postgres: () => {
          vi.advanceTimersByTime(10 * 60_000);
          return new Promise<never>(() => {});
        },
      })).rejects.toMatchObject({ code: "MIGRATION_FAILED" });
      expect(account.deploys).toHaveLength(uploadsBefore);
    } finally {
      vi.useRealTimers();
    }
  });

  it("installs a Postgres app's release: its drizzle migrations, and Hyperdrive, from the URL in this directory's secrets file", async () => {
    const PASSWORD = "s3cret/pass";
    const DATABASE_URL = `postgres://todo:${encodeURIComponent(PASSWORD)}@db.example.net:6432/todo`;
    const POSTGRES_TODO: EveryAppCliManifest = {
      id: "todo",
      name: "Todos",
      database: { provider: "postgres" },
      resources: { hyperdrive: [{ name: "HYPERDRIVE" }] },
      migrations: { engine: "drizzle", dialect: "postgresql", dir: "drizzle", config: "pg.config.ts" },
    };
    fs.writeFileSync(
      path.join(appDir, "pg.config.ts"),
      'export default { dialect: "postgresql", migrations: { table: "ea_log", schema: "ops" } };\n',
    );
    const { tarball } = await bundle(POSTGRES_TODO);
    const release = await open(tarball);
    expect(release.manifest.migrations).toEqual({
      engine: "drizzle",
      dialect: "postgresql",
      dir: "migrations",
      config: "pg.config.ts",
    });
    const sent: string[] = [];
    const recorded: unknown[][] = [];
    const postgres: PostgresConnector = async (config) => {
      expect(config).toMatchObject({ host: "db.example.net", port: 6432, user: "todo", password: PASSWORD, database: "todo" });
      return {
        query: async (text, values) => {
          sent.push(text);
          if (text.includes("txid_current()")) return { rows: [{ xid: "42" }] };
          if (values) recorded.push(values);
          return { rows: [] };
        },
        end: async () => undefined,
      };
    };

    await expect(installRelease(release, { postgres })).rejects.toMatchObject({
      code: "POSTGRES_URL_MISSING",
      fix: "set POSTGRES_DATABASE_URL in .everyapp/secrets.env in this directory",
    });
    expect(account.database("every-app-gateway").all("SELECT id FROM apps")).toEqual([]);

    fs.mkdirSync(path.join(elsewhere, ".everyapp"), { recursive: true });
    fs.writeFileSync(path.join(elsewhere, ".everyapp", "secrets.env"), `POSTGRES_DATABASE_URL=${DATABASE_URL}?host=other.example.net\n`);
    await expect(installRelease(release, { postgres })).rejects.toMatchObject({ code: "DATABASE_URL_INVALID" });
    expect(account.database("every-app-gateway").all("SELECT id FROM apps")).toEqual([]);
    expect(sent).toEqual([]);

    fs.writeFileSync(path.join(elsewhere, ".everyapp", "secrets.env"), `POSTGRES_DATABASE_URL=${DATABASE_URL}\n`);
    const uploadsBefore = account.deploys.length;
    let uploadsAtMigration = -1;
    const result = await installRelease(release, {
      postgres: async (url) => {
        uploadsAtMigration = account.deploys.length;
        return postgres(url);
      },
    });

    expect(result).toMatchObject({ workerName: "every-acme-todo", live: true });
    expect(uploadsAtMigration).toBe(uploadsBefore);
    expect(sent).toContain("CREATE TABLE todos (id text PRIMARY KEY, title text);");
    expect(release.release.drizzleMigrationsTable).toEqual({ schema: "ops", table: "ea_log" });
    expect(sent.filter((text) => text.includes('"ops"."ea_log"'))).not.toEqual([]);
    expect(sent.join("\n")).not.toContain("__drizzle_migrations");
    const sql = fs.readFileSync(path.join(appDir, "drizzle", "0000_init.sql"), "utf8");
    expect(recorded).toEqual([[createHash("sha256").update(sql).digest("hex"), 1000]]);
    expect(events).toContainEqual(
      expect.objectContaining({
        step: "app.migrations",
        status: "ok",
        message: "Applied 0000_init to the app's Postgres database.",
        data: { dialect: "postgresql", engine: "drizzle", applied: ["0000_init"] },
      }),
    );
    expect(account.hyperdriveConfig("every-acme-todo--hyperdrive")).toMatchObject({
      origin: { host: "db.example.net", port: 6432, database: "todo", user: "todo" },
      password: PASSWORD,
    });
    const said = JSON.stringify(events);
    for (const secret of [DATABASE_URL, PASSWORD, encodeURIComponent(PASSWORD)]) expect(said).not.toContain(secret);
  });

  it("packs exactly the Postgres migrations install applies: both refuse the same ones, install before anything changes", async () => {
    const POSTGRES_TODO: EveryAppCliManifest = {
      id: "todo",
      name: "Todos",
      database: { provider: "postgres" },
      resources: { hyperdrive: [{ name: "HYPERDRIVE" }] },
      migrations: { engine: "drizzle", dialect: "postgresql", dir: "drizzle" },
    };
    const journal = (dir: string, value: unknown) =>
      fs.writeFileSync(path.join(dir, "meta", "_journal.json"), JSON.stringify(value));
    const broken: Array<[string, string, (dir: string) => void]> = [
      ["drizzle-kit's newer layout: <tag>/migration.sql, no journal", "RELEASE_MIGRATIONS_UNSUPPORTED", (dir) => {
        fs.rmSync(path.join(dir, "meta"), { recursive: true });
        fs.rmSync(path.join(dir, "0000_init.sql"));
        fs.mkdirSync(path.join(dir, "20250101000000_init"));
        fs.writeFileSync(path.join(dir, "20250101000000_init", "migration.sql"), "CREATE TABLE todos (id text);");
      }],
      ["out-of-order timestamps", "RELEASE_INVALID", (dir) =>
        journal(dir, { entries: [{ tag: "0000_init", when: 1000 }, { tag: "0001_old", when: 500 }] })],
      ["a journal with no entries list", "RELEASE_INVALID", (dir) => journal(dir, {})],
      ["a journal entry with no file", "RELEASE_INVALID", (dir) => journal(dir, { entries: [{ tag: "0001_gone", when: 2000 }] })],
      ["a valid first entry, then one with no file", "RELEASE_INVALID", (dir) =>
        journal(dir, { entries: [{ tag: "0000_init", when: 1000 }, { tag: "0001_gone", when: 2000 }] })],
      ["a tag that is a path", "RELEASE_INVALID", (dir) => journal(dir, { entries: [{ tag: "../0000_init", when: 1000 }] })],
    ];
    const good = path.join(os.tmpdir(), `everyapp-good-drizzle-${process.pid}`);
    fs.cpSync(path.join(appDir, "drizzle"), good, { recursive: true });
    fs.writeFileSync(path.join(appDir, "drizzle.config.ts"), 'export default { dialect: "postgresql" };\n');
    const { tarball } = await bundle(POSTGRES_TODO);
    fs.mkdirSync(path.join(elsewhere, ".everyapp"), { recursive: true });
    fs.writeFileSync(path.join(elsewhere, ".everyapp", "secrets.env"), "POSTGRES_DATABASE_URL=postgres://todo:pw@db.example.net:5432/todo\n");
    const postgres: PostgresConnector = async () => {
      throw new Error("install connected to the database");
    };
    try {
      for (const [what, code, breakIt] of broken) {
        fs.rmSync(path.join(appDir, "drizzle"), { recursive: true });
        fs.cpSync(good, path.join(appDir, "drizzle"), { recursive: true });
        breakIt(path.join(appDir, "drizzle"));
        await expect(bundle(POSTGRES_TODO), what).rejects.toMatchObject({
          code, fix: expect.stringContaining("fix the migration files and meta/_journal.json"),
          ...(what === "out-of-order timestamps" ? { message: "Invalid meta/_journal.json: timestamps must increase at 0001_old" } : {}),
        });

        const release = await open(tarball);
        breakIt(path.join(release.dir, "migrations"));
        await expect(installRelease(release, { postgres }), what).rejects.toMatchObject({
          code, fix: "ask the maintainer to publish a release with supported migrations",
        });
        expect(account.database("every-app-gateway").all("SELECT id FROM apps"), what).toEqual([]);
      }
    } finally {
      fs.rmSync(good, { recursive: true, force: true });
    }
  });

  it("refuses to pack a Postgres release whose drizzle config's out isn't the manifest's migrations.dir", async () => {
    const postgres: EveryAppCliManifest = {
      id: "todo",
      name: "Todos",
      database: { provider: "postgres" },
      resources: { hyperdrive: [{ name: "HYPERDRIVE" }] },
      migrations: { engine: "drizzle", dialect: "postgresql", dir: "drizzle" },
    };
    fs.writeFileSync(path.join(appDir, "drizzle.config.ts"), 'export default { dialect: "postgresql", out: "./migrations" };\n');
    await expect(bundle(postgres)).rejects.toMatchObject({
      code: "RELEASE_PACK_FAILED",
      message: expect.stringMatching(
        /^out in drizzle\.config\.ts is "\.\/migrations", but migrations\.dir in everyapp\.config\.ts is "drizzle"\n/,
      ),
    });

    fs.writeFileSync(path.join(appDir, "unset.config.ts"), 'export default { dialect: "postgresql" };\n');
    await expect(
      bundle({
        ...postgres,
        migrations: { engine: "drizzle", dialect: "postgresql", dir: "./migrations", config: "unset.config.ts" },
      }),
    ).rejects.toMatchObject({
      code: "RELEASE_PACK_FAILED",
      message: expect.stringMatching(
        /^out in unset\.config\.ts isn't set, so it is "drizzle", but migrations\.dir in everyapp\.config\.ts is "\.\/migrations"\n/,
      ),
    });

    fs.writeFileSync(path.join(appDir, "same.config.ts"), 'export default { dialect: "postgresql", out: "./drizzle/" };\n');
    await expect(
      bundle({ ...postgres, migrations: { ...postgres.migrations!, config: "same.config.ts" } }),
    ).resolves.toMatchObject({ tarball: expect.any(String) });
  });

  it("checks the drizzle config's out before the schema, so a release with both wrong names out", async () => {
    const kit = path.join(appDir, "node_modules", "drizzle-kit");
    fs.mkdirSync(kit, { recursive: true });
    fs.writeFileSync(
      path.join(kit, "package.json"),
      JSON.stringify({ name: "drizzle-kit", version: "0.31.11", bin: { "drizzle-kit": "bin.cjs" } }),
    );
    fs.writeFileSync(
      path.join(kit, "bin.cjs"),
      [
        'const fs = require("node:fs");',
        'const path = require("node:path");',
        'const config = process.argv[process.argv.indexOf("--config") + 1];',
        'fs.writeFileSync(path.join(path.dirname(config), "migrations", "0001_drift.sql"), "ALTER TABLE todos ADD COLUMN done boolean;");',
        "",
      ].join("\n"),
    );
    fs.writeFileSync(path.join(appDir, "drizzle.config.ts"), 'export default { dialect: "postgresql", out: "./migrations" };\n');
    const manifest: EveryAppCliManifest = {
      id: "todo",
      name: "Todos",
      database: { provider: "postgres" },
      resources: { hyperdrive: [{ name: "HYPERDRIVE" }] },
      migrations: { engine: "drizzle", dialect: "postgresql", dir: "drizzle" },
    };
    await expect(bundle(manifest)).rejects.toMatchObject({
      code: "RELEASE_PACK_FAILED",
      message: expect.stringMatching(
        /^out in drizzle\.config\.ts is "\.\/migrations", but migrations\.dir in everyapp\.config\.ts is "drizzle"\n/,
      ),
    });
    expect(events.filter((event) => event["step"] === "app.schema")).toEqual([]);
  });

  it("reads the drizzle config the app's build writes exactly once", async () => {
    const reads = path.join(appDir, "config-reads");
    const manifest: EveryAppCliManifest = {
      id: "todo",
      name: "Todos",
      database: { provider: "postgres" },
      resources: { hyperdrive: [{ name: "HYPERDRIVE" }] },
      migrations: { engine: "drizzle", dialect: "postgresql", dir: "drizzle" },
    };
    account.apps.set(appDir, manifest);
    const cf: CfRunner = {
      run: (call: CfCall) => {
        const args = typeof call.args === "function" ? [] : call.args;
        if (args[0] === "build") {
          fs.writeFileSync(path.join(appDir, "drizzle.config.ts"), [
            'import { appendFileSync } from "node:fs";',
            `appendFileSync(${JSON.stringify(reads)}, "read");`,
            'export default { dialect: "postgresql", out: "./drizzle" };',
          ].join("\n"));
        }
        return account.cf.run(call);
      },
      start: (call) => account.cf.start(call),
    };
    const { tarball } = await bundleApp({
      cwd: appDir,
      manifest,
      outFile: "everyapp-release.tar.gz",
      out: out(),
      createCf: () => cf,
      installDeps: async () => undefined,
    });

    expect(fs.readFileSync(reads, "utf8")).toBe("read");
    const release = await open(tarball);
    expect(release.release.drizzleMigrationsTable).toEqual({ schema: "drizzle", table: "__drizzle_migrations" });
  });

  it("refuses to open a Postgres release whose manifest doesn't say where its migrations are", async () => {
    fs.writeFileSync(path.join(appDir, "drizzle.config.ts"), 'export default { dialect: "postgresql" };\n');
    const { tarball } = await bundle({
      id: "todo",
      name: "Todos",
      database: { provider: "postgres" },
      resources: { hyperdrive: [{ name: "HYPERDRIVE" }] },
      migrations: { engine: "drizzle", dialect: "postgresql", dir: "drizzle" },
    });
    const dirless = repack(tarball, (json) => {
      const { dir: _dir, ...migrations } = json.manifest.migrations;
      return { ...json, manifest: { ...json.manifest, migrations } };
    });
    await expect(fetchAppRelease(dirless, { out: out() })).rejects.toMatchObject({
      code: "RELEASE_INVALID",
      message: expect.stringContaining("doesn't say where its Postgres migrations are; a release keeps them in migrations/"),
    });
  });

  it("refuses to open a release with Postgres migrations whose manifest drops its migrations", async () => {
    fs.writeFileSync(path.join(appDir, "drizzle.config.ts"), 'export default { dialect: "postgresql" };\n');
    const { tarball } = await bundle({
      id: "todo",
      name: "Todos",
      database: { provider: "postgres" },
      resources: { hyperdrive: [{ name: "HYPERDRIVE" }] },
      migrations: { engine: "drizzle", dialect: "postgresql", dir: "drizzle" },
    });
    const undeclared = repack(tarball, (json) => {
      const { migrations: _migrations, ...manifest } = json.manifest;
      return { ...json, manifest };
    });
    await expect(fetchAppRelease(undeclared, { out: out() })).rejects.toMatchObject({
      code: "RELEASE_INVALID",
      message: expect.stringContaining("records a Postgres migrations table, but its manifest doesn't say its migrations are drizzle on Postgres"),
    });
  });

  it("refuses a Postgres release that doesn't name its migrations table when it opens it, and on install before anything changes", async () => {
    fs.writeFileSync(path.join(appDir, "drizzle.config.ts"), 'export default { dialect: "postgresql" };\n');
    const { tarball } = await bundle({
      id: "todo",
      name: "Todos",
      database: { provider: "postgres" },
      resources: { hyperdrive: [{ name: "HYPERDRIVE" }] },
      migrations: { engine: "drizzle", dialect: "postgresql", dir: "drizzle" },
    });
    const stripped = repack(tarball, ({ drizzleMigrationsTable: _packed, ...json }) => json);
    await expect(fetchAppRelease(stripped, { out: out() })).rejects.toMatchObject({
      code: "RELEASE_INVALID",
      message: expect.stringContaining("migrations.table and migrations.schema"),
    });

    const release = await open(tarball);
    expect(release.release.drizzleMigrationsTable).toEqual({ schema: "drizzle", table: "__drizzle_migrations" });
    const { drizzleMigrationsTable: _recorded, ...unnamed } = release.release;
    fs.mkdirSync(path.join(elsewhere, ".everyapp"), { recursive: true });
    fs.writeFileSync(path.join(elsewhere, ".everyapp", "secrets.env"), "POSTGRES_DATABASE_URL=postgres://todo:pw@db.example.net:5432/todo\n");

    await expect(
      installRelease({ ...release, release: unnamed }, {
        postgres: async () => {
          throw new Error("install connected to the database");
        },
      }),
    ).rejects.toMatchObject({
      code: "RELEASE_INVALID",
      message: expect.stringContaining("migrations.table and migrations.schema"),
    });
    expect(account.database("every-app-gateway").all("SELECT id FROM apps")).toEqual([]);
  });

  it("refuses a release whose migrations are Prisma's before registering it", async () => {
    const { tarball } = await bundle();
    const release = await open(tarball);
    await expect(
      installRelease({
        ...release,
        manifest: {
          ...release.manifest,
          database: { provider: "postgres" },
          migrations: { engine: "prisma", dialect: "postgresql", dir: "migrations" },
        } as EveryAppCliManifest,
      }),
    ).rejects.toMatchObject({
      code: "RELEASE_MIGRATIONS_UNSUPPORTED",
      message: "todo can't be installed from this release because it uses Prisma migrations",
      fix: "ask the maintainer to publish a release with supported migrations",
    });
    expect(account.database("every-app-gateway").all("SELECT id FROM apps")).toEqual([]);
  });
});
