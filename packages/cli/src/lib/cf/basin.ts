import { z } from "zod";
import type {
  PipelineField,
  PipelineSink,
  PipelineSinkSpec,
  PipelineSinkUpdate,
  PipelineStream,
} from "@every-app/perimeter/install";
import type { R2CatalogValue } from "@every-app/sdk/cloudflare/sentinel";
import { EveryAppError } from "@/lib/errors";
import { CfError, isCfError } from "./errors";
import { listAll, runCfJson, type CfRunner } from "./runner";
import { PipelineOutput, PipelineSinkOutput, PipelineStreamOutput } from "./schemas";

const catalogOutput = z.object({
  status: z.string(),
  name: z.string().nullish(),
  catalog_uri: z.string().nullish(),
});

async function catalog(cf: CfRunner, bucket: string) {
  try {
    return await runCfJson(cf, { plane: "account", args: ["basin-catalog", "get", bucket] }, catalogOutput);
  } catch (error) {
    if (isCfError(error, "not_found")) return null;
    throw error;
  }
}

/** Only called after the resource installer has checked the bucket's ownership. */
export async function enableCatalog(
  cf: CfRunner,
  accountId: string,
  bucket: string,
): Promise<R2CatalogValue> {
  let state = await catalog(cf, bucket);
  if (!state || state.status === "inactive" || state.status === "disabled") {
    await cf.run({ plane: "account", mode: "json", args: ["basin-catalog", "enable", bucket] });
    state = await catalog(cf, bucket);
  }
  for (let i = 0; i <= 5; i++) {
    if (state?.status === "active" && state.name && state.catalog_uri) {
      return {
        accountId,
        bucket,
        warehouse: state.name,
        catalogUri: state.catalog_uri,
        sqlUrl: `https://api.sql.cloudflarestorage.com/api/v1/accounts/${accountId}/basin-sql/query/${bucket}`,
      };
    }
    if (i === 5) break;
    await new Promise((resolve) => setTimeout(resolve, 1000));
    state = await catalog(cf, bucket);
  }
  throw new EveryAppError("CF_TIMEOUT", `Cloudflare is still preparing the Basin catalog for ${bucket}.`, {
    retryable: true,
    fix: "wait a minute and deploy again",
  });
}

const SQL_READ = "f45430d92e2b4a6cb9f94f2594c141b8";
const CATALOG_READ = "45db74139a62490b9b60eb7c4f34994b";
const CATALOG_WRITE = "d229766a2f7f4d299f20eaa8c9b1fde9";
const STORAGE_WRITE = "bf7481a1826f439697cb59a20b22293e";
const BUCKET_ITEM_WRITE = "2efd5506f9c8494dacb1fa10a3e7d5b6";

type Grant = { resource: string; groups: readonly string[] };
const bucketResource = (accountId: string, bucket: string) =>
  `com.cloudflare.edge.r2.bucket.${accountId}_default_${bucket}`;
const GRANTS = {
  // https://developers.cloudflare.com/basin-sql/query-data/#create-api-token-via-api
  sql: {
    name: "EveryApp Basin",
    grants: (accountId: string, bucket: string): Grant[] => [
      { resource: bucketResource(accountId, bucket), groups: [SQL_READ, CATALOG_WRITE, STORAGE_WRITE] },
    ],
  },
  // A sink also wants Data Catalog Read on the account. With only the bucket's permissions Cloudflare refuses the token:
  // "the provided token is not authorized the provided bucket or account_id" (1012, tried against a real account, 2026-12-31).
  // That read shows details about every catalog, such as bucket, table and column names and row counts, but not the rows.
  // The newer Basin Catalog Object Editor (cf92514d52864f11b91c2536618b643a, scope com.cloudflare.edge.basin-catalog.object)
  // can be limited to one catalog, but on 2026-12-22 the API refused every resource key tried for it (400, code 1001:
  // the catalog's UUID, and the account id before the UUID or the bucket), and Cloudflare documents only the dashboard.
  // Whether a sink accepts such a token is unknown. Tables and files can be changed in the sink's bucket only; nothing can make
  // or delete a bucket.
  sink: {
    name: "EveryApp Pipelines",
    grants: (accountId: string, bucket: string): Grant[] => [
      { resource: bucketResource(accountId, bucket), groups: [CATALOG_WRITE, BUCKET_ITEM_WRITE] },
      { resource: `com.cloudflare.api.account.${accountId}`, groups: [CATALOG_READ] },
    ],
  },
} as const;
const tokenId = z.string().regex(/^[a-f0-9]{32}$/i);
const tokenOutput = z.object({
  id: tokenId,
  value: z.string().min(1),
  policies: z
    .array(
      z.object({
        effect: z.literal("allow"),
        resources: z.record(z.string(), z.literal("*")),
        permission_groups: z.array(z.object({ id: z.string() })),
      }),
    )
    .min(1),
});
type TokenPolicy = z.infer<typeof tokenOutput>["policies"][number];

