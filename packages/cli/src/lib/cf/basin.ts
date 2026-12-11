import {
  pipelineSinkBody,
  pipelineSinkUpdateBody,
  pipelineStreamBody,
  readPipelineOutdated,
  readPipelineSink,
  readPipelineStream,
  readR2Catalog,
  type PipelineField,
  type PipelineSink,
  type PipelineSinkSpec,
  type PipelineSinkUpdate,
  type PipelineStream,
  type R2CatalogState,
} from "@every-app/perimeter/install";
import { CfError, isCfError } from "./errors";
import { listAll, runCfJson, type CfRunner } from "./runner";
import {
  PipelineResourceListOutput,
  R2CatalogNamespacesOutput,
  R2CatalogOutput,
} from "./schemas";

function list(cf: CfRunner, noun: string[], name?: string) {
  const args = ["pipelines", ...noun, "list", ...(name ? ["--name", name] : [])];
  return listAll(cf, args, PipelineResourceListOutput, { perPage: 100, maxPages: 5 });
}

export async function getR2Catalog(cf: CfRunner, bucket: string): Promise<R2CatalogState | null> {
  try {
    return readR2Catalog(
      await runCfJson(cf, { plane: "account", args: ["basin-catalog", "get", bucket] }, R2CatalogOutput),
    );
  } catch (error) {
    if (isCfError(error, "not_found")) return null;
    throw error;
  }
}

export async function enableR2Catalog(cf: CfRunner, bucket: string): Promise<string> {
  return (await runCfJson(cf, { plane: "account", args: ["basin-catalog", "enable", bucket] }, R2CatalogOutput)).id;
}

export async function deleteR2Catalog(cf: CfRunner, bucket: string, state: R2CatalogState): Promise<void> {
  try {
    if (state.status === "active") {
      await cf.run({ plane: "account", mode: "json", args: ["basin-catalog", "disable", bucket, "--force"] });
    }
    await cf.run({ plane: "account", mode: "json", args: ["basin-catalog", "delete", bucket, "--force"] });
  } catch (error) {
    if (!isCfError(error, "not_found")) throw error;
  }
}

export function isCatalogRefusal(error: unknown): boolean {
  return error instanceof CfError && /\b409 Conflict\b/.test(error.stderr);
}

export async function hasR2CatalogNamespaces(cf: CfRunner, bucket: string): Promise<boolean> {
  const { namespaces } = await runCfJson(
    cf,
    { plane: "account", args: ["basin-catalog", "namespaces", "list", "--bucket-name", bucket, "--page-size", "1"] },
    R2CatalogNamespacesOutput,
  );
  return namespaces.length > 0;
}

async function listPipelineStreams(cf: CfRunner, name?: string): Promise<PipelineStream[]> {
  return (await list(cf, ["streams"], name)).map(readPipelineStream);
}

export async function findPipelineStream(cf: CfRunner, name: string): Promise<PipelineStream | null> {
  return (await listPipelineStreams(cf, name)).find((stream) => stream.name === name) ?? null;
}

export async function createPipelineStream(
  cf: CfRunner,
  name: string,
  fields: PipelineField[],
): Promise<PipelineStream> {
  return readPipelineStream(
    await runCfJson(
      cf,
      {
        plane: "account",
        files: { "stream.json": pipelineStreamBody(name, fields) },
        args: (files) => ["pipelines", "streams", "create", "--body", `@${files["stream.json"]!}`],
      },
      PipelineResourceListOutput.element,
    ),
  );
}

async function listPipelineSinks(cf: CfRunner, name?: string): Promise<PipelineSink[]> {
  return (await list(cf, ["sinks"], name)).map(readPipelineSink);
}

export async function findPipelineSink(cf: CfRunner, name: string): Promise<PipelineSink | null> {
  return (await listPipelineSinks(cf, name)).find((sink) => sink.name === name) ?? null;
}

export async function createPipelineSink(
  cf: CfRunner,
  name: string,
  spec: PipelineSinkSpec,
  token: string,
): Promise<PipelineSink> {
  return readPipelineSink(
    await runCfJson(
      cf,
      {
        plane: "account",
        files: { "sink.json": pipelineSinkBody(name, spec, token) },
        args: (files) => ["pipelines", "sinks", "create", "--body", `@${files["sink.json"]!}`],
      },
      PipelineResourceListOutput.element,
    ),
  );
}

export async function updatePipelineSink(cf: CfRunner, id: string, update: PipelineSinkUpdate): Promise<void> {
  await cf.run({
    plane: "account",
    mode: "json",
    files: { "sink.json": pipelineSinkUpdateBody(update) },
    args: (files) => ["pipelines", "sinks", "update", id, "--body", `@${files["sink.json"]!}`],
  });
}

export async function isPipelineOutdated(cf: CfRunner, id: string): Promise<boolean> {
  return readPipelineOutdated(
    await runCfJson(cf, { plane: "account", args: ["pipelines", "get", id] }, PipelineResourceListOutput.element),
  );
}

export async function updatePipelineTables(cf: CfRunner, id: string): Promise<void> {
  await cf.run({ plane: "account", mode: "json", args: ["pipelines", "update-tables", id] });
}

function listPipelines(cf: CfRunner, name?: string) {
  return list(cf, [], name);
}

export async function pipelinesReading(cf: CfRunner, streamId: string): Promise<Array<{ id: string; name: string }>> {
  const readers: Array<{ id: string; name: string }> = [];
  for (const { id } of await listPipelines(cf)) {
    const pipeline = await runCfJson(
      cf,
      { plane: "account", args: ["pipelines", "get", id] },
      PipelineResourceListOutput.element,
    ).catch((error: unknown) => {
      if (isCfError(error, "not_found")) return null;
      throw error;
    });
    if (!pipeline) continue;
    const tables = pipeline["tables"];
    const reads =
      !Array.isArray(tables) ||
      tables.some((table: { type?: unknown; id?: unknown }) => table?.type === "stream" && table.id === streamId);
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
    PipelineResourceListOutput.element,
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
