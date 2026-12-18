import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { bodyJson } from "@/test/cfBody";
import { validateManifestStrict } from "@every-app/perimeter/manifest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { removeApp } from "@/commands/delete";
import { readOwnedResources } from "@/lib/app/ownership";
import { cfD1Database } from "@/lib/cf/d1";
import { applyGateway } from "@/lib/gateway/apply";
import { openRelease, type GatewayRelease } from "@/lib/gateway/release";
import { ensureGatewayResources } from "@/lib/gateway/resources";
import type { EveryAppCliManifest } from "@/lib/manifest";
import { createNdjsonSink } from "@/lib/output/events";
import { ACCOUNT_ID, FakeCloudflare } from "@/test/fakeCloudflare";
import { buildGatewayRelease, releaseSource } from "@/test/gatewayRelease";
import { GatewayWorker } from "@/test/gatewayWorker";
import { makeTestHome } from "@/test/home";
import { deployApp } from "./deployApp";

const WORKER = "every-acme-notes";
const BUCKET = WORKER + "--lake";
const SECRET = "synthetic-test-secret";
const ID = "f".repeat(32);
const NOTES: EveryAppCliManifest = {
  id: "notes",
  resources: { r2: ["replays", { name: "lake", catalog: {}, sql: true }] },
};

let account: FakeCloudflare;
let worker: GatewayWorker;
let tarball: string;
let release: GatewayRelease;
let appDir: string;
let home: string;
let events: Array<Record<string, any>>;

const out = () => createNdjsonSink((line) => events.push(JSON.parse(line)));
const seams = { sleep: async () => undefined, leaseWaitMs: 0 };
const rebind = {
  ...seams,
  openRelease: () => openRelease(tarball),
  source: () => releaseSource(tarball),
};

beforeEach(async () => {
  events = [];
  home = makeTestHome();
  vi.stubEnv("HOME", home);
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "");
  account = new FakeCloudflare();
  worker = new GatewayWorker(account);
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
  appDir = fs.mkdtempSync(path.join(os.tmpdir(), "everyapp-basin-"));
  fs.writeFileSync(
    path.join(appDir, "cloudflare.config.ts"),
    "export default defineConfig((ctx) => ({ worker: everyAppWorker({ manifest, entrypoint, ctx }) }));\n",
  );
  events = [];
});

afterEach(async () => {
  await release.cleanup();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(appDir, { recursive: true, force: true });
});

function deploy(manifest: EveryAppCliManifest = NOTES, sink = out()) {
  account.apps.set(appDir, manifest);
  return deployApp({
    cwd: appDir,
    manifest,
    out: sink,
    createCf: () => account.cf,
    installDeps: async () => undefined,
    reconcile: rebind,
    live: { fetch: worker.fetch, sleep: async () => undefined },
  });
}

const registry = () =>
  cfD1Database(account.cf, [...account.databases].find(([, db]) => db.name === "every-app-gateway")![0]);

const calls = (action: string) => account.cf.calls.filter((c) => c.args.slice(0, 3).join(" ") === action);
const remove = (purge = false) =>
  removeApp({
    appId: "notes",
    out: out(),
    interactive: false,
    purge,
    createCf: () => account.cf,
    reconcile: rebind,
  });
beforeEach(() => {
  let enabled = false;
  account.cf.override(["basin-catalog", "get", BUCKET], () =>
    enabled
      ? {
          stdout: JSON.stringify({
            status: "active",
            name: ACCOUNT_ID + "_" + BUCKET,
            catalog_uri: "https://catalog.cloudflarestorage.com/" + ACCOUNT_ID + "/" + BUCKET,
          }),
        }
      : { exitCode: 1, stderr: "[40401] Warehouse not found" },
  );
  account.cf.override(["basin-catalog", "enable", BUCKET], () => {
    expect(account.buckets.has(BUCKET)).toBe(true);
    enabled = true;
    return { stdout: "{}" };
  });
  account.cf.override(["accounts", "tokens", "create"], (call) => ({
    stdout: JSON.stringify({ ...bodyJson<object>(call), id: ID, value: SECRET }),
  }));
  account.cf.override(["accounts", "tokens", "delete"], { stdout: "{}" });
});

