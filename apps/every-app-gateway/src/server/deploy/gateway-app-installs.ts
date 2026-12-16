import { db } from "@/db";
import { platformPolicy } from "@/server/platform-policy";
import { sql } from "drizzle-orm";
import { DeployError } from "./errors";

interface GatewayAppInstallsEnv {
  GATEWAY_DEPLOYMENT_MODE?: string;
  BROWSER_APP_INSTALLS?: string;
  CF_DEPLOY_TOKEN?: string;
  CLOUDFLARE_ACCOUNT_ID?: string;
  APP_BASE_DOMAIN?: string;
}

/**
 * Off unless the operator set BROWSER_APP_INSTALLS to exactly `on`
 * (`everyapp setup` writes it with the deploy token when the person opts
 * in): the token is account-wide, so spending it from a browser is a
 * choice, never a side effect of having stored the token.
 */
export function selfHostedInstallEnabled(env: GatewayAppInstallsEnv): boolean {
  return (
    platformPolicy(env).mode === "self_hosted" &&
    env.BROWSER_APP_INSTALLS === "on" &&
    Boolean(
      env.CF_DEPLOY_TOKEN?.trim() &&
        /^[a-f0-9]{32}$/.test(env.CLOUDFLARE_ACCOUNT_ID ?? "") &&
        env.APP_BASE_DOMAIN,
    )
  );
}

/**
 * The install organization, as the CLI names it (`installOrganization`,
 * packages/cli/src/lib/gateway/registry.ts): the oldest organization with an
 * owner. It gets the bare `<appId>.<base>` hostname, and on a self-hosted
 * Gateway it is the only organization whose owners and admins may spend the
 * account-wide CF_DEPLOY_TOKEN from the browser. Null before the Gateway
 * has an owner, so a Gateway app install fails closed then.
 */
export async function installOrganizationId(): Promise<string | null> {
  const rows = (await db.all(
    sql`SELECT id FROM organizations WHERE EXISTS (SELECT 1 FROM members WHERE members.organization_id = organizations.id AND members.role = 'owner') ORDER BY created_at, id LIMIT 1`,
  )) as Array<{ id: string }>;
  return rows[0]?.id ?? null;
}

/**
 * Before review, before installation, and under the publication lease.
 * SELECT * also works on rows predating app_wildcard. An older CLI may
 * republish individual domains without knowing to clear that flag.
 */
export async function requireAppAddressing(
  base: string,
): Promise<{ zoneId: string }> {
  const [row] = await db.all<{
    zone_id: string;
    app_wildcard?: string | null;
    live_domains: string;
  }>(sql`SELECT * FROM _everyapp_install WHERE id = 'install'`);
  if (row?.app_wildcard !== "1" || row.live_domains !== JSON.stringify([base]))
    throw new DeployError(
      "GATEWAY_UPDATE_REQUIRED",
      409,
      `Ask the Gateway owner to run this once.\n\neveryapp update --gateway https://${base}\n\nNew apps will share one address. Existing URLs stay the same. Then try installing again.`,
    );
  return { zoneId: row.zone_id };
}

/** Keep CLI reconciliation aware of the Gateway settings this install published. */
export async function recordInstallerGatewayDeployment(
  versionId: string,
  workerName: string,
  actor: string | null,
): Promise<void> {
  const updated = await db.all(sql`UPDATE _everyapp_install SET
    live_version_id = ${versionId},
    live_app_workers = CASE WHEN EXISTS (SELECT 1 FROM json_each(live_app_workers) WHERE value = ${workerName})
      THEN live_app_workers ELSE json_insert(live_app_workers, '$[#]', ${workerName}) END,
    updated_at = ${Date.now()}, updated_by = ${actor}
    WHERE id = 'install' RETURNING id`);
  if (!updated.length)
    throw new DeployError(
      "DEPLOYER_NOT_CONFIGURED",
      503,
      "The Gateway's CLI install record is missing. Finish Gateway setup before installing apps.",
    );
}

/** Shares the CLI's lease table/ids, so browser and terminal installs serialize. */
export async function withInstallLease<T>(
  id: string,
  purpose: string,
  work: (renew: () => Promise<void>) => Promise<T>,
): Promise<T> {
  await db.run(
    sql`CREATE TABLE IF NOT EXISTS _everyapp_deploy_lease (id TEXT PRIMARY KEY, holder TEXT NOT NULL, purpose TEXT NOT NULL, acquired_at INTEGER NOT NULL, expires_at INTEGER NOT NULL)`,
  );
  const holder = crypto.randomUUID();
  const now = Date.now();
  const ttl = 180_000;
  const acquired =
    await db.all(sql`INSERT INTO _everyapp_deploy_lease (id, holder, purpose, acquired_at, expires_at)
    VALUES (${id}, ${holder}, ${purpose}, ${now}, ${now + ttl})
    ON CONFLICT(id) DO UPDATE SET holder = excluded.holder, purpose = excluded.purpose, acquired_at = excluded.acquired_at, expires_at = excluded.expires_at
    WHERE _everyapp_deploy_lease.expires_at < ${now} RETURNING holder`);
  if (!acquired.length)
    throw new DeployError(
      "DEPLOY_IN_PROGRESS",
      409,
      "Another install or CLI operation is running. Try again when it finishes.",
    );
  const renew = async () => {
    const time = Date.now();
    const held = await db.all(
      sql`UPDATE _everyapp_deploy_lease SET expires_at = ${time + ttl} WHERE id = ${id} AND holder = ${holder} AND expires_at > ${time} RETURNING holder`,
    );
    if (!held.length)
      throw new DeployError(
        "LEASE_LOST",
        409,
        "The install lost its deployment lease. Try again.",
      );
  };
  try {
    return await work(renew);
  } finally {
    await db.run(
      sql`DELETE FROM _everyapp_deploy_lease WHERE id = ${id} AND holder = ${holder}`,
    );
  }
}
