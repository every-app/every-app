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

// https://developers.cloudflare.com/basin-sql/query-data/#create-api-token-via-api
const groups = [
  "f45430d92e2b4a6cb9f94f2594c141b8", // SQL read
  "d229766a2f7f4d299f20eaa8c9b1fde9", // Catalog write
  "bf7481a1826f439697cb59a20b22293e", // Storage write
];
const R2_ADMIN_READ_WRITE = groups.slice(1);
const GRANTS = {
  sql: { groups, name: "EveryApp Basin", scope: "bucket" },
  sink: { groups: R2_ADMIN_READ_WRITE, name: "EveryApp Pipelines", scope: "account" },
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
    .length(1),
});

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
  const { groups, name: label, scope } = GRANTS[purpose];
  if (!/^[a-f0-9]{32}$/i.test(accountId) || !/^[a-z0-9-]+$/.test(bucket)) {
    throw new EveryAppError("INVALID_MANIFEST", "Basin needs a valid account and an app-owned R2 bucket.");
  }
  const resource =
    scope === "account"
      ? `com.cloudflare.api.account.${accountId}`
      : `com.cloudflare.edge.r2.bucket.${accountId}_default_${bucket}`;
  const name = `${label} ${bucket}`;
  const body = {
    name,
    policies: [
      {
        effect: "allow",
        resources: { [resource]: "*" },
        permission_groups: groups.map((id) => ({ id })),
      },
    ],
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
    // ("Invalid access token"): only the message tells them apart.
    if (error instanceof CfError && error.apiCodes.includes(9109)) {
      if (/Unauthorized to access requested resource/i.test(error.message)) {
        throw new EveryAppError("CF_AUTH", `This Cloudflare login can't create account API tokens, so the deploy can't make “${name}”.`, {
          fix: "deploy again with a Cloudflare API token that has Account API Tokens Write, R2 and Basin permissions",
        });
      }
      throw new EveryAppError("CF_AUTH", `Cloudflare refused this login, so the deploy can't make “${name}”.`, {
        fix: "log in again with `cf auth login`, or deploy with a Cloudflare API token that has Account API Tokens Write, R2 and Basin permissions",
      });
    }
    throw new EveryAppError("CF_AUTH", `Cloudflare did not return a Basin token for ${bucket}.`, {
      fix: `check Account API tokens for an unfinished “${name}” before retrying. Use a fresh Cloudflare CLI login with API Token Provisioning, R2 and Basin permissions`,
    });
  }
  const token = tokenOutput.safeParse(result);
  if (token.success) {
    const policy = token.data.policies[0]!;
    if (
      Object.keys(policy.resources).length === 1 &&
      policy.resources[resource] === "*" &&
      policy.permission_groups.length === groups.length &&
      groups.every((id) => policy.permission_groups.some((group) => group.id === id))
    ) {
      return { id: token.data.id, value: token.data.value };
    }
  }
  const created = z.object({ id: tokenId }).safeParse(result);
  if (created.success) await discard(created.data.id);
  throw new EveryAppError(
    "CF_OUTPUT",
    `Cloudflare did not confirm the exact Basin permissions for ${bucket}.`,
    {
      fix: `check “${name}” in Cloudflare → Account API tokens.${scope === "bucket" ? " Do not grant access to the whole account" : ""}`,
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
