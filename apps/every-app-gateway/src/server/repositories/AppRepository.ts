import { db } from "@/db";
import {
  appPreviousIds,
  apps,
  appToolCatalogs,
  appToolGrants,
  appTools,
  eventSubscriptions,
  groupAppAccess,
  mcpConnectionApps,
  mcpConnections,
  orgAppSettings,
  providerAppAccess,
  remoteMcpTools,
  userAccessTokens,
  userAppAccess,
} from "@/db/schema";
import {
  DELETED_APP_STATUS,
  deleteUpdate,
  isRemoteMcpRow,
} from "@every-app/perimeter/registry";
import { invalidateGatewayProviders } from "@/server/providers";
import { PublicError } from "@/server/errors";
import {
  mcpProviderCleanup,
  type McpProviderCleanup,
  type RemovalApp,
} from "./mcp-provider-cleanup";
import {
  and,
  asc,
  countDistinct,
  eq,
  inArray,
  isNull,
  ne,
  or,
  sql,
} from "drizzle-orm";
import { manifestIcon } from "./app-manifest-icon";
import { effectiveAccess } from "./effective-access";

const notDeleted = ne(apps.status, DELETED_APP_STATUS);

// Apps are registered, deployed and deleted by the CLI writing D1 itself
// (ADR-0003). The gateway edits catalog metadata, activates apps and
// deletes them from the admin UI.
type UpdateApp = {
  organizationId: string;
  name?: string;
  description?: string;
  everyone?: boolean;
};

/**
 * Find all apps in the catalog.
 */
async function findAll(organizationId: string) {
  return db.query.apps.findMany({
    where: and(eq(apps.organizationId, organizationId), notDeleted),
    orderBy: (apps, { asc }) => [asc(apps.name)],
  });
}

/**
 * The organization's live rows by slug, each with its tier and manifest:
 * what the gateway's /mcp reads to decide whether a provider app can be
 * offered (gateway-mcp.ts `offeredProviderApps`), from the rows rather
 * than the caller's view. Tombstones left out; one statement.
 */
async function findSlugsAndManifests(organizationId: string) {
  return db
    .select({ appSlug: apps.appSlug, tier: apps.tier, manifest: apps.manifest })
    .from(apps)
    .where(and(eq(apps.organizationId, organizationId), notDeleted));
}

/**
 * Find all apps with access counts in a single query: how many distinct
 * members open each, any way (effective-access.ts). The version comes
 * along for the setup evaluation's cache key; the service keeps it
 * server-side.
 */
async function findAllWithAccessCounts(organizationId: string) {
  const access = effectiveAccess(organizationId);
  const results = await db
    .select({
      id: apps.id,
      organizationId: apps.organizationId,
      appId: apps.appSlug,
      name: apps.name,
      description: apps.description,
      hostname: apps.hostname,
      workerName: apps.workerName,
      tier: apps.tier,
      scope: apps.scope,
      manifest: apps.manifest,
      emailSenders: apps.emailSenders,
      emailInbound: apps.emailInbound,
      secretNames: apps.secretNames,
      versionId: apps.versionId,
      status: apps.status,
      deployedByActor: apps.deployedByActor,
      everyone: apps.everyone,
      createdAt: apps.createdAt,
      updatedAt: apps.updatedAt,
      accessCount: countDistinct(access.userId),
    })
    .from(apps)
    .leftJoin(access, eq(apps.id, access.appRowId))
    .where(and(eq(apps.organizationId, organizationId), notDeleted))
    .groupBy(apps.id)
    .orderBy(apps.name);

  return results;
}

/**
 * The shared apps (first-party, on the hosted gateway), deleted ones aside:
 * every organization's members may open them. With
 * `exceptOrganizationId`, those another organization owns (the platform
 * organization's own are among its apps already).
 */
async function findAllShared(exceptOrganizationId?: string) {
  return db.query.apps.findMany({
    extras: { icon: manifestIcon().as("icon") },
    where: and(
      eq(apps.scope, "shared"),
      notDeleted,
      ...(exceptOrganizationId
        ? [ne(apps.organizationId, exceptOrganizationId)]
        : []),
    ),
    orderBy: (apps, { asc }) => [asc(apps.name)],
  });
}

