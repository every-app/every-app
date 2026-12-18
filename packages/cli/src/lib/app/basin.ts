import type { InstallationDatabase, OwnedResource } from "@every-app/perimeter/install";
import { catalogOf } from "@every-app/sdk/cloudflare/sentinel";
import { secretNames } from "@every-app/sdk/internal";
import { createBasinToken, revokeBasinToken } from "@/lib/cf/basin";
import { EveryAppError } from "@/lib/errors";
import { isCfError } from "@/lib/cf/errors";
import type { CfRunner } from "@/lib/cf/runner";
import { listWorkerSecrets } from "@/lib/cf/secrets";
import type { EveryAppCliManifest } from "@/lib/manifest";
import { forgetOwnedResources, readOwnedResources, recordOwnedResource } from "./ownership";

interface Owner {
  cf: CfRunner;
  db: InstallationDatabase;
  workerName: string;
}

async function revoke(owner: Owner, record: OwnedResource) {
  if (record.resourceId) await revokeBasinToken(owner.cf, record.resourceId);
  await forgetOwnedResources(owner.db, owner.workerName, record);
}

async function records({ db, workerName }: Owner) {
  return (await readOwnedResources(db, workerName)).filter((r) => r.kind === "basin-token");
}

/** Soft deletion leaves the Worker (and its now-revoked secret) behind. Remember
 * that the credential needs replacing if this app is later reinstalled. */
export async function removeBasinTokens(owner: Owner) {
  const owned = await records(owner);
  if (!owned.length) return;
  await recordOwnedResource(owner.db, owner.workerName, {
    kind: "basin-token",
    binding: "removed",
    resourceId: null,
    name: `removed:${owner.workerName}`,
  });
  for (const record of owned) if (record.resourceId) await revoke(owner, record);
}

/**
 * Run under the app lease. Only an ID goes in D1. Each attempted upload
 * gets its own row so a crash can't lose track of either credential.
 * A token in a pending row is never assumed to have made it to the Worker.
 */
export async function prepareBasinToken(
  owner: Owner,
  accountId: string,
  manifest: EveryAppCliManifest,
  bucket: string | undefined,
  saved: readonly OwnedResource[],
) {
  const { cf, db, workerName } = owner;
  const catalog = catalogOf(manifest.resources?.r2);
  // OpenHawk's preview declares BASIN_TOKEN explicitly alongside catalog: {}.
  if (!catalog || !bucket || !(catalog.sql || secretNames(manifest).includes("BASIN_TOKEN"))) {
    return { finish: async () => removeBasinTokens(owner), cancel: async () => {} };
  }
  const names = await listWorkerSecrets(cf, workerName).catch((error: unknown) => {
    if (isCfError(error, "not_found")) return [] as string[];
    throw error;
  });
  const hasSecret = names.includes("BASIN_TOKEN");
  // A crash after upload but before recording it is ambiguous. Don't revoke a
  // potentially live token or issue more credentials on each retry.
  const pendingUpload = saved.find((r) => r.name.startsWith("pending:"));
  if (pendingUpload && hasSecret) {
    throw new EveryAppError("CF_UNKNOWN", `Interrupted Basin upload for ${workerName}.`, {
      fix: "remove the Worker's BASIN_TOKEN in Cloudflare and deploy again to replace the interrupted grant",
    });
  }
  const owned: OwnedResource[] = [];
  for (const row of saved) {
    if (row.name.startsWith("retiring:") || (!hasSecret && row.resourceId)) await revoke(owner, row);
    else owned.push(row);
  }
  const installed = owned.find((r) => r.resourceId && r.name === bucket);
  // A pre-existing user secret isn't ours to rotate or revoke.
  if (hasSecret && (owned.length === 0 || (installed && owned.length === 1))) return;

  async function track(id: string, state: "pending" | "retiring"): Promise<OwnedResource> {
    const row: OwnedResource = {
      kind: "basin-token",
      binding: id,
      resourceId: id,
      name: `${state}:${id}`,
    };
    try {
      await recordOwnedResource(db, workerName, row);
    } catch (error) {
      await revokeBasinToken(cf, id);
      throw error;
    }
    return row;
  }

  const token = await createBasinToken(cf, accountId, bucket, async (id) => {
    await revoke(owner, await track(id, "retiring"));
  });
  const pending = await track(token.id, "pending");

  async function retiring(row: OwnedResource) {
    await recordOwnedResource(db, workerName, { ...row, name: `retiring:${row.binding}` });
  }
  return {
    value: token.value,
    async finish() {
      // Record which token went live before any deletion can fail. The next
      // attempt must retry cleanup without issuing another grant.
      for (const record of owned) await retiring(record);
      await recordOwnedResource(db, workerName, { ...pending, name: bucket });
      for (const record of owned) await revoke(owner, record);
    },
    async cancel() {
      await retiring(pending);
      await revoke(owner, pending);
    },
  };
}
