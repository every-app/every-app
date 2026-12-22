import type { Manifest } from "@every-app/perimeter/manifest";
import type { AppResources } from "@every-app/perimeter/registry";
import {
  pipelineNamesFor,
  type R2CatalogValue,
} from "@every-app/sdk/cloudflare/sentinel";
import type { InstallTarget } from "./config";
import type { InstallationDatabase } from "./error";
import {
  moveSinkToken,
  retireSinkToken as retire,
  SinkTokenState,
  type OwnedResource,
} from "./ownership";
import type {
  PipelineField,
  PipelineSinkSpec,
  ResourceOperations,
} from "./resource-port";

const CLOUDFLARE_DEFAULT_ROLL_INTERVAL_SECONDS = 300;

const SINK_TOKEN_WAITS_MS = [1_000, 2_000, 4_000, 8_000];

export const PIPELINE_PARTS = [
  "pipeline-stream",
  "pipeline-sink",
  "pipeline",
] as const;
export type PipelinePart = (typeof PIPELINE_PARTS)[number];

interface PipelineOptions<C> {
  cf: C;
  gatewayDb: InstallationDatabase;
  registration: { workerName: string; resources: AppResources };
  onCreated?: (description: string, kind: OwnedResource["kind"]) => void;
  onRecreated?: (description: string, kind: OwnedResource["kind"]) => void;
  onChanged?: (message: string) => void;
  manifest: Manifest;
  owned: OwnedResource[];
  accountId: string;
  /** Throws unless the operator allowed a token for this pipeline. */
  allowSinkToken(binding: string): void;
}

interface PipelineHelpers<C> {
  provisionOne(
    options: PipelineOptions<C> & {
      kind: PipelinePart;
      binding: string;
      name: string;
      find: (name: string) => Promise<string | null>;
      create: (name: string) => Promise<string>;
      isOurs: () => Promise<boolean>;
      refused: (error: unknown) => boolean;
    },
  ): Promise<string>;
}

type PipelineEntry = NonNullable<
  NonNullable<Manifest["resources"]>["pipelines"]
>[number];

