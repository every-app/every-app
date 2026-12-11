import {
  catalogTokenVariable,
  DEFAULT_PIPELINE_NAMESPACE,
  type Manifest,
} from "@every-app/perimeter/manifest";
import type { AppResources } from "@every-app/perimeter/registry";
import {
  catalogBucketsOf,
  pipelineNamesFor,
} from "@every-app/sdk/cloudflare/sentinel";
import type { InstallTarget } from "./config";
import type { InstallationDatabase } from "./error";
import {
  readTokenFingerprint,
  recordTokenFingerprint,
  type OwnedResource,
  type TokenHolder,
} from "./ownership";
import type {
  PipelineField,
  PipelineSink,
  PipelineSinkSpec,
  PipelineSinkUpdate,
  PipelineStream,
  R2CatalogState,
  ResourceOperations,
} from "./resource-port";
import { APP_SECRETS_FILE, type AppSecrets } from "./secrets";

export function pipelineStreamBody(
  name: string,
  fields: PipelineField[],
): Record<string, unknown> {
  return {
    name,
    format: { type: "json" },
    schema: { fields },
    http: { enabled: false, authentication: true },
    worker_binding: { enabled: true },
  };
}

function rollingPolicy(
  rolling: PipelineSinkUpdate["rolling"],
): Record<string, unknown> {
  return rolling
    ? {
        rolling_policy: {
          interval_seconds: rolling.intervalSeconds,
          file_size_bytes: rolling.fileSizeBytes,
        },
      }
    : {};
}

// `basin_catalog` is the current name of `r2_data_catalog`, and `account_id` is required: https://developers.cloudflare.com/api/resources/pipelines/subresources/sinks/methods/create/
export function pipelineSinkBody(
  name: string,
  spec: PipelineSinkSpec,
  token: string,
): Record<string, unknown> {
  return {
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
}

export function pipelineSinkUpdateBody(
  update: PipelineSinkUpdate,
): Record<string, unknown> {
  return {
    config: {
      ...(update.token ? { token: update.token } : {}),
      ...rollingPolicy(update.rolling),
    },
  };
}

const CLOUDFLARE_DEFAULT_ROLL_INTERVAL_SECONDS = 300;

async function tokenFingerprint(token: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(token),
  );
  const hex = [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return `sha256:${hex.slice(0, 32)}`;
}

type Raw = Record<string, unknown>;
const record = (value: unknown): Raw =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Raw)
    : {};
const text = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;
const count = (value: unknown): number | undefined =>
  typeof value === "number" ? value : undefined;

export function readR2Catalog(raw: unknown): R2CatalogState {
  const catalog = record(raw);
  return {
    id: text(catalog["id"]) ?? "",
    status: text(catalog["status"]) ?? "unknown",
    warehouse: text(catalog["name"]) ?? "",
    catalogUri: text(catalog["catalog_uri"]) ?? "",
  };
}

export function readPipelineOutdated(raw: unknown): boolean {
  return record(raw)["outdated"] === true;
}

export function readPipelineStream(raw: unknown): PipelineStream {
  const stream = record(raw);
  const fields = record(stream["schema"])["fields"];
  return {
    id: String(stream["id"]),
    name: String(stream["name"]),
    fields: Array.isArray(fields)
      ? fields.map((field) => {
          const entry = record(field);
          return {
            name: String(entry["name"]),
            type: String(entry["type"]),
            required: entry["required"] === true,
          };
        })
      : null,
  };
}

export function readPipelineSink(raw: unknown): PipelineSink {
  const sink = record(raw);
  const config = record(sink["config"]);
  const rolling = record(config["rolling_policy"]);
  return {
    id: String(sink["id"]),
    name: String(sink["name"]),
    spec: {
      bucket: text(config["bucket"]),
      namespace: text(config["namespace"]),
      table: text(config["table_name"]),
      rowGroupBytes: count(record(sink["format"])["row_group_bytes"]),
      rolling: {
        intervalSeconds: count(rolling["interval_seconds"]),
        fileSizeBytes: count(rolling["file_size_bytes"]),
      },
    },
  };
}