function grantsExactly(policy: TokenPolicy, grant: Grant): boolean {
  return (
    Object.keys(policy.resources).length === 1 &&
    policy.resources[grant.resource] === "*" &&
    policy.permission_groups.length === grant.groups.length &&
    grant.groups.every((id) => policy.permission_groups.some((group) => group.id === id))
  );
}

export async function revokeBasinToken(cf: CfRunner, id: string): Promise<void> {
  try {
    await cf.run({
      plane: "account",
      mode: "json",
      args: ["accounts", "tokens", "delete", tokenId.parse(id), "--force"],
    });
  } catch (error) {
    if (!isCfError(error, "not_found")) {
      throw new EveryAppError("CF_UNKNOWN", `Could not revoke Basin token ${id}.`, {
        fix: "ask the account administrator to revoke it in Cloudflare → Account API tokens, then retry",
      });
    }
  }
}

export async function createBasinToken(
  cf: CfRunner,
  accountId: string,
  bucket: string,
  discard: (id: string) => Promise<void>,
  purpose: keyof typeof GRANTS = "sql",
) {
  const { grants: grantsFor, name: label } = GRANTS[purpose];
  if (!/^[a-f0-9]{32}$/i.test(accountId) || !/^[a-z0-9-]+$/.test(bucket)) {
    throw new EveryAppError("INVALID_MANIFEST", "Basin needs a valid account and an app-owned R2 bucket.");
  }
  const grants = grantsFor(accountId, bucket);
  const name = `${label} ${bucket}`;
  const body = {
    name,
    policies: grants.map(({ resource, groups }) => ({
      effect: "allow",
      resources: { [resource]: "*" },
      permission_groups: groups.map((id) => ({ id })),
    })),
  };
  // Never pass cf's stdout, stderr or a validation error containing the bearer to the reporter.
  let result: unknown;
  try {
    const run = await cf.run({
      plane: "account",
      mode: "json",
      files: { "token.json": body },
      args: (files) => ["accounts", "tokens", "create", "--body", `@${files["token.json"]!}`],
    });
    result = JSON.parse(run.stdout);
  } catch (error) {
    // Cloudflare sends 9109 both for a missing permission ("Unauthorized to
    // access requested resource") and for an expired or revoked login
    // ("Invalid access token"): only the message tells them apart. An API
    // token is the way out of both, since `cf auth login` can't create one.
    // A 9109 that says neither gets the advice every other failure gets, below.
    if (isCfError(error, "auth") && error.apiCodes.includes(9109)) {
      const reason = /Unauthorized to access requested resource/i.test(error.message)
        ? "This Cloudflare login can't create account API tokens"
        : /Invalid access token/i.test(error.message)
          ? "Cloudflare refused this login"
          : null;
      if (reason) {
        throw new EveryAppError("CF_AUTH", `${reason}, so the deploy can't make “${name}”`, {
          fix: "deploy again with a Cloudflare API token that has Account API Tokens Write, R2 and Basin permissions",
        });
      }
    }
    throw new EveryAppError("CF_AUTH", `Cloudflare did not return a Basin token for ${bucket}.`, {
      fix: `check Account API tokens for an unfinished “${name}” before retrying. Use a fresh Cloudflare CLI login with API Token Provisioning, R2 and Basin permissions`,
    });
  }
  const token = tokenOutput.safeParse(result);
  if (
    token.success &&
    token.data.policies.length === grants.length &&
    grants.every((grant) => token.data.policies.some((policy) => grantsExactly(policy, grant)))
  ) {
    return { id: token.data.id, value: token.data.value };
  }
  const created = z.object({ id: tokenId }).safeParse(result);
  if (created.success) await discard(created.data.id);
  throw new EveryAppError(
    "CF_OUTPUT",
    `Cloudflare did not confirm the exact Basin permissions for ${bucket}.`,
    {
      fix: `check “${name}” in Cloudflare → Account API tokens. Do not give it more access than this command asked for`,
    },
  );
}

