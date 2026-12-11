import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { removeApp } from "@/commands/delete";
import { readOwnedResources } from "@/lib/app/ownership";
import { readTokenFingerprint } from "@every-app/perimeter/install";
import { cfD1Database } from "@/lib/cf/d1";
import { putR2Object } from "@/lib/cf/r2";
import { applyGateway } from "@/lib/gateway/apply";
import { openRelease, type GatewayRelease } from "@/lib/gateway/release";
import { ensureGatewayResources } from "@/lib/gateway/resources";
import type { EveryAppCliManifest } from "@/lib/manifest";
import { createNdjsonSink } from "@/lib/output/events";
import { reportFailure } from "@/lib/output/report";
import { ACCOUNT_ID, FakeCloudflare } from "@/test/fakeCloudflare";
import { buildGatewayRelease, releaseSource } from "@/test/gatewayRelease";
import { GatewayWorker } from "@/test/gatewayWorker";
import { makeTestHome } from "@/test/home";
import { deployApp } from "./deployApp";

const WORKER = "every-acme-events";
const HELPER = `${WORKER}--ingest`;
const BUCKET = `${WORKER}--lake`;
const STREAM = "every_acme_events__events";
const SINK = `${STREAM}__sink`;
const PIPELINE = `${STREAM}__pipeline`;
const TOKEN = "cf-token-not-a-real-one";

type PipelineField = NonNullable<NonNullable<EveryAppCliManifest["resources"]>["pipelines"]>[number]["schema"][number];

const SCHEMA: PipelineField[] = [
  { name: "uuid", type: "string", required: true },
  { name: "event", type: "string", required: true },
  { name: "properties", type: "json" },
  { name: "timestamp", type: "timestamp", required: true },
];