export const BASIN_PARTS = [
  "r2-catalog",
  "pipeline-stream",
  "pipeline-sink",
  "pipeline",
] as const;
export type BasinPart = (typeof BASIN_PARTS)[number];

interface BasinOptions<C> {
  cf: C;
  gatewayDb: InstallationDatabase;
  registration: { workerName: string; resources: AppResources };
  onCreated?: (description: string, kind: OwnedResource["kind"]) => void;
  onRecreated?: (description: string, kind: OwnedResource["kind"]) => void;
  onChanged?: (message: string) => void;
  sleep?: (ms: number) => Promise<void>;
  manifest: Manifest;
  owned: OwnedResource[];
  secrets?: AppSecrets;
  accountId: string;
}

interface BasinHelpers<C> {
  provisionOne(
    options: BasinOptions<C> & {
      kind: BasinPart;
      binding: string;
      name: string;
      find: (name: string) => Promise<string | null>;
      create: (name: string) => Promise<string>;
    },
  ): Promise<string>;
  assignedName(
    registration: BasinOptions<C>["registration"],
    kind: "r2",
    binding: string,
  ): string;
  ensureAppBuckets(
    options: BasinOptions<C> & { names: readonly string[]; appId: string },
  ): Promise<string[]>;
}

type PipelineEntry = NonNullable<
  NonNullable<Manifest["resources"]>["pipelines"]
>[number];