/** Shared app ids are reserved across organizations until deletion. */
async function findSharedByAppSlug(appSlug: string) {
  return db.query.apps.findFirst({
    where: and(eq(apps.appSlug, appSlug), eq(apps.scope, "shared"), notDeleted),
  });
}

/**
 * Find an app by its primary key ID.
 */
async function findById(id: string, organizationId: string) {
  return db.query.apps.findFirst({
    where: and(
      eq(apps.id, id),
      eq(apps.organizationId, organizationId),
      notDeleted,
    ),
  });
}

/**
 * Find an app the organization's members can call, by its primary key: the
 * organization's own, or a shared app another organization (the platform's)
 * owns. What a per-organization setting on the app (a monthly cap) may name.
 */
async function findCallableById(id: string, organizationId: string) {
  return db.query.apps.findFirst({
    where: and(
      eq(apps.id, id),
      or(eq(apps.organizationId, organizationId), eq(apps.scope, "shared")),
      notDeleted,
    ),
  });
}

/**
 * Find an app by its routing slug, including a deleted app's tombstone (its
 * slug stays reserved, and a redeploy by the same org restores it).
 */
async function findByAppSlug(appSlug: string, organizationId: string) {
  return db.query.apps.findFirst({
    where: and(
      eq(apps.appSlug, appSlug),
      eq(apps.organizationId, organizationId),
    ),
  });
}

/** A caller's Worker can still issue links with its previous id during a rename. */
async function findByCurrentOrPreviousSlug(
  appSlug: string,
  organizationId: string,
) {
  const current = await findByAppSlug(appSlug, organizationId);
  if (current) return current;
  const [previous] = await db
    .select({ id: appPreviousIds.appRowId })
    .from(appPreviousIds)
    .where(
      and(
        eq(appPreviousIds.organizationId, organizationId),
        eq(appPreviousIds.appSlug, appSlug),
      ),
    )
    .limit(1);
  return previous && findById(previous.id, organizationId);
}

/** Until the new hostname answers HTTPS, the previous address serves the app. */
async function pendingMoveHostname(id: string, organizationId: string) {
  const [pending] = await db
    .select({ hostname: appPreviousIds.hostname })
    .from(appPreviousIds)
    .where(
      and(
        eq(appPreviousIds.organizationId, organizationId),
        eq(appPreviousIds.appRowId, id),
        isNull(appPreviousIds.movedAt),
        isNull(appPreviousIds.retiredAt),
      ),
    )
    // In a chain of pending moves, intermediate hosts may never have served HTTPS.
    .orderBy(asc(appPreviousIds.renamedAt), asc(appPreviousIds.appSlug))
    .limit(1);
  return pending?.hostname;
}

/**
 * Update an app in the catalog.
 */
async function update(id: string, data: UpdateApp) {
  const { organizationId, ...changes } = data;

  await db
    .update(apps)
    .set({ ...changes, updatedAt: new Date() })
    .where(and(eq(apps.id, id), eq(apps.organizationId, organizationId)));
}

/**
 * Make a `binding` app `active` (its Worker answered over this gateway's
 * service binding). True when the app is active now; false when it was
 * deleted, disabled or never uploaded in the meantime. Concurrent requests
 * may all activate it: an app already active answers true again.
 */
/**
 * Make a `binding` app `active`: `activated` true when this call made it
 * so, false when it was already (another isolate got there first), null
 * when the row was deleted or disabled meanwhile. The row's name comes
 * along for the event the caller announces once, on the transition.
 */
async function activate(
  id: string,
  organizationId: string,
): Promise<{ activated: boolean; name: string } | null> {
  const rows = await db
    .update(apps)
    .set({ status: "active", updatedAt: new Date() })
    .where(
      and(
        eq(apps.id, id),
        eq(apps.organizationId, organizationId),
        eq(apps.status, "binding"),
      ),
    )
    .returning({ name: apps.name });
  if (rows.length === 1) return { activated: true, name: rows[0]!.name };
  const [row] = await db
    .select({ status: apps.status, name: apps.name })
    .from(apps)
    .where(and(eq(apps.id, id), eq(apps.organizationId, organizationId)));
  return row?.status === "active" ? { activated: false, name: row.name } : null;
}

/** How many `binding` rows one scheduled sweep looks at. */
const BINDING_SWEEP_MAX = 50;

