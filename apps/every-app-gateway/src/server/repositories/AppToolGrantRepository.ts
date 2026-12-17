import { and, count, countDistinct, eq, gt, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { db } from "@/db";
import { apps, appToolGrants as grants } from "@/db/schema";
import type { OrgContext } from "@/server/organization/orgContext";

type Pair = {
  organizationId: string;
  userId: string;
  callerId: string;
  targetId: string;
};

function ownedBy(org: OrgContext) {
  return and(
    eq(grants.organizationId, org.orgId),
    eq(grants.userId, org.userId),
  );
}

const caller = alias(apps, "caller");
const target = alias(apps, "target");

function grantRows() {
  return db
    .select({
      id: grants.id,
      fromApp: caller.appSlug,
      fromName: caller.name,
      toApp: target.appSlug,
      toName: target.name,
      tool: grants.tool,
      title: grants.title,
      risk: grants.risk,
    })
    .from(grants)
    .innerJoin(caller, eq(caller.id, grants.callerId))
    .innerJoin(target, eq(target.id, grants.targetId));
}

async function list(org: OrgContext) {
  return grantRows()
    .where(ownedBy(org))
    .orderBy(caller.name, target.name, grants.title);
}

// The terminal and MCP show one level at a time. An app slug is unique
// within the organization and a tool name is unique within an app pair.
const PAGE_SIZE = 10;

async function page(
  org: OrgContext,
  toApp?: string,
  fromApp?: string,
  after?: string,
) {
  const scope = and(
    ownedBy(org),
    toApp ? eq(target.appSlug, toApp) : undefined,
  );
  if (fromApp) {
    const rows = await grantRows()
      .where(
        and(
          scope,
          eq(caller.appSlug, fromApp),
          after ? gt(grants.tool, after) : undefined,
        ),
      )
      .orderBy(grants.tool)
      .limit(PAGE_SIZE + 1);
    return {
      grants: rows.slice(0, PAGE_SIZE),
      nextAfter: rows.length > PAGE_SIZE ? rows[PAGE_SIZE - 1].tool : null,
    };
  }

  const app = toApp ? caller : target;
  const rows = await db
    .select({
      app: app.appSlug,
      name: app.name,
      permissions: count(),
      ...(!toApp && { connections: countDistinct(grants.callerId) }),
    })
    .from(grants)
    .innerJoin(caller, eq(caller.id, grants.callerId))
    .innerJoin(target, eq(target.id, grants.targetId))
    .where(and(scope, after ? gt(app.appSlug, after) : undefined))
    .groupBy(app.appSlug, app.name)
    .orderBy(app.appSlug)
    .limit(PAGE_SIZE + 1);
  return {
    apps: rows.slice(0, PAGE_SIZE),
    nextAfter: rows.length > PAGE_SIZE ? rows[PAGE_SIZE - 1].app : null,
  };
}

async function forPair(pair: Pair, tool?: string) {
  return db
    .select({
      id: grants.id,
      tool: grants.tool,
      permissionHash: grants.permissionHash,
    })
    .from(grants)
    .where(
      and(
        eq(grants.organizationId, pair.organizationId),
        eq(grants.userId, pair.userId),
        eq(grants.callerId, pair.callerId),
        eq(grants.targetId, pair.targetId),
        tool ? eq(grants.tool, tool) : undefined,
      ),
    );
}

async function allow(
  pair: Pair,
  permissions: Pick<
    typeof grants.$inferInsert,
    "tool" | "title" | "risk" | "permissionHash"
  >[],
) {
  const grantedAt = new Date();
  const [first, ...rest] = permissions.map((permission) =>
    db
      .insert(grants)
      .values({
        ...pair,
        ...permission,
        id: crypto.randomUUID(),
        grantedAt,
      })
      .onConflictDoUpdate({
        target: [
          grants.organizationId,
          grants.userId,
          grants.callerId,
          grants.targetId,
          grants.tool,
        ],
        set: {
          title: sql`excluded.title`,
          risk: sql`excluded.risk`,
          permissionHash: sql`excluded.permission_hash`,
          grantedAt,
        },
      }),
  );
  if (first) await db.batch([first, ...rest]);
}

async function revoke(org: OrgContext, id: string) {
  const [removed] = await db
    .delete(grants)
    .where(and(ownedBy(org), eq(grants.id, id)))
    .returning({ id: grants.id });
  return removed;
}

export const AppToolGrantRepository = { list, page, forPair, allow, revoke };
