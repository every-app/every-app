import { env } from "cloudflare:workers";
import { db } from "@/db";
import { oauthClients, providerConnections, providers } from "@/db/schema";
import { remoteMcpBlockOf, type AppRow } from "@every-app/perimeter/registry";
import {
  capabilitySettings,
  jsonObject,
  parseProviderSpec,
  providerBindingKey,
  remoteMcpClientIdSetting,
  remoteMcpClientSecretSetting,
  remoteMcpProviderId,
  remoteMcpTokenSetting,
} from "@every-app/sdk/internal";
import { and, eq, sql, type SQL } from "drizzle-orm";

export type McpProviderCleanup = {
  provider: string;
  state: "removed" | "retained" | "operator";
  settings: string[];
  connections: number;
};

export type RemovalApp = Pick<AppRow, "id" | "organizationId" | "status"> &
  Partial<Pick<AppRow, "appSlug" | "tier" | "manifest">> & { updatedAt?: Date };

// A disabled app still owns its credentials. An app may name a provider
// only in remote.auth, or hold a grant even before it lists the capability.
function unused(provider: string, org?: string, tombstoneId?: string) {
  return sql`NOT EXISTS (
    SELECT 1 FROM apps a WHERE a.status != 'deleted'
      ${org ? sql`AND (a.organization_id = ${org} OR a.scope = 'shared')` : sql.empty()}
      AND CASE WHEN json_valid(a.manifest) THEN
        json_type(a.manifest, ${'$.capabilities."' + provider + '"'}) IS NOT NULL
        OR json_extract(a.manifest, '$.remote.auth.provider') = ${provider} END
    ) AND NOT EXISTS (
    SELECT 1 FROM provider_app_access g WHERE g.provider_id = ${provider}
      ${org ? sql`AND g.organization_id = ${org}` : sql.empty()}
      ${tombstoneId ? sql`AND g.app_row_id != ${tombstoneId}` : sql.empty()}
    )`;
}

// Check before OAuth registration and again inside the app write batch.
// Only the old connections of this exact tombstone can be discarded.
export function providerUnusedForRegistration(
  provider: string,
  tombstoneId?: string,
) {
  return sql<number>`(${unused(provider, undefined, tombstoneId)}
        AND NOT EXISTS (SELECT 1 FROM provider_connections c WHERE c.provider_id = ${provider}
          ${
            tombstoneId
              ? sql`AND NOT EXISTS (SELECT 1 FROM apps a WHERE a.id = ${tombstoneId}
            AND a.status = 'deleted' AND a.organization_id = c.organization_id AND c.app_row_id = a.id)`
              : sql.empty()
          }))`;
}

export async function providerInUse(provider: string, tombstoneId?: string) {
  const [row] = await db
    .select({ unused: providerUnusedForRegistration(provider, tombstoneId) })
    .from(providers)
    .where(eq(providers.id, provider));
  return row?.unused !== 1;
}

/** A matching slug alone is never proof of ownership. Check the generated
 * host, tag and setting names, and pin the observed row and sealed client
 * for the writes in the same batch as the app's tombstone. */
export async function mcpProviderCleanup(
  app: RemovalApp,
  deletedId: SQL<string> | string,
) {
  const { appSlug, tier, manifest, organizationId } = app;
  if (!appSlug || !tier || !manifest) return null;
  const remote = remoteMcpBlockOf({ tier, manifest });
  const provider = remoteMcpProviderId(appSlug);
  if (
    remote?.auth.kind !== "provider" ||
    remote.auth.provider !== provider ||
    !URL.canParse(remote.url)
  )
    return null;

  const [snapshot] = await db
    .select({
      row: providers,
      client: {
        id: oauthClients.clientId,
        boundTo: oauthClients.boundTo,
        updatedAt: oauthClients.updatedAt,
      },
    })
    .from(providers)
    .leftJoin(oauthClients, eq(oauthClients.providerId, providers.id))
    .where(eq(providers.id, provider));
  if (!snapshot) return null;
  const { row, client } = snapshot;
  const parsed = parseProviderSpec(jsonObject(row.spec));
  if (!parsed.ok || parsed.id !== provider) return null;
  const cap = parsed.capability;
  if (
    !cap.tags?.includes("mcp") ||
    (cap.mode !== "api_key" && cap.mode !== "oauth_client")
  )
    return null;
  const hosts = cap.mode === "api_key" ? cap.hosts : cap.api;
  if (
    hosts.length !== 1 ||
    hosts[0] !== new URL(remote.url).hostname.replace(/\.$/, "")
  )
    return null;
  const settings = [...capabilitySettings(cap)];
  if (cap.mode === "api_key") {
    if (
      settings.length !== 1 ||
      cap.auth.secret !== remoteMcpTokenSetting(appSlug) ||
      client
    )
      return null;
  } else if (
    cap.secrets.clientId !== remoteMcpClientIdSetting(appSlug) ||
    (cap.secrets.clientSecret &&
      cap.secrets.clientSecret !== remoteMcpClientSecretSetting(appSlug)) ||
    (client && client.boundTo !== providerBindingKey(cap))
  )
    return null;

  // Keep a Worker setting bound to its original destination. Only the
  // operator can unset it, and another row may also depend on its name.
  const operator =
    row.boundTo !== null ||
    settings.some((name) =>
      Boolean((env as unknown as Record<string, unknown>)[name]),
    );
  const unchanged = sql`${deletedId} IS NOT NULL AND EXISTS (SELECT 1 FROM providers p WHERE p.id = ${provider}
    AND p.spec = ${row.spec} AND p.added_at = ${row.addedAt.getTime()} AND p.updated_at = ${row.updatedAt.getTime()}
    AND p.bound_to IS ${row.boundTo} AND p.bound_at IS ${row.boundAt?.getTime() ?? null})`;
  const noClient = sql`NOT EXISTS (SELECT 1 FROM oauth_clients c WHERE c.provider_id = ${provider})`;
  const sameClient = client
    ? sql`EXISTS (SELECT 1 FROM oauth_clients c WHERE c.provider_id = ${provider}
    AND c.client_id = ${client.id} AND c.bound_to IS ${client.boundTo} AND c.updated_at = ${client.updatedAt.getTime()})`
    : noClient;
  const exclusive = sql`${unchanged} AND ${unused(provider)}
    AND NOT EXISTS (SELECT 1 FROM provider_connections WHERE provider_id = ${provider})
    AND NOT EXISTS (SELECT 1 FROM providers p, json_tree(CASE WHEN json_valid(p.spec) THEN p.spec END) f
      WHERE p.id != ${provider} AND f.value IN (SELECT value FROM json_each(${JSON.stringify(settings)})))`;
  // Connections are local to an organization. The client and provider
  // belong to the whole Gateway, so only remove those after the last user.
  const connections = db
    .delete(providerConnections)
    .where(
      and(
        eq(providerConnections.organizationId, organizationId),
        eq(providerConnections.providerId, provider),
        unchanged,
        sameClient,
        unused(provider, organizationId),
      ),
    )
    .returning({ id: providerConnections.id });
  const sealed = db
    .delete(oauthClients)
    .where(and(eq(oauthClients.providerId, provider), exclusive, sameClient));
  const own = and(eq(providers.id, provider), exclusive, noClient);
  const finish = operator
    ? db.select({ id: providers.id }).from(providers).where(own)
    : db.delete(providers).where(own).returning({ id: providers.id });
  return { provider, operator, settings, connections, sealed, finish };
}
