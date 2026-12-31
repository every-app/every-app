import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { removeApp } from "@/commands/delete";
import { readOwnedResources } from "@/lib/app/ownership";
import * as pipelineCleanup from "@/lib/app/pipelineCleanup";
import { forgetOwnedResources } from "@every-app/perimeter/install";
import { cfD1Database } from "@/lib/cf/d1";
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
import { sqliteD1Script } from "@/test/sqliteD1";
import { bodyJson } from "@/test/cfBody";
import { deployApp } from "./deployApp";

const WORKER = "every-acme-events";
const HELPER = `${WORKER}--ingest`;
const BUCKET = `${WORKER}--lake`;
const STREAM = "every_acme_events__events";
const SINK = `${STREAM}__sink`;
const PIPELINE = `${STREAM}__pipeline`;
const SINK_TOKEN = {
  name: `EveryApp Pipelines ${BUCKET}`,
  // What Cloudflare accepts and no more: catalog and file writes on the sink's own bucket, catalog read on the account.
  policies: [
    {
      effect: "allow",
      resources: { [`com.cloudflare.edge.r2.bucket.${ACCOUNT_ID}_default_${BUCKET}`]: "*" },
      permission_groups: [{ id: "d229766a2f7f4d299f20eaa8c9b1fde9" }, { id: "2efd5506f9c8494dacb1fa10a3e7d5b6" }],
    },
    {
      effect: "allow",
      resources: { [`com.cloudflare.api.account.${ACCOUNT_ID}`]: "*" },
      permission_groups: [{ id: "45db74139a62490b9b60eb7c4f34994b" }],
    },
  ],
};
/** What an older everyapp gave a sink's token: catalog writes on the whole account. */
const OLD_SINK_POLICIES = [
  { ...SINK_TOKEN.policies[1]!, permission_groups: [{ id: "d229766a2f7f4d299f20eaa8c9b1fde9" }] },
  { ...SINK_TOKEN.policies[0]!, permission_groups: [{ id: "2efd5506f9c8494dacb1fa10a3e7d5b6" }] },
];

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

function deploy(
  manifest: EveryAppCliManifest = EVENTS_APP,
  options: Partial<Parameters<typeof deployApp>[0]> = {},
) {
  account.apps.set(appDir, manifest);
  return deployApp({
    cwd: appDir,
    manifest,
    allowAccountWideKey: true,
    out: out(),
    createCf: () => account.cf,
    installDeps: async () => undefined,
    reconcile: rebind,
    live: { fetch: worker.fetch, sleep: async () => undefined },
    ...options,
  });
}

const purge = (purge = true) =>
  removeApp({
    appId: "events",
    out: out(),
    interactive: false,
    purge,
    createCf: () => account.cf,
    reconcile: rebind,
  });

const registry = () =>
  cfD1Database(
    account.cf,
    [...account.databases].find(([, db]) => db.name === "every-app-gateway")![0],
  );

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

const tokenCalls = (action: string) =>
  account.cf.calls.filter((call) => call.args.slice(0, 3).join(" ") === `accounts tokens ${action}`);

const sinkTokens = () =>
  [...account.accountTokens].flatMap(([id, token]) => (token.name === SINK_TOKEN.name ? [{ id, ...token }] : []));

const DROPPED = { ...EVENTS_APP, resources: { ...EVENTS_APP.resources, pipelines: [] } };

const recordedVersion = () =>
  account.database("every-app-gateway").all("SELECT version_id FROM apps WHERE app_slug = 'events'")[0]!["version_id"];

const ledgerFailsOnceAfter = (happened: () => boolean) => {
  let failed = false;
  account.cf.override(["d1", "query"], (call) => {
    // The ledger's own queries, not a renewal of the lease in between.
    if (!failed && happened() && !JSON.stringify(bodyJson(call)).includes("_everyapp_deploy_lease")) {
      failed = true;
      return { exitCode: 1, stderr: "┌ Error\n│ fetch failed\n└\n" };
    }
    const databaseId = call.args[2]!;
    return sqliteD1Script({ [databaseId]: account.databases.get(databaseId)!.db })(call);
  });
  return () => failed;
};

const AUTH_ERROR = { exitCode: 1, stderr: "┌ Error\n│ Authentication error [code: 10000]\n└\n" };

