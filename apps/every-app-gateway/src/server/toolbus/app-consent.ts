import { validateManifest } from "@every-app/perimeter/manifest";
import { catalogHash, isAppCallable } from "@every-app/sdk/internal";
import type { ToolBusTool } from "@every-app/toolbus";
import { GatewayError, PublicError } from "@/server/errors";
import { resolvePrimaryOrganizationRole } from "@/server/org-roles";
import type { OrgContext } from "@/server/organization/orgContext";
import { AppAccessRepository } from "@/server/repositories/AppAccessRepository";
import { AppRepository } from "@/server/repositories/AppRepository";
import { AppToolGrantRepository } from "@/server/repositories/AppToolGrantRepository";
import { AppToolRepository } from "@/server/repositories/AppToolRepository";
import { OrganizationMembersRepository } from "@/server/repositories/OrganizationMembersRepository";
import { isUserBanned } from "@/server/user-ban";
import { catalogSetup, syncUnsyncedApps } from "./gateway-mcp";

type RequestPair = { fromApp: string; toApp: string };

/** Consent and dispatch both need current membership, access and target opt-in. */
export async function appToolAccess(
  organizationId: string,
  userId: string,
  { fromApp, toApp }: RequestPair,
  tool?: string,
) {
  const scope = {
    organizationId,
    userId,
    sharedApps: false,
    serviceAppSlug: toApp,
  };
  const [member, sourceAccess, [current]] = await Promise.all([
    OrganizationMembersRepository.findMembershipWithUser(
      userId,
      organizationId,
    ),
    AppAccessRepository.hasAccessByUserAndAppSlug(
      userId,
      fromApp,
      organizationId,
    ),
    AppToolRepository.findVisibleCatalogs(scope, tool),
  ]);
  const role = member && resolvePrimaryOrganizationRole(member.role);
  if (
    !member ||
    !role ||
    isUserBanned(member) ||
    member.organizationStatus !== "active" ||
    !sourceAccess
  )
    return { denied: "caller_not_active" } as const;
  // A redeploy need not visit the hostname. Refresh only this accessible app.
  let target = current;
  if (!target) {
    await syncUnsyncedApps(scope);
    [target] = await AppToolRepository.findVisibleCatalogs(scope, tool);
  }
  if (!target) return { denied: "app_tool_unavailable" } as const;
  const setup = await catalogSetup(target, organizationId);
  if (setup && !setup.ready) return { denied: "app_not_ready" } as const;
  return { member, role, target };
}

// A new purpose, risk or tool definition needs permission again. Unrelated
// tools and routine releases leave the person's other choices intact.
export function permissionHash(why: string, tool: ToolBusTool) {
  return catalogHash({ instructions: why, tools: [tool] });
}

function unavailable(): never {
  throw new GatewayError(
    "ACCESS_DENIED",
    "This app connection is unavailable.",
  );
}

type ConsentRequest = RequestPair & { tool?: string };

type ConsentOwner = Pick<OrgContext, "orgId" | "userId">;

async function resolveRequest(org: ConsentOwner, input: ConsentRequest) {
  const { toApp } = input;
  const caller = await AppRepository.findByCurrentOrPreviousSlug(
    input.fromApp,
    org.orgId,
  );
  if (
    !caller ||
    caller.status !== "active" ||
    caller.scope !== "org" ||
    caller.tier !== "service_binding" ||
    !caller.workerName ||
    !caller.hostname ||
    !caller.manifest ||
    caller.appSlug === toApp
  )
    unavailable();
  const { apps, icon } = validateManifest(JSON.parse(caller.manifest));
  const grant = apps && Object.hasOwn(apps, toApp) ? apps[toApp] : undefined;
  if (!grant) unavailable();
  const fromApp = caller.appSlug;
  const access = await appToolAccess(org.orgId, org.userId, { fromApp, toApp });
  if ("denied" in access) unavailable();
  const { member, target } = access;
  const pair = {
    organizationId: org.orgId,
    userId: org.userId,
    callerId: caller.id,
    targetId: target.appRowId,
  };
  const saved = await AppToolGrantRepository.forPair(pair);
  const tools = target.tools.filter(
    (t) =>
      (!input.tool || input.tool === t.name) &&
      Object.hasOwn(grant.tools, t.name) &&
      grant.tools[t.name] === t.risk &&
      isAppCallable(t),
  );
  if (!tools.length) unavailable();
  const permissions = await Promise.all(
    tools.map(async (t) => {
      const hash = await permissionHash(grant.why, t);
      const existing = saved.find(
        (s) => s.tool === t.name && s.permissionHash === hash,
      );
      return {
        tool: t.name,
        title: t.title || t.name,
        risk: t.risk,
        permissionHash: hash,
        grantId: existing?.id,
      };
    }),
  );
  const returnHost =
    (await AppRepository.pendingMoveHostname(caller.id, org.orgId)) ??
    caller.hostname;
  const callerUrl = new URL(`https://${returnHost}/`);
  if (callerUrl.host !== returnHost) unavailable();
  const details = {
    fromApp,
    fromName: caller.name,
    toApp,
    toName: target.name,
    userEmail: member.email,
    why: grant.why,
    callerUrl: callerUrl.href,
    fromIcon: icon ?? null,
    toHost: target.hostname,
    toIcon: target.manifest
      ? (validateManifest(JSON.parse(target.manifest)).icon ?? null)
      : null,
  };
  const revision = await catalogHash({
    instructions: JSON.stringify([
      pair,
      details,
      permissions.map((p) => p.grantId),
    ]),
    tools,
  });
  return { pair, details, revision, permissions };
}

export async function previewConsent(org: ConsentOwner, input: ConsentRequest) {
  const { details, revision, permissions } = await resolveRequest(org, input);
  const tools = permissions.map(({ tool, title, risk, grantId }) => ({
    tool,
    title,
    risk,
    granted: !!grantId,
  }));
  return { ...details, revision, tools };
}

export async function allowTools(
  org: OrgContext,
  input: ConsentRequest & { revision: string },
) {
  const { pair, revision, permissions } = await resolveRequest(org, input);
  if (revision !== input.revision)
    throw new PublicError(
      "INVALID_INPUT",
      "The request changed. Review the permissions again.",
    );
  const pending = permissions
    .filter((p) => !p.grantId)
    .map(({ tool, title, risk, permissionHash }) => ({
      tool,
      title,
      risk,
      permissionHash,
    }));
  if (!pending.length) unavailable();
  await AppToolGrantRepository.allow(pair, pending);
}
