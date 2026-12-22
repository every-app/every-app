import { z } from "zod";
import type { R2CatalogValue } from "@every-app/sdk/cloudflare/sentinel";
import { EveryAppError } from "@/lib/errors";
import { isCfError } from "./errors";
import { runCfJson, type CfRunner } from "./runner";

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
// This is the bucket resource, never the account. No manifest-provided permissions.
const groups = [
  "f45430d92e2b4a6cb9f94f2594c141b8", // SQL read
  "d229766a2f7f4d299f20eaa8c9b1fde9", // Catalog write
  "bf7481a1826f439697cb59a20b22293e", // Storage write
];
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
) {
  if (!/^[a-f0-9]{32}$/i.test(accountId) || !/^[a-z0-9-]+$/.test(bucket)) {
    throw new EveryAppError("INVALID_MANIFEST", "Basin needs a valid account and an app-owned R2 bucket.");
  }
  const resource = `com.cloudflare.edge.r2.bucket.${accountId}_default_${bucket}`;
  const name = `EveryApp Basin ${bucket}`;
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
      fix: `check “${name}” in Cloudflare → Account API tokens. Do not grant access to the whole account`,
    },
  );
}