describe("deploy with a Pipeline into the Basin catalog", () => {
  it("turns on the catalog, makes the pipeline and binds it on every Worker", async () => {
    await deploy();

    expect(account.catalogs.get(BUCKET)).toEqual({ id: "catalog-1", status: "active", tables: new Set(["analytics.events"]) });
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
    const token = sinkTokens()[0]!;
    const tokenId = token.id;
    expect(token).toMatchObject({ policies: SINK_TOKEN.policies });
    expect(account.pipelineSinkTokens.get(sink.id)).toBe(token.value);
    expect([...account.pipelines.values()]).toEqual([
      expect.objectContaining({ name: PIPELINE, sql: `INSERT INTO ${SINK} SELECT * FROM ${STREAM}` }),
    ]);
    for (const call of account.cf.calls) expect(call.args.join(" ")).not.toContain(token.value);
    expect(JSON.stringify(appUploads().map((upload) => [upload.config, upload.secrets]))).not.toContain(token.value);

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
    expect(owned.map(({ kind, binding, name, resourceId }) => ({ kind, binding, name, resourceId }))).toEqual(
      expect.arrayContaining([
        { kind: "pipeline-stream", binding: "EVENTS", name: STREAM, resourceId: stream.id },
        { kind: "pipeline-sink", binding: "EVENTS", name: SINK, resourceId: sink.id },
        { kind: "pipeline-token", binding: "EVENTS", name: SINK, resourceId: tokenId },
        { kind: "pipeline", binding: "EVENTS", name: PIPELINE, resourceId: expect.any(String) },
      ]),
    );
    expect(JSON.stringify(owned)).not.toContain(token.value);
  });

  it("makes no app, bucket or token until the operator allows its pipelines, and --yes doesn't", async () => {
    const tokens = account.accountTokens.size;

    await expect(deploy(EVENTS_APP, { allowAccountWideKey: undefined, interactive: false, yes: true })).rejects.toMatchObject({
      code: "CONFIRMATION_REQUIRED",
      authorize: true,
      rerun: expect.stringContaining("--allow-account-wide-key"),
      message: expect.stringContaining("can change only this app's own data"),
      data: { appId: "events", pipelines: ["EVENTS"] },
    });

    expect(account.accountTokens.size).toBe(tokens);
    expect(pipelineCalls()).toEqual([]);
    expect(catalogCalls("enable")).toEqual([]);
    expect(appUploads()).toEqual([]);
  });

  it("asks at a terminal, and stops when the answer is no", async () => {
    const confirm = vi.fn(async () => false);
    await expect(deploy(EVENTS_APP, { allowAccountWideKey: undefined, interactive: true, confirm })).rejects.toThrow("Cancelled");
    expect(confirm).toHaveBeenCalledOnce();
    expect(pipelineCalls()).toEqual([]);

    confirm.mockResolvedValue(true);
    await deploy(EVENTS_APP, { allowAccountWideKey: undefined, interactive: true, confirm });
    expect(sinkByName(SINK)).toBeDefined();
  });

  it("asks again only for a pipeline that needs a new token", async () => {
    await deploy();
    await deploy(EVENTS_APP, { allowAccountWideKey: undefined, interactive: false });

    const [events] = EVENTS_APP.resources!.pipelines!;
    const second = { ...events!, name: "CLICKS", table: "clicks" };
    const more = { ...EVENTS_APP, resources: { ...EVENTS_APP.resources, pipelines: [events!, second] } };
    await expect(deploy(more, { allowAccountWideKey: undefined, interactive: false })).rejects.toMatchObject({
      code: "CONFIRMATION_REQUIRED",
      data: { pipelines: ["CLICKS"] },
    });

    await purge(false);
    await expect(deploy(EVENTS_APP, { allowAccountWideKey: undefined, interactive: false })).rejects.toMatchObject({
      code: "CONFIRMATION_REQUIRED",
      data: { pipelines: ["EVENTS"] },
    });
  });

  it("leaves a sink the wider token an older everyapp gave it, and doesn't ask", async () => {
    await deploy();
    const { id } = sinkTokens()[0]!;
    account.accountTokens.get(id)!.policies = OLD_SINK_POLICIES;
    await deploy(EVENTS_APP, { allowAccountWideKey: undefined, interactive: false });
    expect(sinkTokens()).toMatchObject([{ id, policies: OLD_SINK_POLICIES }]);
    expect(pipelineCalls("sinks", "update")).toEqual([]);
  });

  it("doesn't ask about a token the app keeps when a deploy renames it", async () => {
    await deploy();
    const { id } = sinkTokens()[0]!;
    account.accountTokens.get(id)!.policies = OLD_SINK_POLICIES;
    const [events] = EVENTS_APP.resources!.pipelines!;
    const renamed = { ...EVENTS_APP, id: "activity", previousIds: ["events"] };
    const more = { ...renamed, resources: { ...renamed.resources, pipelines: [events!, { ...events!, name: "CLICKS", table: "clicks" }] } };
    const unattended = { allowAccountWideKey: undefined, interactive: false, yes: true };
    await expect(deploy(more, unattended)).rejects.toMatchObject({
      code: "CONFIRMATION_REQUIRED",
      data: { appId: "activity", pipelines: ["CLICKS"] },
    });
    await deploy(renamed, unattended);
    expect(sinkTokens()).toMatchObject([{ id, policies: OLD_SINK_POLICIES }]);
  });

  it("asks before a redeploy replaces the token of a sink that is gone", async () => {
    await deploy();
    account.pipelines.clear();
    account.pipelineSinks.clear();
    const tokens = [...account.accountTokens.keys()];
    await expect(
      deploy(withPipeline({ table: "other" }), { allowAccountWideKey: undefined, interactive: false }),
    ).rejects.toMatchObject({ code: "CONFIRMATION_REQUIRED", data: { pipelines: ["EVENTS"] } });
    expect([...account.accountTokens.keys()]).toEqual(tokens);
  });

  it.each(["its sink is deleted", "its token is revoked"])("makes no token it wasn't allowed when %s after the deploy asked", async (what) => {
    await deploy();
    if (what === "its token is revoked") {
      account.accountTokens.delete(sinkTokens()[0]!.id);
      await forgetOwnedResources(registry(), WORKER, { kind: "pipeline-token", binding: "EVENTS" });
    }
    const tokens = [...account.accountTokens.keys()];
    const ledger = await readOwnedResources(registry(), WORKER);
    if (what === "its sink is deleted") account.pipelineSinks.clear();
    // The deploy's first look sees the sink and token in use; provisioning sees what another deploy left.
    const needing = vi.spyOn(pipelineCleanup, "pipelinesNeedingToken").mockResolvedValue([]);
    try {
      await expect(deploy(EVENTS_APP, { allowAccountWideKey: undefined, interactive: false })).rejects.toMatchObject({
        code: "CONFIRMATION_REQUIRED",
        rerun: expect.stringContaining("--allow-account-wide-key"),
        data: { appId: "events", pipelines: ["EVENTS"] },
      });
      expect(needing).toHaveBeenCalled();
    } finally {
      needing.mockRestore();
    }
    expect([...account.accountTokens.keys()]).toEqual(tokens);
    expect(await readOwnedResources(registry(), WORKER)).toEqual(ledger);
  });

  it.each([
    ["pipeline-stream", ["pipelines", "streams", "create"], "[1012] was invalid\n│ 422 Unprocessable Entity"],
    ["pipeline-sink", ["pipelines", "sinks", "create"], "[1012] was invalid\n│ 422 Unprocessable Entity"],
    ["pipeline", ["pipelines", "create"], "[1012] was invalid\n│ 422 Unprocessable Entity"],
    ["pipeline-stream", ["pipelines", "streams", "create"], "[2] was invalid\n│ 400 Bad Request"],
    ["pipeline-stream", ["pipelines", "streams", "create"], "was invalid 400 Bad Request"],
  ] as const)("claims no %s Cloudflare refused to make, so an identical one made since is left alone (%s: %s)", async (kind, command, answer) => {
    let refusing = true;
    account.cf.override((args) => refusing && command.every((word, index) => args[index] === word), {
      exitCode: 1,
      stderr: `\n┌ APIError\n│ ${answer} · HTTP /accounts/x/pipelines/v1\n└\n`,
    });
    await expect(deploy()).rejects.toThrow("was invalid");
    expect((await readOwnedResources(registry(), WORKER)).map((row) => row.kind)).not.toContain(kind);

    refusing = false;
    const theirs = { id: "theirs", name: { "pipeline-stream": STREAM, "pipeline-sink": SINK, pipeline: PIPELINE }[kind] };
    if (kind === "pipeline-stream")
      account.pipelineStreams.set("theirs", { ...theirs, schema: { fields: SCHEMA.map((field) => ({ required: false, ...field })) } });
    if (kind === "pipeline-sink")
      account.pipelineSinks.set("theirs", {
        ...theirs,
        config: { bucket: BUCKET, namespace: "analytics", table_name: "events", rolling_policy: { interval_seconds: 60, file_size_bytes: 64 * MB } },
        format: { type: "parquet", row_group_bytes: 4 * MB },
      });
    if (kind === "pipeline") account.pipelines.set("theirs", { ...theirs, sql: `INSERT INTO ${SINK} SELECT * FROM ${STREAM}` });
    await expect(deploy()).rejects.toMatchObject({ code: "RESOURCE_NAME_TAKEN" });
  });

  describe("after a create whose answer never came, when someone else then takes the name", () => {
    const unrecord = async (kind: string) =>
      registry().run([
        { sql: "UPDATE _everyapp_app_resources SET resource_id = NULL WHERE worker_name = ? AND kind = ?", params: [WORKER, kind] },
      ]);

    it.each(["pipeline-stream", "pipeline-sink", "pipeline"])("leaves another project's %s alone, on a deploy and a purge", async (kind) => {
      await deploy();
      await unrecord(kind);
      const [store, change] = {
        "pipeline-stream": [account.pipelineStreams, { schema: { fields: [{ name: "theirs", type: "string" }] } }],
        "pipeline-sink": [account.pipelineSinks, { config: { bucket: "theirs", namespace: "x", table_name: "y" } }],
        pipeline: [account.pipelines, { sql: "INSERT INTO theirs SELECT * FROM others" }],
      }[kind] as unknown as [Map<string, object>, object];
      const [id, entry] = [...store][0]!;
      store.set(id, { ...entry, ...change });

      await expect(deploy()).rejects.toMatchObject({ code: "RESOURCE_NAME_TAKEN" });
      const recorded = (await readOwnedResources(registry(), WORKER)).find((row) => row.kind === kind);
      expect(recorded?.resourceId).toBeNull();
      if (kind === "pipeline") {
        await purge();
        expect(account.pipelines.has(id)).toBe(true);
      }
    });

    it("leaves a sink alone that writes to the same table with another row group size", async () => {
      await deploy();
      await unrecord("pipeline-sink");
      const sink = sinkByName(SINK)!;
      account.pipelineSinks.set(sink.id, { ...sink, format: { type: "parquet", row_group_bytes: 8 * MB } });
      await expect(deploy()).rejects.toMatchObject({ code: "RESOURCE_NAME_TAKEN" });
      expect((await readOwnedResources(registry(), WORKER)).find((row) => row.kind === "pipeline-sink")?.resourceId).toBeNull();
    });

    it.each(["pipeline-stream", "pipeline-sink", "pipeline"])("still finds its own %s when only recording its id failed", async (kind) => {
      await deploy();
      await unrecord(kind);
      await deploy();
      expect((await readOwnedResources(registry(), WORKER)).find((row) => row.kind === kind)?.resourceId).toBeTruthy();
    });
  });

  it("changes nothing on a redeploy and refuses a changed schema or table", async () => {
    await deploy();
    const parts = () =>
      structuredClone([account.pipelineStreams, account.pipelineSinks, account.pipelines, account.pipelineSinkTokens]);
    const before = parts();
    const tokens = sinkTokens();
    await deploy();
    expect(parts()).toEqual(before);
    expect(sinkTokens()).toEqual(tokens);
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

  it("stops when a sink is gone but its table stays, and remakes it once the table is gone", async () => {
    await deploy();
    const first = sinkTokens()[0]!.id;
    expect(account.catalogs.get(BUCKET)?.tables).toEqual(new Set(["analytics.events"]));
    account.pipelineSinks.delete(sinkByName(SINK)!.id);
    const uploads = appUploads().length;
    await expect(deploy()).rejects.toMatchObject({
      code: "PIPELINE_CONFIG_MISMATCH",
      message: expect.stringContaining(`sink ${SINK} isn't in Cloudflare, but its table analytics.events is`),
    });
    expect(sinkByName(SINK)).toBeUndefined();
    expect(sinkTokens().map((token) => token.id)).toEqual([first]);
    expect(appUploads()).toHaveLength(uploads);

    account.catalogs.get(BUCKET)!.tables = new Set();
    await deploy();
    const sink = sinkByName(SINK)!;
    const token = sinkTokens()[0]!;
    const second = token.id;
    expect(second).not.toBe(first);
    expect(sinkTokens().map((live) => live.id)).toEqual([second]);
    expect(account.pipelineSinkTokens.get(sink.id)).toBe(token.value);
  });

  it("gives a sink without a recorded token one of its own, once", async () => {
    await deploy();
    const sink = sinkByName(SINK)!;
    account.pipelineSinkTokens.set(sink.id, "a-token-the-app-did-not-make");
    await forgetOwnedResources(registry(), WORKER, { kind: "pipeline-token", binding: "EVENTS" });
    await deploy();
    const token = sinkTokens()[1]!;
    expect(account.pipelineSinkTokens.get(sink.id)).toBe(token.value);
    expect([...account.pipelines.values()][0]!.sinkVersion).toBe(sink["version"]);
    expect(events).toContainEqual(
      expect.objectContaining({ message: expect.stringContaining(`Gave Pipelines sink "${SINK}" a token of its own.`) }),
    );

    const before = structuredClone(sink);
    await deploy();
    expect(sinkTokens()).toHaveLength(2);
    expect(sinkByName(SINK)).toEqual(before);
  });

  it("makes each sink on the bucket its own token", async () => {
    const pipeline = EVENTS_APP.resources!.pipelines![0]!;
    await deploy({
      ...EVENTS_APP,
      resources: {
        ...EVENTS_APP.resources,
        pipelines: [pipeline, { ...pipeline, name: "AUDIT", table: "audit" }],
      },
    });
    const tokens = sinkTokens();
    expect(tokens).toHaveLength(2);
    const sinks = [SINK, "every_acme_events__audit__sink"].map((name) => sinkByName(name)!);
    expect(sinks.map((sink) => account.pipelineSinkTokens.get(sink.id))).toEqual(tokens.map((token) => token.value));
    await purge();
    expect(account.accountTokens.size).toBe(0);
  });

  it.each([
    ["catalog writes on the whole account", OLD_SINK_POLICIES],
    ["file writes on the whole account", [{ ...SINK_TOKEN.policies[0]!, resources: SINK_TOKEN.policies[1]!.resources }, SINK_TOKEN.policies[1]!]],
    ["a third policy", [...SINK_TOKEN.policies, { effect: "allow", resources: { "*": "*" }, permission_groups: [] }]],
    ["bucket deletes beside the file writes", [{ ...SINK_TOKEN.policies[0]!, permission_groups: [...SINK_TOKEN.policies[0]!.permission_groups, { id: "bf7481a1826f439697cb59a20b22293e" }] }, SINK_TOKEN.policies[1]!]],
  ])("revokes a sink token that came back with %s, and makes no sink with it", async (_, policies) => {
    const id = "ab".repeat(16);
    account.cf.override(["accounts", "tokens", "create"], {
      stdout: JSON.stringify({ id, value: "too-wide-token", policies }),
    });
    await expect(deploy()).rejects.toMatchObject({ code: "CF_OUTPUT" });
    expect(tokenCalls("delete").map((call) => call.args[3])).toEqual([id]);
    expect(sinkByName(SINK)).toBeUndefined();
    expect(JSON.stringify(events)).not.toContain("too-wide-token");
  });
  it("revokes the sinks' tokens on a soft delete, and a later deploy gives each sink a new one", async () => {
    await deploy();
    const first = sinkTokens()[0]!.id;
    await purge(false);
    expect(account.accountTokens.has(first)).toBe(false);
    const owned = await readOwnedResources(registry(), WORKER);
    expect(owned.map((row) => row.kind)).not.toContain("pipeline-token");
    const sink = sinkByName(SINK)!;

    await deploy();
    const second = sinkTokens()[0]!;
    expect(second.id).not.toBe(first);
    expect(account.pipelineSinkTokens.get(sink.id)).toBe(second.value);
  });

  it("revokes the token of a pipeline the manifest renames or drops after the upload, before the new version is recorded, and again on the next deploy when that fails", async () => {
    await deploy();
    const first = sinkTokens()[0]!.id;
    const uploads = appUploads().length;
    const previous = recordedVersion();
    const atRevoke: Array<{ uploads: number; version: unknown }> = [];
    const revokeWorks = () =>
      account.cf.override(["accounts", "tokens", "delete"], (call) => {
        atRevoke.push({ uploads: appUploads().length, version: recordedVersion() });
        account.accountTokens.delete(call.args[3]!);
        return { stdout: "{}" };
      });
    revokeWorks();
    await deploy(withPipeline({ name: "EVENTS_V2", table: "events_v2" }));
    expect(account.accountTokens.has(first)).toBe(false);
    expect(atRevoke).toEqual([{ uploads: uploads + 2, version: previous }]);
    const renamed = sinkTokens();
    expect(renamed).toHaveLength(1);
    expect(account.pipelineSinkTokens.get(sinkByName("every_acme_events__events_v2__sink")!.id)).toBe(renamed[0]!.value);

    account.cf.override(["accounts", "tokens", "delete"], { exitCode: 1, stderr: "403 denied" });
    const dropped = await deploy(DROPPED);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "warning",
        code: "PIPELINE_TOKEN_NOT_REVOKED",
        message: expect.stringContaining("Could not revoke Basin token"),
        data: expect.objectContaining({ tokens: [renamed[0]!.id] }),
      }),
    );
    const recorded = account
      .database("every-app-gateway")
      .all("SELECT version_id, manifest FROM apps WHERE app_slug = 'events'")[0]!;
    expect(recorded["version_id"]).toBe(dropped.versionId);
    expect(JSON.parse(String(recorded["manifest"])).resources.pipelines ?? []).toEqual([]);
    expect(account.accountTokens.has(renamed[0]!.id)).toBe(true);

    revokeWorks();
    await deploy(DROPPED);
    expect(account.accountTokens.size).toBe(0);
  });

  const passThroughD1 = (call: Parameters<ReturnType<typeof sqliteD1Script>>[0]) => {
    const databaseId = call.args[2]!;
    return sqliteD1Script({ [databaseId]: account.databases.get(databaseId)!.db })(call);
  };
  const tokenIds = async () =>
    Object.fromEntries(
      (await readOwnedResources(registry(), WORKER))
        .filter((row) => row.kind === "pipeline-token")
        .map((row) => [row.binding, row.resourceId!]),
    );
  const pipelineWarnings = () =>
    events.filter((event) => event["type"] === "warning" && String(event["code"]).startsWith("PIPELINE_TOKEN"));
  const loseLeaseWhen = (happened: (args: string[]) => boolean) =>
    account.cf.override(
      (args) => {
        if (happened(args)) {
          account.database("every-app-gateway").sqlite.exec(`DELETE FROM _everyapp_deploy_lease WHERE id = 'app:${WORKER}'`);
        }
        return false;
      },
      { exitCode: 1 },
    );

  it("tries every token of the pipelines a deploy drops, warns only about the ones it couldn't revoke, and revokes those on the next deploy", async () => {
    const pipeline = EVENTS_APP.resources!.pipelines![0]!;
    await deploy({
      ...EVENTS_APP,
      resources: {
        ...EVENTS_APP.resources,
        pipelines: ["CLICKS", "EVENTS", "VIEWS"].map((name) => ({ ...pipeline, name, table: name.toLowerCase() })),
      },
    });
    const ids = await tokenIds();
    let refusing = true;
    account.cf.override((args) => refusing && args.slice(0, 4).join(" ") === `accounts tokens delete ${ids["CLICKS"]}`, {
      exitCode: 1,
      stderr: "403 denied",
    });
    events = [];
    await deploy(DROPPED);

    expect(account.accountTokens.has(ids["CLICKS"]!)).toBe(true);
    expect(account.accountTokens.has(ids["EVENTS"]!)).toBe(false);
    expect(account.accountTokens.has(ids["VIEWS"]!)).toBe(false);
    expect(pipelineWarnings()).toEqual([
      expect.objectContaining({ code: "PIPELINE_TOKEN_NOT_REVOKED", data: expect.objectContaining({ tokens: [ids["CLICKS"]] }) }),
    ]);

    refusing = false;
    events = [];
    await deploy(DROPPED);
    expect(account.accountTokens.has(ids["CLICKS"]!)).toBe(false);
    expect(pipelineWarnings()).toEqual([]);
  });

  it("doesn't call a revoked token live when only the Gateway's database failed to forget it", async () => {
    await deploy();
    const id = sinkTokens()[0]!.id;
    const failed = ledgerFailsOnceAfter(() => !account.accountTokens.has(id));
    events = [];
    await deploy(DROPPED);

    expect(failed()).toBe(true);
    expect(account.accountTokens.has(id)).toBe(false);
    expect(pipelineWarnings()).toEqual([]);
    await expect(deploy(DROPPED)).resolves.toMatchObject({ workerName: WORKER });
    expect(pipelineWarnings()).toEqual([]);
  });

  it("stops before it records the version or revokes a dropped pipeline's token when it lost the app's lease after the upload", async () => {
    await deploy();
    const id = sinkTokens()[0]!.id;
    const before = recordedVersion();
    const uploads = appUploads().length;
    loseLeaseWhen(() => appUploads().length >= uploads + 2);

    await expect(deploy({ id: "events", resources: { d1: ["DB"] }, workers: [{ name: "ingest" }] })).rejects.toMatchObject({
      code: "LEASE_LOST",
    });
    expect(appUploads()).toHaveLength(uploads + 2);
    expect(account.accountTokens.has(id)).toBe(true);
    expect(recordedVersion()).toBe(before);
  });

  it("stops revoking a dropped pipeline's tokens, warns about the one it couldn't revoke, and records no version, once it lost the app's lease during a revoke", async () => {
    const pipeline = EVENTS_APP.resources!.pipelines![0]!;
    await deploy({
      ...EVENTS_APP,
      resources: {
        ...EVENTS_APP.resources,
        pipelines: ["CLICKS", "EVENTS"].map((name) => ({ ...pipeline, name, table: name.toLowerCase() })),
      },
    });
    const ids = await tokenIds();
    const before = recordedVersion();
    const revokingClicks = (args: string[]) => args.slice(0, 4).join(" ") === `accounts tokens delete ${ids["CLICKS"]}`;
    account.cf.override(revokingClicks, { exitCode: 1, stderr: "403 denied" });
    loseLeaseWhen(revokingClicks);
    events = [];

    await expect(deploy(DROPPED)).rejects.toMatchObject({ code: "LEASE_LOST" });
    expect(account.accountTokens.has(ids["CLICKS"]!)).toBe(true);
    expect(account.accountTokens.has(ids["EVENTS"]!)).toBe(true);
    expect(recordedVersion()).toBe(before);
    expect(pipelineWarnings()).toEqual([
      expect.objectContaining({ code: "PIPELINE_TOKEN_NOT_REVOKED", data: expect.objectContaining({ tokens: [ids["CLICKS"]] }) }),
    ]);
  });

  it("records no version when it lost the app's lease while it revoked the last dropped pipeline's token", async () => {
    await deploy();
    const id = sinkTokens()[0]!.id;
    const before = recordedVersion();
    loseLeaseWhen((args) => args.slice(0, 4).join(" ") === `accounts tokens delete ${id}`);

    await expect(deploy(DROPPED)).rejects.toMatchObject({ code: "LEASE_LOST" });
    expect(account.accountTokens.has(id)).toBe(false);
    expect(recordedVersion()).toBe(before);
  });

  it("gives a sink a live token after a soft delete stopped between the revoke and the record", async () => {
    await deploy();
    const sink = sinkByName(SINK)!;
    const id = sinkTokens()[0]!.id;
    const failed = ledgerFailsOnceAfter(() => !account.accountTokens.has(id));
    await expect(purge(false)).rejects.toThrow("fetch failed");
    expect(failed()).toBe(true);
    const live = () => [...account.accountTokens.values()].map((token) => token.value);
    expect(live()).not.toContain(account.pipelineSinkTokens.get(sink.id));

    await deploy();
    expect(live()).toContain(account.pipelineSinkTokens.get(sink.id));
  });

  it("replaces a token a stopped deploy never saw the sink take", async () => {
    await deploy();
    await purge(false);
    const sink = sinkByName(SINK)!;
    let failing = true;
    const UNAVAILABLE = { exitCode: 1, stderr: "[10001] Service unavailable" };
    account.cf.override((args) => failing && args.slice(0, 3).join(" ") === "pipelines sinks update", UNAVAILABLE);
    account.cf.override((args) => failing && args.slice(0, 3).join(" ") === "accounts tokens delete", UNAVAILABLE);
    await expect(deploy()).rejects.toThrow();
    const stranded = sinkTokens()[0]!.id;

    failing = false;
    await deploy();
    expect(account.accountTokens.has(stranded)).toBe(false);
    const token = sinkTokens()[0]!;
    expect(token.id).not.toBe(stranded);
    expect(account.pipelineSinkTokens.get(sink.id)).toBe(token.value);
  });

  const CLOUDFLARE_REFUSES_NEW_TOKEN_YET = {
    exitCode: 1,
    stderr:
      "\n┌ APIError\n│ [1012] failed to validate Basin Catalog table: Unexpected, context: { status: 403 Forbidden }\n│ Sink Definition was invalid 422 Unprocessable Entity · HTTP /accounts/x/pipelines/v1/sinks\n└\n",
  };
  async function withWaitsSkipped<T>(run: () => Promise<T>): Promise<T> {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      const promise = run();
      let done = false;
      promise.then(
        () => (done = true),
        () => (done = true),
      );
      while (!done) await vi.advanceTimersByTimeAsync(1_000);
      return await promise;
    } finally {
      vi.useRealTimers();
    }
  }

  it.each([
    ["makes the sink", "create", async () => {}],
    ["gives a sink its new token", "update", async () => {
      await deploy();
      await purge(false);
    }],
  ] as const)("%s again while Cloudflare doesn't accept the new token yet", async (_, action, before) => {
    await before();
    let refused = 0;
    account.cf.override(
      (args) => args.slice(0, 3).join(" ") === `pipelines sinks ${action}` && (refused += 1) <= 2,
      CLOUDFLARE_REFUSES_NEW_TOKEN_YET,
    );
    await withWaitsSkipped(() => deploy());
    expect(pipelineCalls("sinks", action)).toHaveLength(3);
    const tokens = sinkTokens();
    expect(tokens).toHaveLength(1);
    expect(account.pipelineSinkTokens.get(sinkByName(SINK)!.id)).toBe(tokens[0]!.value);
  });

  it("stops with a clear error when Cloudflare never accepts the sink's new token, and revokes it", async () => {
    account.cf.override(["pipelines", "sinks", "create"], CLOUDFLARE_REFUSES_NEW_TOKEN_YET);
    const error = await withWaitsSkipped(() => deploy()).catch((caught: unknown) => caught);
    expect(error).toMatchObject({
      code: "CF_TIMEOUT",
      retryable: true,
      message: expect.stringContaining(`Cloudflare still refuses the new token of Pipelines sink "${SINK}" after 15 s`),
    });
    expect(error).toMatchObject({
      message: expect.stringContaining("[1012] failed to validate Basin Catalog table"),
    });
    expect(pipelineCalls("sinks", "create").length).toBeGreaterThan(1);
    expect(sinkTokens()).toEqual([]);
    const owned = await readOwnedResources(registry(), WORKER);
    expect(owned.map((row) => row.kind)).not.toContain("pipeline-token");
    expect(owned.map((row) => row.kind)).not.toContain("pipeline-sink");
  });

  it.each([
    ["", false],
    [" when the Gateway's database fails to mark it for revoking", true],
  ])("revokes the token of a sink Cloudflare didn't make%s, and doesn't try again on another error", async (_, ledgerFails) => {
    account.cf.override(["pipelines", "sinks", "create"], {
      exitCode: 1,
      stderr: "422 [1012] not authorized the provided bucket or account_id",
    });
    const failed = ledgerFailsOnceAfter(() => ledgerFails && pipelineCalls("sinks", "create").length > 0);
    await expect(deploy()).rejects.toThrow("not authorized the provided bucket");
    expect(failed()).toBe(ledgerFails);
    expect(pipelineCalls("sinks", "create")).toHaveLength(1);
    expect(account.accountTokens.size).toBe(0);
  });

  it("sets the sink's rolling policy to the manifest's", async () => {
    await deploy();
    const sink = sinkByName(SINK)!;
    const rolling = () => (sink["config"] as Record<string, unknown>)["rolling_policy"];

    await deploy(withPipeline({ rolling: { intervalSeconds: 120, fileSizeMb: 32 } }));
    expect(rolling()).toEqual({ interval_seconds: 120, file_size_bytes: 32 * MB });
    const pipeline = [...account.pipelines.values()][0]!;
    expect(pipeline.sinkVersion).toBe(sink["version"]);

    await deploy(withPipeline({ rolling: { fileSizeMb: 32 } }));
    expect(rolling()).toEqual({ interval_seconds: 300, file_size_bytes: 32 * MB });
    expect(sink["format"]).toEqual({ type: "parquet", row_group_bytes: 4 * MB });
    expect(pipeline.sinkVersion).toBe(sink["version"]);
    expect(account.pipelineSinks.size).toBe(1);
  });

  it("stops when the manifest drops a file size or row group size the sink still has, as Cloudflare has no default to set back", async () => {
    await deploy();
    const sink = sinkByName(SINK)!;
    const before = structuredClone(sink);
    await expect(deploy(withPipeline({ rolling: { intervalSeconds: 60 } }))).rejects.toMatchObject({
      code: "PIPELINE_CONFIG_MISMATCH",
      message: expect.stringContaining("file size is 64 MB, but everyapp.config.ts declares Cloudflare's default"),
    });
    await expect(deploy(withPipeline({ rowGroupMb: undefined }))).rejects.toMatchObject({
      code: "PIPELINE_CONFIG_MISMATCH",
      message: expect.stringContaining("row group size is 4 MB, but everyapp.config.ts declares Cloudflare's default"),
    });
    expect(sinkByName(SINK)).toEqual(before);
  });

  it("refuses a row group size declared after the sink was made without one", async () => {
    await deploy(withPipeline({ rowGroupMb: undefined }));
    expect(sinkByName(SINK)!["format"]).toEqual({ type: "parquet" });
    await expect(deploy(withPipeline({ rowGroupMb: 8 }))).rejects.toMatchObject({
      code: "PIPELINE_CONFIG_MISMATCH",
      message: expect.stringContaining("row group size is Cloudflare's default, but everyapp.config.ts declares 8 MB"),
    });
    expect(sinkByName(SINK)!["format"]).toEqual({ type: "parquet" });
  });

  it("moves a pipeline a stopped deploy left on an older sink version", async () => {
    await deploy();
    const sink = sinkByName(SINK)!;
    sink["version"] = 2;
    await deploy();
    expect([...account.pipelines.values()][0]!.sinkVersion).toBe(2);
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

  it("refuses a build that doesn't bind a declared pipeline", async () => {
    await deploy();
    const uploads = appUploads().length;
    account.editBuild = (config) => {
      delete config["env"].EVENTS;
    };
    await expect(deploy()).rejects.toMatchObject({
      code: "APP_POLICY",
      message: expect.stringContaining("The build must bind its declared pipeline EVENTS"),
    });
    expect(appUploads()).toHaveLength(uploads);
  });

  it("purges the pipeline, its sink, its stream and the sink's token before the bucket, and leaves the catalog to Cloudflare", async () => {
    await deploy();
    const result = await purge();
    expect(account.pipelines.size + account.pipelineSinks.size + account.pipelineStreams.size).toBe(0);
    expect(account.accountTokens.size).toBe(0);
    expect(catalogCalls("delete")).toEqual([]);
    expect(catalogCalls("disable")).toEqual([]);
    expect(account.buckets.has(BUCKET)).toBe(false);
    const order = account.cf.calls.map((call) => call.args.slice(0, 3).join(" "));
    const at = (prefix: string) => {
      const index = order.findIndex((verb) => verb.startsWith(prefix));
      expect(index, prefix).toBeGreaterThanOrEqual(0);
      return index;
    };
    expect(at("pipelines delete")).toBeLessThan(at("pipelines streams delete"));
    expect(at("pipelines sinks delete")).toBeLessThan(at("accounts tokens delete"));
    expect(at("accounts tokens delete")).toBeLessThan(at("r2 buckets delete"));
    expect(at("pipelines streams delete")).toBeLessThan(at("r2 buckets delete"));
    expect(result.purged?.removed).toEqual(
      expect.arrayContaining([
        `Pipeline "${PIPELINE}"`,
        `Pipelines sink "${SINK}"`,
        `Pipelines stream "${STREAM}"`,
        `Pipelines sink token "${SINK}"`,
      ]),
    );
    const done = events.find((event) => event["step"] === "app.purge" && event["status"] === "ok")!;
    expect(done["data"]["kinds"]).toEqual(
      expect.arrayContaining(["Pipeline", "Pipelines sink", "Pipelines stream", "Pipelines sink token"]),
    );
    expect(await readOwnedResources(registry(), WORKER)).toEqual([]);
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

  it.each([
    { tables: [{ type: "stream" }] },
    { tables: [{ type: "stream", id: "" }] },
    { tables: [{ type: "", id: "x" }] },
  ])("keeps a stream when Cloudflare doesn't say which streams another pipeline reads ($tables)", async ({ tables }) => {
    await deploy();
    account.pipelineSinks.set("other-sink", { id: "other-sink", name: "warehouse_sink" });
    account.pipelines.set("other", { id: "other", name: "warehouse_pipeline", sql: "INSERT INTO warehouse_sink SELECT * FROM elsewhere" });
    account.cf.override(["pipelines", "get", "other"], {
      stdout: JSON.stringify({ id: "other", name: "warehouse_pipeline", tables }),
    });
    const result = await purge();
    expect([...account.pipelineStreams.values()].map((stream) => stream.name)).toEqual([STREAM]);
    expect(result.purged?.kept).toEqual([`Pipelines stream "${STREAM}" (the pipeline warehouse_pipeline reads it)`]);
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
});

describe("deploy with a pipeline beside the CLI's BASIN_TOKEN", () => {
  const WITH_BASIN_TOKEN: EveryAppCliManifest = {
    ...EVENTS_APP,
    resources: { ...EVENTS_APP.resources, r2: ["REPLAYS", { name: "LAKE", catalog: {} }] },
    secrets: [{ name: "BASIN_TOKEN", why: "Runs Basin SQL." }],
  };

  it("makes the sink and the Worker a token each, then purges both", async () => {
    await deploy(WITH_BASIN_TOKEN);
    await deploy(WITH_BASIN_TOKEN);
    expect(tokenCalls("create")).toHaveLength(2);
    const tokens = [...account.accountTokens];
    const [, basin] = tokens.find(([, token]) => token.name === `EveryApp Basin ${BUCKET}`)!;
    const sinkToken = sinkTokens()[0]!;
    expect(basin.value).not.toBe(sinkToken.value);
    const [first, second] = appUploads().filter((upload) => upload.workerName === WORKER);
    expect(first!.secrets?.["BASIN_TOKEN"]).toBe(basin.value);
    expect(second!.secrets).not.toHaveProperty("BASIN_TOKEN");
    for (const upload of appUploads().filter((entry) => entry.workerName === HELPER)) {
      expect(upload.secrets).not.toHaveProperty("BASIN_TOKEN");
    }
    expect(account.pipelineSinkTokens.get(sinkByName(SINK)!.id)).toBe(sinkToken.value);
    expect(JSON.stringify(appUploads().map((upload) => [upload.config, upload.secrets]))).not.toContain(sinkToken.value);

    const result = await purge();
    expect(account.accountTokens.size).toBe(0);
    expect(account.pipelines.size + account.pipelineSinks.size + account.pipelineStreams.size).toBe(0);
    expect(result.purged?.removed).toEqual(
      expect.arrayContaining([`Pipeline "${PIPELINE}"`, `Pipelines sink "${SINK}"`, `Pipelines stream "${STREAM}"`]),
    );
    expect(await readOwnedResources(registry(), WORKER)).toEqual([]);
  });
});

describe("an app with a Basin catalog and no pipelines", () => {
  const SQL_APP: EveryAppCliManifest = { id: "events", resources: { r2: [{ name: "lake", catalog: {}, sql: true }] } };

  it("makes no Pipelines call to deploy or purge it", async () => {
    await deploy(SQL_APP);
    await purge();
    expect(account.cf.calls.filter((call) => call.args[0] === "pipelines")).toEqual([]);
  });

  it("redeploys after the r2 entry's binding changes case", async () => {
    await deploy(SQL_APP);
    await expect(
      deploy({ ...SQL_APP, resources: { r2: [{ name: "LAKE", catalog: {}, sql: true }] } }),
    ).resolves.toMatchObject({ workerName: WORKER });
  });
});