/**
 * The install's `binding` rows, every organization's, oldest change first:
 * what the per-minute cron probes so a deploy finishes without a visit
 * (app-activation.ts activateDeployingApps).
 */
async function findBinding(limit = BINDING_SWEEP_MAX) {
  const rows = await db
    .select({
      id: apps.id,
      organizationId: apps.organizationId,
      appId: apps.appSlug,
      status: apps.status,
      updatedAt: apps.updatedAt,
    })
    .from(apps)
    .where(eq(apps.status, "binding"))
    .orderBy(apps.updatedAt)
    .limit(limit);
  return rows.map(({ updatedAt: _updatedAt, ...row }) => row);
}

/**
 * Delete an app, leaving a tombstone: the row stays with status "deleted",
 * so the perimeter stops routing it, the binding reconcile drops its service
 * binding, and its slug, hostname and worker name stay reserved to this
 * organization. (Dropping the row would let another org register the same
 * slug, and the old Worker would accept identity tokens minted for it.)
 * Everyone's access (direct and through groups), any personal access
 * tokens bound to it, its agent tools snapshot (for a remote MCP app,
 * what its server listed too), its place in AI connections, every
 * organization's settings on it (a monthly cap) and the access people
 * gave it to their OAuth connections go with it: the writes the CLI's
 * `delete` makes (`deleteUpdate` in the perimeter), plus the group grants
 * and the cap. Clean up an MCP app's own provider in the same transaction.
 */