function list<T>(cf: CfRunner, noun: string[], schema: z.ZodType<T>, name?: string): Promise<T[]> {
  const args = ["pipelines", ...noun, "list", ...(name ? ["--name", name] : [])];
  return listAll(cf, args, z.array(schema), { perPage: 100, maxPages: 5 });
}

function toStream(stream: z.infer<typeof PipelineStreamOutput>): PipelineStream {
  const fields = stream.schema?.fields;
  return {
    id: stream.id,
    name: stream.name,
    fields: fields
      ? fields.map((field) => ({ name: field.name, type: field.type, required: field.required === true }))
      : null,
  };
}

function toSink(sink: z.infer<typeof PipelineSinkOutput>): PipelineSink {
  const config = sink.config;
  const rolling = config?.rolling_policy;
  return {
    id: sink.id,
    name: sink.name,
    spec: {
      bucket: config?.bucket || undefined,
      namespace: config?.namespace || undefined,
      table: config?.table_name || undefined,
      rowGroupBytes: sink.format?.row_group_bytes ?? undefined,
      rolling: {
        intervalSeconds: rolling?.interval_seconds ?? undefined,
        fileSizeBytes: rolling?.file_size_bytes ?? undefined,
      },
    },
  };
}

function rollingPolicy(rolling: PipelineSinkUpdate["rolling"]): Record<string, unknown> {
  return rolling
    ? { rolling_policy: { interval_seconds: rolling.intervalSeconds, file_size_bytes: rolling.fileSizeBytes } }
    : {};
}

export async function findPipelineStream(cf: CfRunner, name: string): Promise<PipelineStream | null> {
  const found = (await list(cf, ["streams"], PipelineStreamOutput, name)).find((stream) => stream.name === name);
  return found ? toStream(found) : null;
}

export async function createPipelineStream(
  cf: CfRunner,
  name: string,
  fields: PipelineField[],
): Promise<PipelineStream> {
  return toStream(
    await runCfJson(
      cf,
      {
        plane: "account",
        files: {
          "stream.json": {
            name,
            format: { type: "json" },
            schema: { fields },
            http: { enabled: false, authentication: true },
            worker_binding: { enabled: true },
          },
        },
        args: (files) => ["pipelines", "streams", "create", "--body", `@${files["stream.json"]!}`],
      },
      PipelineStreamOutput,
    ),
  );
}

export async function findPipelineSink(cf: CfRunner, name: string): Promise<PipelineSink | null> {
  const found = (await list(cf, ["sinks"], PipelineSinkOutput, name)).find((sink) => sink.name === name);
  return found ? toSink(found) : null;
}

export async function hasCatalogTable(
  cf: CfRunner,
  bucket: string,
  namespace: string,
  table: string,
): Promise<boolean> {
  try {
    await cf.run({
      plane: "account",
      mode: "json",
      args: ["basin-catalog", "namespaces", "tables", "get", table, "--bucket-name", bucket, "--namespace", namespace],
    });
    return true;
  } catch (error) {
    if (isCfError(error, "not_found")) return false;
    throw error;
  }
}