export function createBasinProvisioner<C>(
  {
    Error: EveryAppError,
    thisCommand,
    getR2Catalog,
    enableR2Catalog,
    findPipelineStream,
    createPipelineStream,
    findPipelineSink,
    createPipelineSink,
    updatePipelineSink,
    isPipelineOutdated,
    updatePipelineTables,
    findPipeline,
    createPipeline,
  }: ResourceOperations<C>,
  { provisionOne, assignedName, ensureAppBuckets }: BasinHelpers<C>,
) {
  const MB = 1024 * 1024;
  const CATALOG_LOOKUPS = 3;
  const CATALOG_LOOKUP_WAIT_MS = 1_500;

  function isCatalogReady(
    state: R2CatalogState | null,
  ): state is R2CatalogState {
    return Boolean(
      state?.status === "active" && state.warehouse && state.catalogUri,
    );
  }

  async function provisionBasin(
    options: BasinOptions<C>,
  ): Promise<Pick<InstallTarget["resources"], "pipelines" | "catalogs">> {
    const { manifest, registration } = options;
    const catalogBuckets = catalogBucketsOf(manifest.resources?.r2);
    if (catalogBuckets.length === 0) return {};
    const catalogs: NonNullable<InstallTarget["resources"]["catalogs"]> = {};
    for (const binding of catalogBuckets) {
      catalogs[binding] = await provisionCatalog({ ...options, binding });
    }
    const declared = manifest.resources?.pipelines ?? [];
    if (declared.length === 0) return { catalogs };
    const pipelines: NonNullable<InstallTarget["resources"]["pipelines"]> = {};
    for (const entry of declared) {
      const names = pipelineNamesFor(registration.workerName, entry.name);
      const streamId = await provisionPipelineStream({
        ...options,
        entry,
        name: names.stream,
      });
      const sinkUpdated = await provisionPipelineSink({
        ...options,
        entry,
        name: names.sink,
        bucket: catalogs[entry.bucket]!.bucket,
      });
      await provisionPipeline({
        ...options,
        binding: entry.name,
        names,
        sinkUpdated,
      });
      pipelines[entry.name] = { stream: names.stream, streamId };
    }
    return { catalogs, pipelines };
  }

  async function assertCatalogTokens(
    options: Pick<
      BasinOptions<C>,
      "cf" | "manifest" | "registration" | "secrets"
    >,
  ): Promise<void> {
    const { cf, manifest, registration, secrets } = options;
    for (const entry of manifest.resources?.pipelines ?? []) {
      if (secrets?.[catalogTokenVariable(entry.bucket)]) continue;
      const { sink } = pipelineNamesFor(registration.workerName, entry.name);
      if (!(await findPipelineSink(cf, sink))) {
        catalogToken(options, entry.bucket, `Pipeline ${entry.name}'s sink`);
      }
    }
  }

  function catalogToken(
    options: Pick<BasinOptions<C>, "secrets">,
    bucket: string,
    needs: string,
  ): string {
    const variable = catalogTokenVariable(bucket);
    const value = options.secrets?.[variable];
    if (!value) {
      throw new EveryAppError(
        "CATALOG_TOKEN_MISSING",
        `${needs} needs the API token in ${variable}`,
        {
          fix: `set ${variable} in ${APP_SECRETS_FILE} to a Cloudflare API token with R2 Admin Read & Write`,
          rerun: thisCommand(),
          data: { variable, file: APP_SECRETS_FILE },
        },
      );
    }
    return value;
  }

  async function rotatedToken(
    options: BasinOptions<C>,
    holder: TokenHolder,
    bucket: string,
  ): Promise<string | null> {
    const token = options.secrets?.[catalogTokenVariable(bucket)];
    if (!token) return null;
    const given = await readTokenFingerprint(
      options.gatewayDb,
      options.registration.workerName,
      holder,
    );
    return given === (await tokenFingerprint(token)) ? null : token;
  }

  async function giveToken<T>(
    { gatewayDb, registration }: BasinOptions<C>,
    holder: TokenHolder,
    token: string,
    give: () => Promise<T>,
  ): Promise<T> {
    const { workerName } = registration;
    await recordTokenFingerprint(gatewayDb, workerName, holder, null);
    const result = await give();
    await recordTokenFingerprint(
      gatewayDb,
      workerName,
      holder,
      await tokenFingerprint(token),
    );
    return result;
  }

  async function provisionCatalog(
    options: BasinOptions<C> & { binding: string },
  ): Promise<NonNullable<InstallTarget["resources"]["catalogs"]>[string]> {
    const { cf, registration, manifest, owned, onChanged, accountId, binding } =
      options;
    const sleep =
      options.sleep ??
      ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    const bucket = assignedName(registration, "r2", binding);
    await ensureAppBuckets({ ...options, names: [bucket], appId: manifest.id });
    const found = await getR2Catalog(cf, bucket);
    if (
      found &&
      !owned.some(
        (entry) => entry.kind === "r2-catalog" && entry.binding === binding,
      )
    ) {
      throw new EveryAppError(
        "RESOURCE_NAME_TAKEN",
        `R2 bucket "${bucket}" already has an R2 Data Catalog\nNo deploy of this app turned it on, and delete --purge would delete its tables.`,
        {
          fix: `delete it if nothing needs its tables, or remove catalog from ${binding} in everyapp.config.ts`,
          rerun: thisCommand(),
        },
      );
    }
    await provisionOne({
      ...options,
      kind: "r2-catalog",
      name: bucket,
      find: async () => found?.id ?? null,
      create: () => enableR2Catalog(cf, bucket),
    });
    let state = found;
    if (state?.status !== "active") {
      if (state) {
        await enableR2Catalog(cf, bucket);
        onChanged?.(`Turned on the R2 Data Catalog of R2 bucket "${bucket}".`);
      }
      state = await getR2Catalog(cf, bucket);
    }
    for (
      let lookup = 1;
      !isCatalogReady(state) && lookup < CATALOG_LOOKUPS;
      lookup += 1
    ) {
      await sleep(CATALOG_LOOKUP_WAIT_MS);
      state = await getR2Catalog(cf, bucket);
    }
    if (!isCatalogReady(state)) {
      throw new EveryAppError(
        "CATALOG_NOT_READY",
        `The R2 Data Catalog of R2 bucket "${bucket}" is on, but Cloudflare hasn't given its addresses yet`,
        {
          fix: "deploy again in a minute",
          rerun: thisCommand(),
          retryable: true,
        },
      );
    }
    return {
      accountId,
      bucket,
      warehouse: state.warehouse,
      catalogUri: state.catalogUri,
      // The catalog's API doesn't return the R2 SQL endpoint: https://developers.cloudflare.com/r2-sql/query-data/
      sqlUrl: `https://api.sql.cloudflarestorage.com/api/v1/accounts/${accountId}/basin-sql/query/${bucket}`,
    };
  }

  function pipelineMismatch(
    binding: string,
    what: string,
    found: unknown,
    wanted: unknown,
  ): Error {
    return new EveryAppError(
      "PIPELINE_CONFIG_MISMATCH",
      `Pipeline ${binding}'s ${what} is ${String(found)}, but everyapp.config.ts declares ${String(wanted)}\nCloudflare can't change a stream's schema, or a sink's table or row group size, once they are made.`,
      {
        fix: `change ${binding} back, or rename both the binding and its table in everyapp.config.ts to make a new pipeline`,
        rerun: thisCommand(),
      },
    );
  }

  async function provisionPipelineStream(
    options: BasinOptions<C> & { entry: PipelineEntry; name: string },
  ): Promise<string> {
    const { cf, entry, name } = options;
    const fields: PipelineField[] = entry.schema.map((field) => ({
      name: field.name,
      type: field.type,
      required: field.required ?? false,
    }));
    const found = await findPipelineStream(cf, name);
    const id = await provisionOne({
      ...options,
      kind: "pipeline-stream",
      binding: entry.name,
      find: async () => found?.id ?? null,
      create: async () => (await createPipelineStream(cf, name, fields)).id,
    });
    if (found && !sameFields(found.fields, fields)) {
      throw pipelineMismatch(
        entry.name,
        "stream schema",
        describeFields(found.fields),
        describeFields(fields),
      );
    }
    return id;
  }

  async function provisionPipelineSink(
    options: BasinOptions<C> & {
      entry: PipelineEntry;
      name: string;
      bucket: string;
    },
  ): Promise<boolean> {
    const { cf, entry, name, bucket, accountId, onChanged } = options;
    const binding = entry.name;
    const holder = { kind: "pipeline-sink", binding } as const;
    const spec: PipelineSinkSpec = {
      accountId,
      bucket,
      namespace: entry.namespace ?? DEFAULT_PIPELINE_NAMESPACE,
      table: entry.table,
      ...(entry.rowGroupMb ? { rowGroupBytes: entry.rowGroupMb * MB } : {}),
      ...(entry.rolling
        ? {
            rolling: {
              intervalSeconds: entry.rolling.intervalSeconds,
              fileSizeBytes:
                entry.rolling.fileSizeMb && entry.rolling.fileSizeMb * MB,
            },
          }
        : {}),
    };
    const found = await findPipelineSink(cf, name);
    const token = () =>
      catalogToken(options, entry.bucket, `Pipeline ${binding}'s sink`);
    const provision = () =>
      provisionOne({
        ...options,
        kind: "pipeline-sink",
        binding,
        find: async () => found?.id ?? null,
        create: async () =>
          (await createPipelineSink(cf, name, spec, token())).id,
      });
    if (!found) {
      await giveToken(options, holder, token(), provision);
      return false;
    }
    await provision();
    const has = found.spec;
    // Cloudflare can change only a sink's token and rolling policy, and keeps what an update leaves out: https://developers.cloudflare.com/api/pipelines/sinks/methods/update/
    for (const [what, was, wanted] of [
      ["sink bucket", has.bucket, spec.bucket],
      ["sink namespace", has.namespace, spec.namespace],
      ["sink table", has.table, spec.table],
      [
        "row group size",
        megabytes(has.rowGroupBytes),
        megabytes(spec.rowGroupBytes),
      ],
    ] as const) {
      if (wanted !== undefined && was !== undefined && was !== wanted) {
        throw pipelineMismatch(binding, what, was, wanted);
      }
    }
    const rolling: { intervalSeconds?: number; fileSizeBytes?: number } = {};
    const interval =
      spec.rolling?.intervalSeconds ?? CLOUDFLARE_DEFAULT_ROLL_INTERVAL_SECONDS;
    if (
      (has.rolling?.intervalSeconds ??
        CLOUDFLARE_DEFAULT_ROLL_INTERVAL_SECONDS) !== interval
    ) {
      rolling.intervalSeconds = interval;
    }
    const fileSize = spec.rolling?.fileSizeBytes;
    if (fileSize !== undefined && has.rolling?.fileSizeBytes !== fileSize) {
      rolling.fileSizeBytes = fileSize;
    }
    const rotated = await rotatedToken(options, holder, entry.bucket);
    const reroll = Object.keys(rolling).length > 0;
    if (!rotated && !reroll) return false;
    const update = () =>
      updatePipelineSink(cf, found.id, {
        ...(rotated ? { token: rotated } : {}),
        ...(reroll ? { rolling } : {}),
      });
    if (rotated) {
      await giveToken(options, holder, rotated, update);
      onChanged?.(
        `Gave Pipelines sink "${name}" the token in ${catalogTokenVariable(entry.bucket)}.`,
      );
    } else {
      await update();
    }
    if (reroll) {
      onChanged?.(
        `Set Pipelines sink "${name}" to roll its files ${[
          rolling.intervalSeconds !== undefined &&
            `every ${rolling.intervalSeconds}s`,
          rolling.fileSizeBytes !== undefined &&
            `at ${rolling.fileSizeBytes / MB} MB`,
        ]
          .filter(Boolean)
          .join(" and ")}.`,
      );
    }
    return true;
  }

  async function provisionPipeline(
    options: BasinOptions<C> & {
      binding: string;
      names: ReturnType<typeof pipelineNamesFor>;
      sinkUpdated: boolean;
    },
  ): Promise<void> {
    const { cf, binding, names, sinkUpdated, onChanged } = options;
    const found = await findPipeline(cf, names.pipeline);
    const id = await provisionOne({
      ...options,
      kind: "pipeline",
      name: names.pipeline,
      find: async () => found,
      create: () =>
        createPipeline(
          cf,
          names.pipeline,
          `INSERT INTO ${names.sink} SELECT * FROM ${names.stream}`,
        ),
    });
    if (found && (sinkUpdated || (await isPipelineOutdated(cf, id)))) {
      await updatePipelineTables(cf, id);
      onChanged?.(
        `Moved Pipeline "${names.pipeline}" to its sink's latest version; it restarts from its last checkpoint.`,
      );
    }
  }

  function sameFields(
    found: PipelineField[] | null,
    wanted: PipelineField[],
  ): boolean {
    return (
      found?.length === wanted.length &&
      found.every(
        (field, index) =>
          field.name === wanted[index]!.name &&
          field.type === wanted[index]!.type &&
          field.required === wanted[index]!.required,
      )
    );
  }

  function megabytes(bytes: number | undefined): string | undefined {
    return bytes === undefined ? undefined : `${bytes / MB} MB`;
  }

  function describeFields(fields: PipelineField[] | null): string {
    if (!fields) return "unstructured (no schema)";
    return fields
      .map(
        (field) =>
          `${field.name} ${field.type}${field.required ? " (required)" : ""}`,
      )
      .join(", ");
  }

  return { provisionBasin, assertCatalogTokens };
}
