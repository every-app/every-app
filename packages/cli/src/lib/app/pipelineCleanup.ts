import {
  PIPELINE_PARTS,
  retireSinkToken,
  SinkTokenState,
  type InstallationDatabase,
  type OwnedResource,
  type PipelinePart,
} from "@every-app/perimeter/install";
import { pipelineNamesFor } from "@every-app/sdk/cloudflare/sentinel";
import { describeResource, readOwnedResources } from "@/lib/app/ownership";
import { deletePipelinePart, findPipelineSink, pipelinesReading, revokeBasinToken } from "@/lib/cf/basin";
import { isCfError } from "@/lib/cf/errors";
import type { CfRunner } from "@/lib/cf/runner";
import { errorMessage } from "@/lib/errors";
import { listed } from "@/lib/output/text";

interface PipelineRecord {
  kind: PipelinePart;
  name: string;
  resourceId: string;
}

type Cleanup =
  | { status: "removed"; described: string }
  | { status: "absent" }
  | { status: "kept"; reason: string; fix: string };

export const DELETION_ORDER: readonly PipelinePart[] = [...PIPELINE_PARTS].reverse();

export function isPipelinePart(kind: string): kind is PipelinePart {
  return (PIPELINE_PARTS as readonly string[]).includes(kind);
}

export const PIPELINES_PLACE = "Storage & Databases → Pipelines";

/** The declared pipelines whose sink a deploy would give a new token: one with no token in use, or no sink. */
export async function pipelinesNeedingToken(
  cf: CfRunner,
  db: InstallationDatabase,
  workerName: string,
  bindings: readonly string[],
): Promise<string[]> {
  const owned = await readOwnedResources(db, workerName);
  const need: string[] = [];
  for (const binding of bindings) {
    const inUse = owned.some(
      (row) =>
        row.kind === "pipeline-token" &&
        row.binding === binding &&
        row.resourceId &&
        row.state === SinkTokenState.Active,
    );
    if (!inUse || !(await findPipelineSink(cf, pipelineNamesFor(workerName, binding).sink))) need.push(binding);
  }
  return need;
}

export async function removeSinkTokens(
  cf: CfRunner,
  db: InstallationDatabase,
  workerName: string,
): Promise<void> {
  const rows = (await readOwnedResources(db, workerName)).filter((row) => row.kind === "pipeline-token");
  const [failed] = await revokeSinkTokens(cf, db, workerName, rows);
  if (failed) throw failed.error;
}

export async function revokeSinkTokens(
  cf: CfRunner,
  db: InstallationDatabase,
  workerName: string,
  rows: readonly OwnedResource[],
): Promise<Array<{ id: string; live: boolean; error: unknown }>> {
  const failed: Array<{ id: string; live: boolean; error: unknown }> = [];
  for (const { resourceId: id, ...row } of rows) {
    if (!id) continue;
    let revoked = false;
    const unrecorded = await retireSinkToken(db, workerName, { ...row, resourceId: id }, async () => {
      await revokeBasinToken(cf, id);
      revoked = true;
    }).catch((error: unknown) => ({ error }));
    if (unrecorded) failed.push({ id, live: !revoked, error: unrecorded.error });
  }
  return failed;
}

export async function removePipelinePart(
  cf: CfRunner,
  part: PipelineRecord,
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
      default: {
        const unknown: never = part.kind;
        return unknown;
      }
    }
  } catch (error) {
    if (isCfError(error, "not_found")) return { status: "absent" };
    throw error;
  }
}

async function removeStream(
  cf: CfRunner,
  part: PipelineRecord,
  removing: ReadonlySet<string>,
  removed: Cleanup,
): Promise<Cleanup> {
  let readers: Array<{ id: string; name: string }>;
  try {
    readers = (await pipelinesReading(cf, part.resourceId)).filter((pipeline) => !removing.has(pipeline.id));
  } catch (error) {
    return {
      status: "kept",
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