async function tombstone(app: RemovalApp): Promise<McpProviderCleanup | null> {
  const update = deleteUpdate(app);
  if (!update) return null;
  const { organizationId } = app;
  const now = new Date();
  // A re-add can reuse the row id. If the remote app changed since the
  // caller read it, neither tombstone it nor remove its access or client.
  const remote =
    app.tier &&
    app.manifest &&
    app.updatedAt &&
    isRemoteMcpRow({ tier: app.tier, manifest: app.manifest })
      ? { updatedAt: app.updatedAt, manifest: app.manifest }
      : null;
  const id = remote
    ? sql<string>`(SELECT a.id FROM apps a WHERE a.id = ${app.id}
    AND a.organization_id = ${organizationId} AND a.status = 'deleted'
    AND a.updated_at = ${now.getTime()} AND a.manifest = ${app.manifest})`
    : app.id;
  const cleanup = await mcpProviderCleanup(app, id);
  const writes = [
    db
      .update(apps)
      .set({ ...update, updatedAt: now })
      .where(
        and(
          eq(apps.id, app.id),
          eq(apps.organizationId, organizationId),
          remote
            ? and(
                eq(apps.updatedAt, remote.updatedAt),
                eq(apps.status, app.status),
                eq(apps.manifest, remote.manifest),
              )
            : undefined,
        ),
      )
      .returning({ id: apps.id }),
    // A renamed app's previous hostnames stop being served (they stay
    // reserved to it, as its own do), and a revived app doesn't bring them back.
    db
      .update(appPreviousIds)
      .set({ retiredAt: now })
      .where(
        and(
          eq(appPreviousIds.appRowId, id),
          eq(appPreviousIds.organizationId, organizationId),
          isNull(appPreviousIds.retiredAt),
        ),
      ),
    db
      .delete(userAppAccess)
      .where(
        and(
          eq(userAppAccess.appRowId, id),
          eq(userAppAccess.organizationId, organizationId),
        ),
      ),
    db
      .delete(groupAppAccess)
      .where(
        and(
          eq(groupAppAccess.appRowId, id),
          eq(groupAppAccess.organizationId, organizationId),
        ),
      ),
    db
      .update(userAccessTokens)
      .set({ revokedAt: now, updatedAt: now })
      .where(
        and(
          eq(userAccessTokens.appRowId, id),
          eq(userAccessTokens.organizationId, organizationId),
          isNull(userAccessTokens.revokedAt),
        ),
      ),
    db
      .delete(appTools)
      .where(
        and(
          eq(appTools.appRowId, id),
          eq(appTools.organizationId, organizationId),
        ),
      ),
    db
      .delete(appToolCatalogs)
      .where(
        and(
          eq(appToolCatalogs.appRowId, id),
          eq(appToolCatalogs.organizationId, organizationId),
        ),
      ),
    db
      .delete(remoteMcpTools)
      .where(
        and(
          eq(remoteMcpTools.appRowId, id),
          eq(remoteMcpTools.organizationId, organizationId),
        ),
      ),
    // A native app signed in to it is signed out (AppService.delete
    // revokes and announces these first; this covers any other caller).
    db
      .update(mcpConnections)
      .set({ revokedAt: now, revokedReason: "app_removed" })
      .where(
        and(
          eq(mcpConnections.kind, "native"),
          isNull(mcpConnections.revokedAt),
          inArray(
            mcpConnections.id,
            db
              .select({ id: mcpConnectionApps.connectionId })
              .from(mcpConnectionApps)
              .where(eq(mcpConnectionApps.appRowId, id)),
          ),
        ),
      ),
    // Out of every AI connection that chose it: a later deploy brings the
    // same row back, and must not bring it back into those connections.
    db.delete(mcpConnectionApps).where(
      inArray(
        mcpConnectionApps.appRowId,
        db
          .select({ id: apps.id })
          .from(apps)
          .where(and(eq(apps.id, id), eq(apps.organizationId, organizationId))),
      ),
    ),
    // Its `app` event sink: the deploy that brings it back makes it again
    // from the manifest, if the manifest still subscribes.
    db
      .delete(eventSubscriptions)
      .where(
        and(
          eq(eventSubscriptions.sink, "app"),
          eq(eventSubscriptions.appRowId, id),
          eq(eventSubscriptions.organizationId, organizationId),
        ),
      ),
    // And every organization's settings on it (a shared app is capped per
    // organization): a cap on an app nobody can call could not be cleared,
    // and must not bind a later deploy under the same slug.
    db.delete(orgAppSettings).where(
      inArray(
        orgAppSettings.appRowId,
        db
          .select({ id: apps.id })
          .from(apps)
          .where(and(eq(apps.id, id), eq(apps.organizationId, organizationId))),
      ),
    ),
    db
      .delete(appToolGrants)
      .where(
        and(
          eq(appToolGrants.organizationId, organizationId),
          or(eq(appToolGrants.callerId, id), eq(appToolGrants.targetId, id)),
        ),
      ),
    // The access people gave it to their OAuth connections, in every
    // organization (a shared app's are in each member's own). The
    // connections stay: they are the person's, and other apps may use them.
    db.delete(providerAppAccess).where(
      inArray(
        providerAppAccess.appRowId,
        db
          .select({ id: apps.id })
          .from(apps)
          .where(and(eq(apps.id, id), eq(apps.organizationId, organizationId))),
      ),
    ),
  ] as const;
  const result = cleanup
    ? await db.batch([
        ...writes,
        cleanup.connections,
        cleanup.sealed,
        cleanup.finish,
      ])
    : await db.batch([...writes]);
  if (remote && !result[0].length) {
    throw new PublicError(
      "REMOTE_MCP_INVALID",
      "This MCP app changed during removal. Check the current app before removing it.",
    );
  }
  if (!cleanup) return null;
  const finish = result.at(-1);
  const exclusive = Array.isArray(finish) && finish.length > 0;
  const state = exclusive
    ? cleanup.operator
      ? "operator"
      : "removed"
    : "retained";
  if (state === "removed") invalidateGatewayProviders();
  return {
    provider: cleanup.provider,
    state,
    settings: state === "operator" ? cleanup.settings : [],
    connections: result[writes.length]?.length ?? 0,
  };
}

/**
 * Every live app on this gateway, whichever organization, with its
 * deployed manifest: what the provider tools check a registry row against
 * (an app's own secret names, the capability ids it lists).
 */
async function findAllManifests() {
  return db
    .select({
      id: apps.id,
      organizationId: apps.organizationId,
      appSlug: apps.appSlug,
      manifest: apps.manifest,
    })
    .from(apps)
    .where(notDeleted)
    .orderBy(apps.appSlug, apps.organizationId);
}

export const AppRepository = {
  findAll,
  findAllManifests,
  findSlugsAndManifests,
  findAllWithAccessCounts,
  findAllShared,
  findSharedByAppSlug,
  findById,
  findCallableById,
  findByAppSlug,
  findByCurrentOrPreviousSlug,
  pendingMoveHostname,
  update,
  activate,
  findBinding,
  tombstone,
} as const;