const EVENTS_APP: EveryAppCliManifest = {
  id: "events",
  resources: {
    d1: ["DB"],
    r2: [{ name: "LAKE", catalog: {} }],
    pipelines: [
      {
        name: "EVENTS",
        bucket: "LAKE",
        namespace: "analytics",
        table: "events",
        schema: SCHEMA,
        rolling: { intervalSeconds: 60, fileSizeMb: 64 },
        rowGroupMb: 4,
      },
    ],
  },
  workers: [{ name: "ingest" }],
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
  appDir = fs.mkdtempSync(path.join(os.tmpdir(), "everyapp-pipelines-app-"));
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

function deploy(manifest: EveryAppCliManifest = EVENTS_APP) {
  account.apps.set(appDir, manifest);
  return deployApp({
    cwd: appDir,
    manifest,
    out: out(),
    createCf: () => account.cf,
    installDeps: async () => undefined,
    reconcile: rebind,
    live: { fetch: worker.fetch, sleep: async () => undefined },
  });
}

const purge = () =>
  removeApp({
    appId: "events",
    out: out(),
    interactive: false,
    purge: true,
    createCf: () => account.cf,
    reconcile: rebind,
  });

const registry = () =>
  cfD1Database(
    account.cf,
    [...account.databases].find(([, db]) => db.name === "every-app-gateway")![0],
  );

function writeSecrets(content: string) {
  fs.mkdirSync(path.join(appDir, ".everyapp"), { recursive: true });
  fs.writeFileSync(path.join(appDir, ".everyapp", "secrets.env"), content, { mode: 0o600 });
}

const pipelineCalls = (...args: string[]) =>
  account.cf.calls.filter(
    (call) => call.args[0] === "pipelines" && args.every((arg, index) => call.args[index + 1] === arg),
  );

const catalogCalls = (action: string) => account.cf.calls.filter((call) => call.args[0] === "basin-catalog" && call.args[1] === action);

const MB = 1024 * 1024;

const appUploads = () => account.deploys.filter((upload) => upload.workerName.startsWith(WORKER));

const streamByName = (name: string) => [...account.pipelineStreams.values()].find((stream) => stream.name === name);
const sinkByName = (name: string) => [...account.pipelineSinks.values()].find((sink) => sink.name === name);

const withPipeline = (change: Partial<NonNullable<NonNullable<EveryAppCliManifest["resources"]>["pipelines"]>[number]>) => ({
  ...EVENTS_APP,
  resources: {
    ...EVENTS_APP.resources,
    pipelines: [{ ...EVENTS_APP.resources!.pipelines![0]!, ...change }],
  },
});

function failFingerprintWrite(kind: string): () => void {
  const run = account.cf.run.bind(account.cf);
  let failing = true;
  account.cf.run = async (call) => {
    const files = JSON.stringify(call.files ?? {});
    if (failing && files.includes("SET token_fingerprint") && files.includes("sha256:") && files.includes(`"${kind}"`)) {
      throw new Error("D1 timed out");
    }
    return run(call);
  };
  return () => {
    failing = false;
  };
}

const AUTH_ERROR = { exitCode: 1, stderr: "┌ Error\n│ Authentication error [code: 10000]\n└\n" };

describe("deploy with a Pipeline into an R2 Data Catalog", () => {
  beforeEach(() => writeSecrets(`LAKE_CATALOG_TOKEN=${TOKEN}\n`));

  it("turns on the catalog, makes the pipeline and binds both on every Worker", async () => {
    await deploy();

    expect(account.catalogs.get(BUCKET)).toEqual({ id: "catalog-1", status: "active" });
    const stream = streamByName(STREAM)!;
    expect(stream).toMatchObject({
      schema: { fields: SCHEMA.map((field) => ({ required: false, ...field })) },
      http: { enabled: false },
      worker_binding: { enabled: true },
    });
    const sink = sinkByName(SINK)!;
    expect(sink).toMatchObject({
      type: "basin_catalog",
      config: {
        account_id: ACCOUNT_ID,
        bucket: BUCKET,
        namespace: "analytics",
        table_name: "events",
        rolling_policy: { interval_seconds: 60, file_size_bytes: 64 * 1024 * 1024 },
      },
      format: { type: "parquet", row_group_bytes: 4 * 1024 * 1024 },
    });
    expect(account.pipelineSinkTokens.get(sink.id)).toBe(TOKEN);
    expect([...account.pipelines.values()]).toEqual([
      expect.objectContaining({ name: PIPELINE, sql: `INSERT INTO ${SINK} SELECT * FROM ${STREAM}` }),
    ]);
    for (const call of account.cf.calls) expect(call.args.join(" ")).not.toContain(TOKEN);

    const [helper, app] = appUploads();
    expect([helper!.workerName, app!.workerName]).toEqual([HELPER, WORKER]);
    for (const upload of [helper!, app!]) {
      expect(upload.config["env"]).toMatchObject({
        EVENTS: { type: "pipeline", streamId: stream.id },
        LAKE: { type: "r2", name: BUCKET },
        LAKE_CATALOG: {
          type: "json",
          value: {
            accountId: ACCOUNT_ID,
            bucket: BUCKET,
            warehouse: `${ACCOUNT_ID}_${BUCKET}`,
            catalogUri: `https://catalog.cloudflarestorage.com/${ACCOUNT_ID}/${BUCKET}`,
            sqlUrl: `https://api.sql.cloudflarestorage.com/api/v1/accounts/${ACCOUNT_ID}/basin-sql/query/${BUCKET}`,
          },
        },
      });
    }
    const owned = await readOwnedResources(registry(), WORKER);
    expect(owned.map(({ kind, binding, name }) => ({ kind, binding, name }))).toEqual(
      expect.arrayContaining([
        { kind: "r2-catalog", binding: "LAKE", name: BUCKET },
        { kind: "pipeline-stream", binding: "EVENTS", name: STREAM },
        { kind: "pipeline-sink", binding: "EVENTS", name: SINK },
        { kind: "pipeline", binding: "EVENTS", name: PIPELINE },
      ]),
    );
  });

  it("changes nothing on a redeploy and refuses a changed schema or table", async () => {
    await deploy();
    await deploy();
    expect(pipelineCalls("streams", "create")).toHaveLength(1);
    expect(pipelineCalls("sinks", "create")).toHaveLength(1);
    expect(pipelineCalls("create")).toHaveLength(1);
    expect(pipelineCalls("sinks", "update")).toEqual([]);
    expect(pipelineCalls("update-tables")).toEqual([]);

    const uploads = appUploads().length;
    const changes: Array<[Parameters<typeof withPipeline>[0], string]> = [
      [
        { schema: [...SCHEMA, { name: "session_id", type: "string" }] },
        "stream schema is uuid string (required), event string (required), properties json, timestamp timestamp (required), but everyapp.config.ts declares uuid string (required), event string (required), properties json, timestamp timestamp (required), session_id string",
      ],
      [{ table: "events_v2" }, "sink table is events, but everyapp.config.ts declares events_v2"],
      [{ rowGroupMb: 8 }, "row group size is 4 MB, but everyapp.config.ts declares 8 MB"],
    ];
    for (const [change, says] of changes) {
      await expect(deploy(withPipeline(change))).rejects.toMatchObject({
        code: "PIPELINE_CONFIG_MISMATCH",
        message: expect.stringContaining(says),
      });
    }
    expect(appUploads()).toHaveLength(uploads);
  });

  it("gives a rotated token to the sink once", async () => {
    await deploy();
    const sink = sinkByName(SINK)!;
    const pipeline = [...account.pipelines.values()][0]!;
    const ROTATED = "cf-token-rotated-not-real";
    writeSecrets(`LAKE_CATALOG_TOKEN=${ROTATED}\n`);
    await deploy();
    expect(account.pipelineSinkTokens.get(sink.id)).toBe(ROTATED);
    expect(pipelineCalls("sinks", "update")).toHaveLength(1);
    expect(pipelineCalls("update-tables")).toHaveLength(1);
    expect(pipeline.sinkVersion).toBe(2);
    for (const call of account.cf.calls) expect(call.args.join(" ")).not.toContain(ROTATED);
    expect(await readTokenFingerprint(registry(), WORKER, { kind: "pipeline-sink", binding: "EVENTS" })).toMatch(
      /^sha256:[0-9a-f]{32}$/,
    );

    await deploy();
    expect(pipelineCalls("sinks", "update")).toHaveLength(1);
    expect(pipelineCalls("update-tables")).toHaveLength(1);

    writeSecrets("");
    await deploy();
    expect(pipelineCalls("sinks", "update")).toHaveLength(1);
    expect(account.pipelineSinkTokens.get(sink.id)).toBe(ROTATED);
  });

  it("resends the token when a rotation stopped before the sink's fingerprint", async () => {
    await deploy();
    const sink = sinkByName(SINK)!;
    const recover = failFingerprintWrite("pipeline-sink");
    writeSecrets("LAKE_CATALOG_TOKEN=cf-token-rotated-not-real\n");
    await expect(deploy()).rejects.toThrow(/D1 timed out/);
    expect(account.pipelineSinkTokens.get(sink.id)).toBe("cf-token-rotated-not-real");

    recover();
    writeSecrets(`LAKE_CATALOG_TOKEN=${TOKEN}\n`);
    await deploy();
    expect(account.pipelineSinkTokens.get(sink.id)).toBe(TOKEN);
  });

  it("resends the token to a remade sink whose fingerprint wasn't saved", async () => {
    await deploy();
    account.pipelineSinks.delete(sinkByName(SINK)!.id);
    const recover = failFingerprintWrite("pipeline-sink");
    writeSecrets("LAKE_CATALOG_TOKEN=cf-token-rotated-not-real\n");
    await expect(deploy()).rejects.toThrow(/D1 timed out/);
    const replacement = sinkByName(SINK)!;
    expect(account.pipelineSinkTokens.get(replacement.id)).toBe("cf-token-rotated-not-real");

    recover();
    writeSecrets(`LAKE_CATALOG_TOKEN=${TOKEN}\n`);
    await deploy();
    expect(account.pipelineSinkTokens.get(replacement.id)).toBe(TOKEN);
  });

  it("purges a new sink whose token's fingerprint wasn't saved", async () => {
    await deploy({ ...EVENTS_APP, secrets: [], resources: { d1: ["DB"], r2: ["LAKE"] } });
    const recover = failFingerprintWrite("pipeline-sink");
    await expect(deploy()).rejects.toThrow(/D1 timed out/);
    expect(account.pipelineSinks.size).toBe(1);

    recover();
    await purge();
    expect(account.pipelineSinks.size).toBe(0);
  });

  it("sets the sink's rolling policy to the manifest's", async () => {
    await deploy();
    const sink = sinkByName(SINK)!;
    const rolling = () => (sink["config"] as Record<string, unknown>)["rolling_policy"];

    await deploy(withPipeline({ rolling: { intervalSeconds: 120, fileSizeMb: 32 } }));
    expect(rolling()).toEqual({ interval_seconds: 120, file_size_bytes: 32 * MB });
    expect(pipelineCalls("update-tables")).toHaveLength(1);

    await deploy(withPipeline({ rolling: undefined, rowGroupMb: undefined }));
    expect(rolling()).toEqual({ interval_seconds: 300, file_size_bytes: 32 * MB });
    expect(sink["format"]).toEqual({ type: "parquet", row_group_bytes: 4 * MB });
    expect(pipelineCalls("sinks", "update").map((call) => call.args[3])).toEqual([sink.id, sink.id]);
    expect(pipelineCalls("update-tables")).toHaveLength(2);

    await deploy(withPipeline({ rolling: undefined, rowGroupMb: undefined }));
    expect(pipelineCalls("sinks", "update")).toHaveLength(2);
  });

  it("moves a pipeline a stopped deploy left on an older sink version", async () => {
    await deploy();
    const sink = sinkByName(SINK)!;
    sink["version"] = 2;
    await deploy();
    expect(pipelineCalls("update-tables")).toHaveLength(1);
    expect([...account.pipelines.values()][0]!.sinkVersion).toBe(2);
  });

  it("waits for the catalog's addresses", async () => {
    let missing = 1;
    account.cf.override(
      (args) => args[0] === "basin-catalog" && args[1] === "get" && account.catalogs.has(BUCKET) && missing-- > 0,
      { exitCode: 1, stderr: "\n┌ APIError\n│ [40401] Warehouse not found\n│ 404 Not Found · HTTP /accounts/x/basin-catalog\n└\n" },
    );
    await deploy();
    const [upload] = appUploads().filter((entry) => entry.workerName === WORKER);
    expect(upload!.config["env"].LAKE_CATALOG.value).toMatchObject({
      warehouse: `${ACCOUNT_ID}_${BUCKET}`,
      catalogUri: `https://catalog.cloudflarestorage.com/${ACCOUNT_ID}/${BUCKET}`,
    });
  });

  it("records a catalog before reading it back", async () => {
    await deploy({ ...EVENTS_APP, secrets: [], resources: { d1: ["DB"], r2: ["LAKE"] } });
    let failing = true;
    account.cf.override(
      (args) =>
        failing && args[0] === "basin-catalog" && args[1] === "get" && account.catalogs.get(BUCKET)?.status === "active",
      { exitCode: 1, stderr: "\n┌ APIError\n│ [10001] Service unavailable\n│ 503 Service Unavailable · HTTP /accounts/x/basin-catalog\n└\n" },
    );
    await expect(deploy()).rejects.toThrow(/Service unavailable/);

    failing = false;
    const result = await purge();
    expect(account.catalogs.has(BUCKET)).toBe(false);
    expect(result.purged?.removed).toContain(`R2 Data Catalog of bucket "${BUCKET}"`);
  });

  it("refuses a catalog no deploy turned on, and a purge keeps it", async () => {
    await deploy({ ...EVENTS_APP, secrets: [], resources: { d1: ["DB"], r2: ["LAKE"] } });
    account.catalogs.set(BUCKET, { status: "active" });
    await expect(deploy()).rejects.toMatchObject({ code: "RESOURCE_NAME_TAKEN" });
    const owned = await readOwnedResources(registry(), WORKER);
    expect(owned.map((entry) => entry.kind)).not.toContain("r2-catalog");

    await purge();
    expect(account.catalogs.get(BUCKET)?.status).toBe("active");
    expect(catalogCalls("disable")).toEqual([]);
    expect(catalogCalls("delete")).toEqual([]);
  });

  it("records a catalog before waiting for its addresses, and stops when they never come", async () => {
    await deploy({ ...EVENTS_APP, secrets: [], resources: { d1: ["DB"], r2: ["LAKE"] } });
    let ready = false;
    account.cf.override((args) => !ready && args[0] === "basin-catalog" && args[1] === "get", {
      exitCode: 1,
      stderr: "\n┌ APIError\n│ [40401] Warehouse not found\n│ 404 Not Found · HTTP /accounts/x/basin-catalog\n└\n",
    });
    const uploads = appUploads().length;
    const failure = await deploy().catch((error: unknown) => error);
    expect(appUploads()).toHaveLength(uploads);
    expect(account.catalogs.get(BUCKET)?.status).toBe("active");
    events = [];
    reportFailure(out(), failure);
    expect(events).toContainEqual(expect.objectContaining({ type: "error", code: "CATALOG_NOT_READY", retryable: true }));

    ready = true;
    const result = await purge();
    expect(account.catalogs.has(BUCKET)).toBe(false);
    expect(account.buckets.has(BUCKET)).toBe(false);
    expect(result.purged?.removed).toContain(`R2 Data Catalog of bucket "${BUCKET}"`);
  });

  it("stops with CATALOG_TOKEN_MISSING before any upload", async () => {
    writeSecrets("");
    await expect(deploy()).rejects.toMatchObject({
      code: "CATALOG_TOKEN_MISSING",
      data: { variable: "LAKE_CATALOG_TOKEN", file: ".everyapp/secrets.env" },
    });
    expect(appUploads()).toEqual([]);
    expect(account.pipelineSinks.size).toBe(0);
    const owned = await readOwnedResources(registry(), WORKER);
    expect(owned.map((entry) => entry.kind)).not.toContain("pipeline-sink");
  });

  it("claims no Worker before CATALOG_TOKEN_MISSING", async () => {
    writeSecrets("");
    await expect(deploy()).rejects.toMatchObject({ code: "CATALOG_TOKEN_MISSING" });
    expect(await readOwnedResources(registry(), WORKER)).toEqual([]);
  });

  it("stops with CATALOG_TOKEN_MISSING before it creates or changes anything", async () => {
    writeSecrets("");
    const before = account.cf.calls.length;
    const databases = account.databases.size;
    await expect(deploy()).rejects.toMatchObject({ code: "CATALOG_TOKEN_MISSING" });
    const changes = account.cf.calls
      .slice(before)
      .filter((call) => call.args.some((arg) => ["create", "enable", "update", "put"].includes(arg)));
    expect(changes.map((call) => call.args.join(" "))).toEqual([]);
    expect(account.databases.size).toBe(databases);
    expect(account.buckets.has(BUCKET)).toBe(false);
    expect(account.catalogs.size).toBe(0);
    expect(account.pipelineStreams.size).toBe(0);
    expect(account.pipelineSinks.size).toBe(0);
    expect(account.pipelines.size).toBe(0);
  });

  it("stops before any upload when the token lacks Pipelines access", async () => {
    let denied = "basin-catalog";
    account.cf.override((args) => args[0] === denied, AUTH_ERROR);
    await expect(deploy()).rejects.toThrow(/Authentication error/);
    denied = "pipelines";
    await expect(deploy()).rejects.toThrow(/Authentication error/);
    expect(account.catalogs.get(BUCKET)?.status).toBe("active");
    expect(appUploads()).toEqual([]);
  });

  it("refuses a pipeline binding to a stream the deploy didn't provision", async () => {
    await deploy();
    const uploads = appUploads().length;
    account.editBuild = (config) => {
      config["env"].STOLEN = { type: "pipeline", streamId: "someone_elses_stream" };
    };
    await expect(deploy()).rejects.toMatchObject({ code: "APP_POLICY" });
    account.editBuild = (config) => {
      config["env"].EVENTS = { type: "pipeline", streamId: "someone_elses_stream_id" };
    };
    await expect(deploy()).rejects.toMatchObject({ code: "APP_POLICY" });
    expect(appUploads()).toHaveLength(uploads);
  });

  it("stops a purge when the token may not delete the catalog", async () => {
    await deploy();
    account.cf.override((args) => args[0] === "basin-catalog", AUTH_ERROR);
    await expect(purge()).rejects.toThrow(/Authentication error/);
    expect(account.catalogs.get(BUCKET)?.status).toBe("active");
    expect(account.buckets.has(BUCKET)).toBe(true);
    expect(events.filter((event) => event["step"] === "app.purge" && event["status"] === "ok")).toEqual([]);
  });

  it("purges pipeline, sink, stream, a catalog without tables and bucket in order", async () => {
    await deploy();
    const result = await purge();
    expect(account.pipelines.size + account.pipelineSinks.size + account.pipelineStreams.size).toBe(0);
    expect(account.catalogs.has(BUCKET)).toBe(false);
    expect(account.buckets.has(BUCKET)).toBe(false);
    const order = account.cf.calls.map((call) => call.args.slice(0, 3).join(" "));
    const at = (prefix: string) => order.findIndex((verb) => verb.startsWith(prefix));
    expect(at("pipelines delete")).toBeLessThan(at("pipelines sinks delete"));
    expect(at("pipelines delete")).toBeLessThan(at("pipelines streams delete"));
    expect(at("pipelines streams delete")).toBeLessThan(at("basin-catalog delete"));
    expect(at("basin-catalog delete")).toBeLessThan(at("r2 buckets delete"));
    expect(catalogCalls("delete")[0]!.args).not.toContain("--cascade");
    expect(result.purged?.removed).toEqual(
      expect.arrayContaining([
        `Pipeline "${PIPELINE}"`,
        `Pipelines sink "${SINK}"`,
        `Pipelines stream "${STREAM}"`,
        `R2 Data Catalog of bucket "${BUCKET}"`,
        `R2 bucket "${BUCKET}"`,
      ]),
    );
    const done = events.find((event) => event["step"] === "app.purge" && event["status"] === "ok")!;
    expect(done["data"]["kinds"]).toEqual(expect.arrayContaining(["R2 Data Catalog", "R2 bucket"]));
    expect(result.purged?.kept).toEqual([]);
  });

  it("keeps a catalog that holds tables, and its bucket, and finishes once they are removed by hand", async () => {
    await deploy();
    account.rollIntoCatalog(BUCKET, "analytics.events", 3);
    const result = await purge();
    expect(account.pipelines.size + account.pipelineSinks.size + account.pipelineStreams.size).toBe(0);
    expect(account.catalogs.get(BUCKET)?.status).toBe("active");
    expect(account.buckets.get(BUCKET)?.objects).toBe(3);
    expect(catalogCalls("disable")).toEqual([]);
    expect(catalogCalls("delete")).toEqual([]);
    expect(account.cf.calls.filter((call) => call.args[0] === "r2" && call.args[2] === "delete")).toEqual([]);
    expect(result.purged?.kept).toEqual([
      `R2 Data Catalog of bucket "${BUCKET}" (it holds tables)`,
      `R2 bucket "${BUCKET}" (its R2 Data Catalog is kept)`,
    ]);
    const warning = events.find((event) => event["code"] === "RESOURCES_KEPT")!;
    expect(warning["message"]).not.toContain("may belong to something else");
    expect(warning["data"]["fix"]).toBe(
      `if nothing needs its tables, run \`cf basin-catalog delete ${BUCKET} --cascade --force\`, delete the objects under __r2_data_catalog/ in the bucket ${BUCKET} (Storage & Databases → R2 Object Storage), then run this again`,
    );
    const owned = await readOwnedResources(registry(), WORKER);
    expect(owned.map((entry) => entry.kind).sort()).toEqual(["r2", "r2-catalog"]);

    account.catalogs.delete(BUCKET);
    account.bucketObjects.delete(BUCKET);
    account.buckets.get(BUCKET)!.objects = 0;
    const second = await purge();
    expect(account.buckets.has(BUCKET)).toBe(false);
    expect(second.purged?.kept).toEqual([]);
  });

  it("keeps a stream of the app's name from before its first deploy", async () => {
    account.pipelineStreams.set("theirs", { id: "theirs", name: STREAM });
    await expect(deploy()).rejects.toMatchObject({ code: "RESOURCE_NAME_TAKEN" });
    const result = await purge();
    expect([...account.pipelineStreams.keys()]).toEqual(["theirs"]);
    expect(result.purged?.kept).toEqual([`Pipelines stream "${STREAM}"`]);
    expect(events).toContainEqual(
      expect.objectContaining({
        code: "RESOURCES_KEPT",
        message: `Kept the Pipelines stream ${STREAM}`,
        data: expect.objectContaining({
          fix: `keep the Pipelines stream ${STREAM} until no pipeline reads it, then, if it is events's, delete it in the Cloudflare dashboard (Storage & Databases → Pipelines); deleting a stream deletes every pipeline that reads it`,
        }),
      }),
    );
  });

  it("keeps a bucket that holds other objects", async () => {
    await deploy();
    const file = path.join(appDir, "note.txt");
    fs.writeFileSync(file, "the app's own");
    await putR2Object(account.cf, BUCKET, "note.txt", file);
    const result = await purge();
    expect(account.catalogs.has(BUCKET)).toBe(false);
    expect([...account.bucketObjects.get(BUCKET)!.keys()]).toEqual(["note.txt"]);
    expect(result.purged?.kept).toEqual([
      `R2 bucket "${BUCKET}" (R2 refused to delete it: it may still hold objects)`,
    ]);
  });

  it("finishes a purge on the next run after a catalog error", async () => {
    await deploy();
    let unavailable = true;
    account.cf.override((args) => unavailable && args[0] === "basin-catalog" && args[1] === "delete", {
      exitCode: 1,
      stderr: "\n┌ APIError\n│ [10001] Service unavailable\n│ 503 Service Unavailable · HTTP /accounts/x/basin-catalog\n└\n",
    });
    await expect(purge()).rejects.toThrow(/Service unavailable/);
    expect(account.catalogs.get(BUCKET)?.status).toBe("inactive");
    const owned = await readOwnedResources(registry(), WORKER);
    expect(owned.map((entry) => entry.kind)).toEqual(expect.arrayContaining(["r2-catalog", "r2"]));

    unavailable = false;
    const result = await purge();
    expect(account.catalogs.has(BUCKET)).toBe(false);
    expect(account.buckets.has(BUCKET)).toBe(false);
    expect(result.purged?.kept).toEqual([]);
  });

  it("keeps a stream another pipeline reads", async () => {
    await deploy();
    account.pipelineSinks.set("other-sink", { id: "other-sink", name: "warehouse_sink" });
    account.pipelines.set("other", { id: "other", name: "warehouse_pipeline", sql: `INSERT INTO warehouse_sink SELECT * FROM ${STREAM}` });
    const result = await purge();
    expect([...account.pipelines.values()].map((pipeline) => pipeline.name)).toEqual(["warehouse_pipeline"]);
    expect([...account.pipelineStreams.values()].map((stream) => stream.name)).toEqual([STREAM]);
    expect(sinkByName(SINK)).toBeUndefined();
    expect(result.purged?.kept).toEqual([`Pipelines stream "${STREAM}" (the pipeline warehouse_pipeline reads it)`]);
    const warning = events.find((event) => event["code"] === "RESOURCES_KEPT")!;
    expect(warning["message"]).toBe(`Kept the Pipelines stream ${STREAM} (the pipeline warehouse_pipeline reads it)`);
    expect(warning["data"]["fix"]).toBe(
      `keep the Pipelines stream ${STREAM} until warehouse_pipeline no longer reads it, then delete it in the Cloudflare dashboard (Storage & Databases → Pipelines); deleting it first deletes that pipeline`,
    );
    const owned = await readOwnedResources(registry(), WORKER);
    expect(owned.map(({ kind, name }) => ({ kind, name }))).toEqual([{ kind: "pipeline-stream", name: STREAM }]);
  });

  it("deletes a stream another pipeline names but doesn't read", async () => {
    await deploy();
    account.pipelineStreams.set("audit", { id: "audit", name: "audit_events" });
    account.pipelineSinks.set("audit-sink", { id: "audit-sink", name: "audit_sink" });
    account.pipelines.set("audit-pipeline", {
      id: "audit-pipeline",
      name: "audit_pipeline",
      sql: `INSERT INTO audit_sink SELECT * FROM audit_events WHERE resource_name = '${STREAM}'`,
    });
    const result = await purge();
    expect(streamByName(STREAM)).toBeUndefined();
    expect([...account.pipelines.values()].map((pipeline) => pipeline.name)).toEqual(["audit_pipeline"]);
    expect(result.purged?.kept).toEqual([]);
  });

  it("refuses and keeps a catalog made again on the app's bucket since it recorded one", async () => {
    await deploy();
    account.rollIntoCatalog(BUCKET, "analytics.events", 3);
    account.catalogs.get(BUCKET)!.id = "someone-elses-catalog";
    await expect(deploy()).rejects.toMatchObject({ code: "RESOURCE_REPLACED" });
    const result = await purge();
    expect(account.catalogs.get(BUCKET)).toMatchObject({ id: "someone-elses-catalog", status: "active" });
    expect(account.buckets.get(BUCKET)?.objects).toBe(3);
    expect(catalogCalls("disable")).toEqual([]);
    expect(catalogCalls("delete")).toEqual([]);
    expect(result.purged?.kept).toContain(`R2 Data Catalog of bucket "${BUCKET}" (it isn't the one this app turned on)`);
  });

  it("leaves the bucket's files once the catalog it recorded is gone", async () => {
    await deploy();
    account.catalogs.set(BUCKET, { id: "replacement", status: "active" });
    account.rollIntoCatalog(BUCKET, "analytics.events", 2);
    account.catalogs.delete(BUCKET);
    const result = await purge();
    expect(account.buckets.get(BUCKET)?.objects).toBe(2);
    expect(result.purged?.kept).toEqual([`R2 bucket "${BUCKET}" (R2 refused to delete it: it may still hold objects)`]);
  });

  it("keeps a catalog Cloudflare won't delete, and its bucket", async () => {
    await deploy();
    account.cf.override((args) => args[0] === "basin-catalog" && args[1] === "delete", {
      exitCode: 1,
      stderr: "\n┌ APIError\n│ [10409] WarehouseNotEmpty: Warehouse is not empty\n│ 409 Conflict · HTTP /accounts/x/basin-catalog\n└\n",
    });
    const result = await purge();
    expect(account.catalogs.get(BUCKET)?.status).toBe("inactive");
    expect(account.buckets.has(BUCKET)).toBe(true);
    expect(result.purged?.kept).toEqual([
      `R2 Data Catalog of bucket "${BUCKET}" (Cloudflare refused to delete it)`,
      `R2 bucket "${BUCKET}" (its R2 Data Catalog is kept)`,
    ]);
    const owned = await readOwnedResources(registry(), WORKER);
    expect(owned.map((entry) => entry.kind).sort()).toEqual(["r2", "r2-catalog"]);
  });
});