export function isSinkTokenNotReady(error: unknown): boolean {
  if (!(error instanceof CfError) || !error.apiCodes.includes(1012)) return false;
  const text = `${error.message}\n${error.stderr}`;
  return /failed to validate Basin Catalog table/i.test(text) && /\b403\b/.test(text);
}

export async function createPipelineSink(
  cf: CfRunner,
  name: string,
  spec: PipelineSinkSpec,
  token: string,
): Promise<PipelineSink> {
  const body = {
    name,
    type: "basin_catalog",
    config: {
      account_id: spec.accountId,
      bucket: spec.bucket,
      namespace: spec.namespace,
      table_name: spec.table,
      token,
      ...rollingPolicy(spec.rolling),
    },
    format: { type: "parquet", row_group_bytes: spec.rowGroupBytes },
  };
  return toSink(
    await runCfJson(
      cf,
      {
        plane: "account",
        files: { "sink.json": body },
        args: (files) => ["pipelines", "sinks", "create", "--body", `@${files["sink.json"]!}`],
      },
      PipelineSinkOutput,
    ),
  );
}

export async function updatePipelineSink(cf: CfRunner, id: string, update: PipelineSinkUpdate): Promise<void> {
  await cf.run({
    plane: "account",
    mode: "json",
    files: { "sink.json": { config: { ...(update.token ? { token: update.token } : {}), ...rollingPolicy(update.rolling) } } },
    args: (files) => ["pipelines", "sinks", "update", id, "--body", `@${files["sink.json"]!}`],
  });
}

export async function isPipelineOutdated(cf: CfRunner, id: string): Promise<boolean> {
  return (await runCfJson(cf, { plane: "account", args: ["pipelines", "get", id] }, PipelineOutput)).outdated === true;
}

export async function readPipelineSql(cf: CfRunner, id: string): Promise<string | null> {
  return (await runCfJson(cf, { plane: "account", args: ["pipelines", "get", id] }, PipelineOutput)).sql ?? null;
}

export async function updatePipelineTables(cf: CfRunner, id: string): Promise<void> {
  await cf.run({ plane: "account", mode: "json", args: ["pipelines", "update-tables", id] });
}

function listPipelines(cf: CfRunner, name?: string) {
  return list(cf, [], PipelineOutput, name);
}

export async function pipelinesReading(cf: CfRunner, streamId: string): Promise<Array<{ id: string; name: string }>> {
  const readers: Array<{ id: string; name: string }> = [];
  for (const { id } of await listPipelines(cf)) {
    const pipeline = await runCfJson(
      cf,
      { plane: "account", args: ["pipelines", "get", id] },
      PipelineOutput,
    ).catch((error: unknown) => {
      if (isCfError(error, "not_found")) return null;
      throw error;
    });
    if (!pipeline) continue;
    const tables = pipeline["tables"];
    const reads =
      !Array.isArray(tables) ||
      tables.length === 0 ||
      tables.some(
        (table: { type?: unknown; id?: unknown }) =>
          typeof table?.type !== "string" ||
          typeof table.id !== "string" ||
          !table.type ||
          !table.id ||
          (table.type === "stream" && table.id === streamId),
      );
    if (reads) readers.push({ id: pipeline.id, name: pipeline.name });
  }
  return readers;
}

export async function findPipeline(cf: CfRunner, name: string): Promise<string | null> {
  return (await listPipelines(cf, name)).find((pipeline) => pipeline.name === name)?.id ?? null;
}

export async function createPipeline(cf: CfRunner, name: string, sql: string): Promise<string> {
  const pipeline = await runCfJson(
    cf,
    {
      plane: "account",
      files: { "pipeline.json": { name, sql } },
      args: (files) => ["pipelines", "create", "--body", `@${files["pipeline.json"]!}`],
    },
    PipelineOutput,
  );
  return pipeline.id;
}

export async function deletePipelinePart(
  cf: CfRunner,
  part: "pipeline" | "sink" | "stream",
  id: string,
): Promise<void> {
  const noun = part === "pipeline" ? [] : [`${part}s`];
  await cf.run({ plane: "account", mode: "json", args: ["pipelines", ...noun, "delete", id, "--force"] });
}
