import { BASIN_PARTS, type BasinPart } from "@every-app/perimeter/install";
import { describeResource } from "@/lib/app/ownership";
import {
  deletePipelinePart,
  deleteR2Catalog,
  getR2Catalog,
  hasR2CatalogNamespaces,
  isCatalogRefusal,
  pipelinesReading,
} from "@/lib/cf/basin";
import { isCfError } from "@/lib/cf/errors";
import type { CfRunner } from "@/lib/cf/runner";
import { errorMessage } from "@/lib/errors";
import { listed } from "@/lib/output/text";

export interface BasinRecord {
  kind: BasinPart;
  name: string;
  resourceId: string;
}

export type Cleanup =
  | { status: "removed"; described: string }
  | { status: "absent" }
  | { status: "kept"; reason: string; fix: string }
  | { status: "unfinished"; reason: string; fix: string };

export const DELETION_ORDER: readonly BasinPart[] = [...BASIN_PARTS].reverse();

export function isBasinPart(kind: string): kind is BasinPart {
  return (BASIN_PARTS as readonly string[]).includes(kind);
}

const PIPELINES_PLACE = "Storage & Databases → Pipelines";
const R2_PLACE = "Storage & Databases → R2 Object Storage";

export async function removeBasinPart(
  cf: CfRunner,
  part: BasinRecord,
  removing: ReadonlySet<string>,
): Promise<Cleanup> {
  const removed: Cleanup = { status: "removed", described: describeResource(part) };
  try {
    switch (part.kind) {
      case "pipeline":
        await deletePipelinePart(cf, "pipeline", part.resourceId);
        return removed;
      case "pipeline-sink":
        await deletePipelinePart(cf, "sink", part.resourceId);
        return removed;
      case "pipeline-stream":
        return await removeStream(cf, part, removing, removed);
      case "r2-catalog":
        return await removeCatalog(cf, part);
      default: {
        const unknown: never = part.kind;
        return unknown;
      }
    }
  } catch (error) {
    if (part.kind !== "r2-catalog" && isCfError(error, "not_found")) return { status: "absent" };
    throw error;
  }
}

async function removeStream(
  cf: CfRunner,
  part: BasinRecord,
  removing: ReadonlySet<string>,
  removed: Cleanup,
): Promise<Cleanup> {
  let readers: Array<{ id: string; name: string }>;
  try {
    readers = (await pipelinesReading(cf, part.resourceId)).filter((pipeline) => !removing.has(pipeline.id));
  } catch (error) {
    return {
      status: "unfinished",
      reason: `couldn't check which pipelines read it: ${errorMessage(error).split("\n")[0] ?? ""}`,
      fix: "run this again once Cloudflare answers; don't delete the stream by hand, since deleting it deletes every pipeline that reads it",
    };
  }
  if (readers.length > 0) {
    const names = listed(readers.map((pipeline) => pipeline.name));
    const one = readers.length === 1;
    return {
      status: "kept",
      reason: `${one ? "the pipeline" : "the pipelines"} ${names} ${one ? "reads" : "read"} it`,
      fix: `keep the Pipelines stream ${part.name} until ${names} no longer ${one ? "reads" : "read"} it, then delete it in the Cloudflare dashboard (${PIPELINES_PLACE}); deleting it first deletes ${one ? "that pipeline" : "those pipelines"}`,
    };
  }
  await deletePipelinePart(cf, "stream", part.resourceId);
  return removed;
}

async function removeCatalog(cf: CfRunner, part: BasinRecord): Promise<Cleanup> {
  const bucket = part.name;
  const state = await getR2Catalog(cf, bucket);
  if (!state) return { status: "absent" };
  if (state.id !== part.resourceId) {
    return {
      status: "kept",
      reason: "it isn't the one this app turned on",
      fix: `if nothing needs its tables, delete the R2 Data Catalog of ${bucket} in the Cloudflare dashboard (${R2_PLACE})`,
    };
  }
  if (await hasR2CatalogNamespaces(cf, bucket)) {
    return {
      status: "kept",
      reason: "it holds tables",
      fix: `if nothing needs its tables, run \`cf basin-catalog delete ${bucket} --cascade --force\`, delete the objects under __r2_data_catalog/ in the bucket ${bucket} (${R2_PLACE}), then run this again`,
    };
  }
  try {
    await deleteR2Catalog(cf, bucket, state);
  } catch (error) {
    if (!isCatalogRefusal(error)) throw error;
    return {
      status: "unfinished",
      reason: "Cloudflare refused to delete it",
      fix: `delete the R2 Data Catalog of ${bucket} in the Cloudflare dashboard (${R2_PLACE}), then run this again`,
    };
  }
  return { status: "removed", described: describeResource(part) };
}