export function createPipelineProvisioner<C>(
  { Error: EveryAppError, thisCommand, pipelines: ops }: ResourceOperations<C>,
  { provisionOne }: PipelineHelpers<C>,
) {
  const MB = 1024 * 1024;

  function operations() {
    if (!ops) {
      throw new EveryAppError(
        "INVALID_MANIFEST",
        "Install apps with Pipelines from the EveryApp CLI.",
      );
    }
    return ops;
  }

  async function provisionPipelines(
    options: PipelineOptions<C> & { catalog: R2CatalogValue },
  ): Promise<InstallTarget["resources"]["pipelines"]> {
    const { manifest, registration, catalog } = options;
    const declared = manifest.resources?.pipelines ?? [];
    if (declared.length === 0) return undefined;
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
        bucket: catalog.bucket,
      });
      await provisionPipeline({
        ...options,
        binding: entry.name,
        names,
        sinkUpdated,
      });
      pipelines[entry.name] = { stream: names.stream, streamId };
    }
    return pipelines;
  }

  /** Cloudflare said no, so nothing was made; a timeout or a dropped connection doesn't say. */
  function refused(error: unknown): boolean {
    const { isRefusal } = operations();
    return (
      isRefusal(error) || (error instanceof Error && isRefusal(error.cause))
    );
  }

  function pipelineMismatch(
    binding: string,
    what: string,
    found: unknown,
    wanted: unknown,
    why = "Cloudflare can't change a stream's schema, or a sink's table or row group size, once they are made.",
  ): Error {
    return new EveryAppError(
      "PIPELINE_CONFIG_MISMATCH",
      `Pipeline ${binding}'s ${what} is ${String(found)}, but everyapp.config.ts declares ${String(wanted)}\n${why}`,
      {
        fix: `change ${binding} back, or rename both the binding and its table in everyapp.config.ts to make a new pipeline`,
        rerun: thisCommand(),
      },
    );
  }

  async function provisionPipelineStream(
    options: PipelineOptions<C> & { entry: PipelineEntry; name: string },
  ): Promise<string> {
    const { cf, entry, name } = options;
    const fields: PipelineField[] = entry.schema.map((field) => ({
      name: field.name,
      type: field.type,
      required: field.required ?? false,
    }));
    const { findPipelineStream, createPipelineStream } = operations();
    const found = await findPipelineStream(cf, name);
    const id = await provisionOne({
      ...options,
      kind: "pipeline-stream",
      binding: entry.name,
      find: async () => found?.id ?? null,
      create: async () => (await createPipelineStream(cf, name, fields)).id,
      isOurs: async () => sameFields(found?.fields ?? null, fields),
      refused,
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

  async function sinkToken(
    options: PipelineOptions<C> & {
      binding: string;
      name: string;
      bucket: string;
    },
  ): Promise<{ id: string; value: string }> {
    const { cf, gatewayDb, registration, accountId, binding, name } = options;
    const { createSinkToken, revokeSinkToken } = operations();
    const record = async (id: string) => {
      try {
        await moveSinkToken(
          gatewayDb,
          registration.workerName,
          { binding, name, resourceId: id },
          SinkTokenState.Pending,
        );
      } catch (error) {
        await revokeSinkToken(cf, id);
        throw error;
      }
    };
    const token = await createSinkToken(
      cf,
      accountId,
      options.bucket,
      async (id) => {
        await record(id);
        await retireSinkToken(options, {
          resourceId: id,
          state: SinkTokenState.Pending,
        });
      },
    );
    await record(token.id);
    return token;
  }

  async function sinkTookToken(
    options: PipelineOptions<C> & { binding: string; name: string },
    id: string,
  ): Promise<void> {
    await moveSinkToken(
      options.gatewayDb,
      options.registration.workerName,
      { binding: options.binding, name: options.name, resourceId: id },
      SinkTokenState.Active,
    );
  }

  async function retireSinkToken(
    options: PipelineOptions<C> & { binding: string; name: string },
    token: { resourceId: string; state: SinkTokenState | null | undefined },
  ): Promise<void> {
    const { cf, gatewayDb, registration, binding, name } = options;
    await retire(
      gatewayDb,
      registration.workerName,
      { binding, name, ...token },
      (id) => operations().revokeSinkToken(cf, id),
    );
  }

  async function withNewSinkToken<T>(
    name: string,
    run: () => Promise<T>,
  ): Promise<T> {
    const { isSinkTokenNotReady } = operations();
    for (const wait of SINK_TOKEN_WAITS_MS) {
      try {
        return await run();
      } catch (error) {
        if (!isSinkTokenNotReady(error)) throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
    try {
      return await run();
    } catch (error) {
      if (!isSinkTokenNotReady(error)) throw error;
      const timeout = new EveryAppError(
        "CF_TIMEOUT",
        `Cloudflare still refuses the new token of Pipelines sink "${name}" after ${SINK_TOKEN_WAITS_MS.reduce((sum, ms) => sum + ms, 0) / 1000} s\nCloudflare takes a few seconds to accept a new API token.\n${error instanceof Error ? error.message : String(error)}`,
        { retryable: true, fix: "wait a minute and deploy again" },
      );
      timeout.cause = error;
      throw timeout;
    }
  }

  async function provisionPipelineSink(
    options: PipelineOptions<C> & {
      entry: PipelineEntry;
      name: string;
      bucket: string;
    },
  ): Promise<boolean> {
    const { cf, entry, name, bucket, accountId, onChanged, owned } = options;
    const binding = entry.name;
    const spec: PipelineSinkSpec = {
      accountId,
      bucket,
      namespace: entry.namespace,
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
    const {
      findPipelineSink,
      createPipelineSink,
      updatePipelineSink,
      hasCatalogTable,
    } = operations();
    const found = await findPipelineSink(cf, name);
    let recorded = owned.find(
      (row) => row.kind === "pipeline-token" && row.binding === binding,
    );
    const tokenOptions = { ...options, binding };
    // Asked here too: another deploy may have revoked the token, or the sink gone, since the deploy asked.
    if (
      !found ||
      !recorded?.resourceId ||
      recorded.state !== SinkTokenState.Active
    ) {
      options.allowSinkToken(binding);
    }
    if (recorded?.resourceId && recorded.state !== SinkTokenState.Active) {
      await retireSinkToken(tokenOptions, {
        resourceId: recorded.resourceId,
        state: recorded.state,
      });
      recorded = undefined;
    }
    if (!found) {
      if (await hasCatalogTable(cf, bucket, spec.namespace, spec.table)) {
        throw new EveryAppError(
          "PIPELINE_CONFIG_MISMATCH",
          `Pipeline ${binding}'s sink ${name} isn't in Cloudflare, but its table ${spec.namespace}.${spec.table} is\nCloudflare can't make a sink for a table that already exists.`,
          {
            fix: `rename both the binding and its table in everyapp.config.ts to make a new pipeline, or delete the table ${spec.namespace}.${spec.table} from the catalog if nothing needs it`,
            rerun: thisCommand(),
          },
        );
      }
      if (recorded?.resourceId) {
        await retireSinkToken(tokenOptions, {
          resourceId: recorded.resourceId,
          state: recorded.state,
        });
      }
      const token = await sinkToken(tokenOptions);
      try {
        await provisionOne({
          ...options,
          kind: "pipeline-sink",
          binding,
          find: async () => null,
          isOurs: async () => false,
          refused,
          create: async () =>
            (
              await withNewSinkToken(name, () =>
                createPipelineSink(cf, name, spec, token.value),
              )
            ).id,
        });
      } catch (error) {
        await retireSinkToken(tokenOptions, {
          resourceId: token.id,
          state: SinkTokenState.Pending,
        });
        throw error;
      }
      await sinkTookToken(tokenOptions, token.id);
      return false;
    }
    await provisionOne({
      ...options,
      kind: "pipeline-sink",
      binding,
      find: async () => found.id,
      create: async () => found.id,
      isOurs: async () =>
        found.spec.bucket === spec.bucket &&
        found.spec.namespace === spec.namespace &&
        found.spec.table === spec.table &&
        found.spec.rowGroupBytes === spec.rowGroupBytes &&
        rollInterval(found.spec) === rollInterval(spec) &&
        found.spec.rolling?.fileSizeBytes === spec.rolling?.fileSizeBytes,
      refused,
    });
    const has = found.spec;
    for (const [what, was, wanted] of [
      ["sink bucket", has.bucket, spec.bucket],
      ["sink namespace", has.namespace, spec.namespace],
      ["sink table", has.table, spec.table],
    ] as const) {
      if (wanted !== undefined && was !== undefined && was !== wanted) {
        throw pipelineMismatch(binding, what, was, wanted);
      }
    }
    if (has.rowGroupBytes !== spec.rowGroupBytes) {
      throw pipelineMismatch(
        binding,
        "row group size",
        megabytes(has.rowGroupBytes) ?? "Cloudflare's default",
        megabytes(spec.rowGroupBytes) ?? "Cloudflare's default",
      );
    }
    const rolling: { intervalSeconds?: number; fileSizeBytes?: number } = {};
    if (rollInterval(has) !== rollInterval(spec)) {
      rolling.intervalSeconds = rollInterval(spec);
    }
    const fileSize = spec.rolling?.fileSizeBytes;
    if (fileSize === undefined && has.rolling?.fileSizeBytes !== undefined) {
      throw pipelineMismatch(
        binding,
        "file size",
        megabytes(has.rolling.fileSizeBytes),
        "Cloudflare's default",
        "Cloudflare documents no default file size to set a sink back to.",
      );
    }
    if (fileSize !== undefined && has.rolling?.fileSizeBytes !== fileSize) {
      rolling.fileSizeBytes = fileSize;
    }
    const token = recorded?.resourceId ? null : await sinkToken(tokenOptions);
    const reroll = Object.keys(rolling).length > 0;
    if (!token && !reroll) return false;
    try {
      const update = () =>
        updatePipelineSink(cf, found.id, {
          ...(token ? { token: token.value } : {}),
          ...(reroll ? { rolling } : {}),
        });
      await (token ? withNewSinkToken(name, update) : update());
    } catch (error) {
      if (token)
        await retireSinkToken(tokenOptions, {
          resourceId: token.id,
          state: SinkTokenState.Pending,
        });
      throw error;
    }
    if (token) await sinkTookToken(tokenOptions, token.id);
    if (token) onChanged?.(`Gave Pipelines sink "${name}" a token of its own.`);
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
    options: PipelineOptions<C> & {
      binding: string;
      names: ReturnType<typeof pipelineNamesFor>;
      sinkUpdated: boolean;
    },
  ): Promise<void> {
    const { cf, binding, names, sinkUpdated, onChanged } = options;
    const {
      findPipeline,
      readPipelineSql,
      createPipeline,
      isPipelineOutdated,
      updatePipelineTables,
    } = operations();
    const found = await findPipeline(cf, names.pipeline);
    const sql = `INSERT INTO ${names.sink} SELECT * FROM ${names.stream}`;
    const id = await provisionOne({
      ...options,
      kind: "pipeline",
      name: names.pipeline,
      find: async () => found,
      create: () => createPipeline(cf, names.pipeline, sql),
      isOurs: async () =>
        found !== null && sameSql(await readPipelineSql(cf, found), sql),
      refused,
    });
    if (found && (sinkUpdated || (await isPipelineOutdated(cf, id)))) {
      await updatePipelineTables(cf, id);
      onChanged?.(
        `Moved Pipeline "${names.pipeline}" to its sink's latest version; it restarts from its last checkpoint.`,
      );
    }
  }

  function rollInterval(spec: Partial<PipelineSinkSpec>): number {
    return (
      spec.rolling?.intervalSeconds ?? CLOUDFLARE_DEFAULT_ROLL_INTERVAL_SECONDS
    );
  }

  function sameSql(found: string | null, wanted: string): boolean {
    return found?.replace(/\s+/g, " ").replace(/\s*;?\s*$/, "") === wanted;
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

  return { provisionPipelines };
}