describe("Basin on an app-owned R2 bucket", () => {
  it("installs the catalog, passes the constrained token only to the app and reuses it", async () => {
    await deploy();
    await deploy();
    const [call] = calls("accounts tokens create");
    expect(calls("accounts tokens create")).toHaveLength(1);
    expect(bodyJson(call!)).toMatchObject({
      policies: [
        {
          effect: "allow",
          resources: { [`com.cloudflare.edge.r2.bucket.${ACCOUNT_ID}_default_${BUCKET}`]: "*" },
          permission_groups: [
            { id: "f45430d92e2b4a6cb9f94f2594c141b8" },
            { id: "d229766a2f7f4d299f20eaa8c9b1fde9" },
            { id: "bf7481a1826f439697cb59a20b22293e" },
          ],
        },
      ],
    });
    const uploads = account.deploys.filter((u) => u.workerName === WORKER);
    expect(uploads[0]!.config["env"]["LAKE_CATALOG"]).toMatchObject({
      type: "json",
      value: {
        bucket: BUCKET,
        warehouse: ACCOUNT_ID + "_" + BUCKET,
        sqlUrl: `https://api.sql.cloudflarestorage.com/api/v1/accounts/${ACCOUNT_ID}/basin-sql/query/${BUCKET}`,
      },
    });
    expect(uploads[0]!.secrets?.["BASIN_TOKEN"]).toBe(SECRET);
    expect(uploads[1]!.secrets).not.toHaveProperty("BASIN_TOKEN");
    const records = await readOwnedResources(registry(), WORKER);
    expect(records).toContainEqual(
      expect.objectContaining({ kind: "basin-token", resourceId: ID, name: BUCKET }),
    );
    expect(
      JSON.stringify([events, records, account.cf.calls.map((c) => c.args), uploads.map((u) => u.config)]),
    ).not.toContain(SECRET);
    await remove();
    expect(calls("accounts tokens delete").map((c) => c.args[3])).toEqual([ID]);
    await remove(true);
    expect(calls("accounts tokens delete")).toHaveLength(1);
  });
  it("supports OpenHawk's existing catalog and BASIN_TOKEN declaration and cleans up on opt-out", async () => {
    await deploy(
      validateManifestStrict({
        id: "notes",
        resources: { r2: ["replays", "symbols", { name: "lake", catalog: {} }] },
        secrets: [{ name: "BASIN_TOKEN", why: "Archive events." }],
      }),
    );
    expect(calls("accounts tokens create")).toHaveLength(1);
    await deploy({ id: "notes", resources: { r2: ["replays", "lake"] } });
    expect(calls("accounts tokens delete")).toHaveLength(1);
  });
  it("retires a live but unregistered Basin grant when both recorded and next manifests omit Basin", async () => {
    const plain = { id: "notes", resources: { r2: ["lake"] } };
    await deploy(plain);
    const interrupt = createNdjsonSink((line) => {
      const event = JSON.parse(line);
      if (event.step === "app.upload" && event.status === "ok") throw new Error("interrupted after upload");
    });
    await expect(deploy(NOTES, interrupt)).rejects.toThrow("interrupted after upload");
    expect(account.workers.get(WORKER)!.secrets["BASIN_TOKEN"]).toBe(SECRET);
    expect(calls("accounts tokens delete")).toHaveLength(0);
    await deploy(plain);
    await deploy(plain);
    expect(calls("accounts tokens delete").map((c) => c.args[3])).toEqual([ID]);
    expect(calls("accounts tokens create")).toHaveLength(1);
  });
  it("never touches a manual token", async () => {
    await deploy({ id: "notes", resources: { r2: ["lake"] } });
    account.workers.get(WORKER)!.secrets["BASIN_TOKEN"] = "manual";
    await deploy();
    await remove(true);
    expect(calls("accounts tokens create")).toHaveLength(0);
    expect(calls("accounts tokens delete")).toHaveLength(0);
  });
  it("refuses someone else's bucket before enabling a catalog or granting permissions", async () => {
    account.buckets.set(BUCKET, { objects: 0 });
    await expect(deploy()).rejects.toMatchObject({ code: "RESOURCE_NAME_TAKEN" });
    expect(calls("accounts tokens create")).toHaveLength(0);
    expect(account.cf.calls.some((c) => c.args[0] === "basin-catalog")).toBe(false);
  });
  it("refuses and revokes an account-wide grant before upload", async () => {
    account.cf.override(["accounts", "tokens", "create"], {
      stdout: JSON.stringify({
        id: ID,
        value: SECRET,
        policies: [{ effect: "allow", resources: { "*": "*" }, permission_groups: [] }],
      }),
    });
    await expect(deploy()).rejects.toMatchObject({ code: "CF_OUTPUT" });
    expect(calls("accounts tokens delete")).toHaveLength(1);
    expect(account.workers.has(WORKER)).toBe(false);
    expect(JSON.stringify(events)).not.toContain(SECRET);
  });
  it("keeps an invalid grant tracked if Cloudflare refuses to revoke it", async () => {
    account.cf.override(["accounts", "tokens", "create"], {
      stdout: JSON.stringify({ id: ID, value: SECRET, policies: [] }),
    });
    account.cf.override(["accounts", "tokens", "delete"], { exitCode: 1, stderr: "403 denied" });
    for (let i = 0; i < 2; i++) await expect(deploy()).rejects.toThrow("Could not revoke Basin token");
    expect(calls("accounts tokens create")).toHaveLength(1);
    expect(account.workers.has(WORKER)).toBe(false);
    expect(JSON.stringify(events)).not.toContain(SECRET);
  });
  it("does not echo a failed grant or retry with a broader scope", async () => {
    account.cf.override(["accounts", "tokens", "create"], { exitCode: 1, stderr: "403 " + SECRET });
    await expect(deploy()).rejects.toMatchObject({
      code: "CF_AUTH",
      message: expect.not.stringContaining(SECRET),
    });
    expect(calls("accounts tokens create")).toHaveLength(1);
    expect(account.workers.has(WORKER)).toBe(false);
    expect(JSON.stringify(events)).not.toContain(SECRET);
  });
  it("retries failed revocation after upload without issuing a third token", async () => {
    await deploy();
    const other = WORKER + "--other";
    const next: EveryAppCliManifest = {
      id: "notes",
      resources: { r2: [{ name: "other", catalog: {}, sql: true }] },
    };
    account.cf.override(["basin-catalog", "get", other], {
      stdout: JSON.stringify({
        status: "active",
        name: "other",
        catalog_uri: "https://catalog.cloudflarestorage.com/" + ACCOUNT_ID + "/" + other,
      }),
    });
    account.cf.override(["accounts", "tokens", "create"], (call) => ({
      stdout: JSON.stringify({
        ...bodyJson<object>(call),
        id: "b".repeat(32),
        value: "replacement",
      }),
    }));
    account.cf.override(["accounts", "tokens", "delete", ID], { exitCode: 1, stderr: "403 denied" });
    for (let i = 0; i < 3; i++) await expect(deploy(next)).rejects.toThrow("Could not revoke Basin token");
    expect(calls("accounts tokens create")).toHaveLength(2);
    account.cf.override(["accounts", "tokens", "delete", ID], { stdout: "{}" });
    await deploy(next);
    expect(calls("accounts tokens create")).toHaveLength(2);
  });
  it("retries failed cleanup before issuing a replacement for an upload failure", async () => {
    account.cf.override(["deploy"], { exitCode: 1, stderr: "upload failed" });
    account.cf.override(["accounts", "tokens", "delete"], { exitCode: 1, stderr: "403 denied" });
    for (let i = 0; i < 3; i++) await expect(deploy()).rejects.toThrow("Could not revoke Basin token");
    expect(calls("accounts tokens create")).toHaveLength(1);
  });
  it("revokes a newly created credential on a failed upload", async () => {
    account.cf.override(["deploy"], { exitCode: 1, stderr: "upload failed" });
    await expect(deploy()).rejects.toThrow("upload failed");
    expect(calls("accounts tokens delete")).toHaveLength(1);
    expect(await readOwnedResources(registry(), WORKER)).not.toContainEqual(
      expect.objectContaining({ kind: "basin-token" }),
    );
  });
});
