import { z } from "zod";
import type { RegisteredApp } from "@every-app/perimeter";
import {
  isAppCallable,
  TOOL_NAME_PATTERN,
  type EveryAppUser,
} from "@every-app/sdk/internal";
import {
  appSurfaceView,
  createArgumentsDigester,
  executeToolCall,
  MAX_REQUEST_BODY_BYTES,
} from "@every-app/toolbus";
import { GatewayError } from "@/server/errors";
import { readCapped } from "@/server/capabilities/read-capped";
import { capabilityRefusal } from "@/server/capabilities/refusal";
import { AppToolGrantRepository } from "@/server/repositories/AppToolGrantRepository";
import { appToolAccess, permissionHash, previewConsent } from "./app-consent";
import { serveCatalog } from "./gateway-mcp";
import { auditToolCall, toolCallDeps } from "./runtime";

const appId = z
  .string()
  .max(63)
  .regex(/^[a-z]([a-z0-9-]*[a-z0-9])?$/);
const requestSchema = z
  .object({
    app: appId,
    tool: z.string().regex(TOOL_NAME_PATTERN),
    arguments: z.record(z.string(), z.unknown()),
  })
  .strict()
  .or(z.strictObject({ app: appId, permissions: z.literal(true) }));

/** Called only by the private AppGateway binding, after verifying the caller
 * and its web identity. Never forward the caller's token to the destination. */
export async function handleAppToolCall(
  request: Request,
  caller: RegisteredApp,
  user: EveryAppUser,
) {
  if (request.method !== "POST")
    return capabilityRefusal(
      405,
      "method_not_allowed",
      "Call an app tool with POST.",
      { allow: "POST" },
    );
  const start = Date.now();
  const raw = await readCapped(request, MAX_REQUEST_BODY_BYTES);
  if (raw === null)
    return capabilityRefusal(
      413,
      "payload_too_large",
      "The app tool request exceeds 256 KiB.",
    );
  let input: unknown;
  try {
    input = JSON.parse(raw);
  } catch {
    return capabilityRefusal(
      400,
      "invalid_app_tool_call",
      "Expected a JSON object.",
    );
  }
  const parsed = requestSchema.safeParse(input);
  if (!parsed.success)
    return capabilityRefusal(
      400,
      "invalid_app_tool_call",
      "Expected an app tool call or a permission check.",
    );
  const organizationId = caller.organizationId;
  const userId = user.id;
  if ("permissions" in parsed.data) {
    try {
      const { tools } = await previewConsent(
        { orgId: organizationId, userId },
        { fromApp: caller.appId, toApp: parsed.data.app },
      );
      return Response.json(tools);
    } catch (error) {
      if (error instanceof GatewayError && error.code === "ACCESS_DENIED")
        return capabilityRefusal(
          403,
          "app_tool_not_allowed",
          "This app connection is unavailable.",
        );
      throw error;
    }
  }
  const { app, tool, arguments: args } = parsed.data;
  // Do not disclose the existence of another organization's apps or private tools.
  const refuse = (reason: string) => {
    auditToolCall({
      surface: "app",
      tool,
      appId: app,
      decision: "blocked",
      outcome: "not_run",
      reason,
      callId: crypto.randomUUID(),
      durationMs: Date.now() - start,
      userId,
      organizationId,
      credentialKind: "app",
      credentialId: caller.appId,
    });
    if (reason === "app_tool_consent_required")
      return capabilityRefusal(
        403,
        reason,
        "Allow this app to use the tool in EveryApp.",
      );
    return capabilityRefusal(
      403,
      "app_tool_not_allowed",
      "This app tool is unavailable or access was denied.",
    );
  };
  const grants = caller.manifest.apps;
  const grant = grants && Object.hasOwn(grants, app) ? grants[app] : undefined;
  if (
    !caller.rowId ||
    app === caller.appId ||
    !grant ||
    !Object.hasOwn(grant.tools, tool)
  )
    return refuse("app_tool_not_granted");
  const access = await appToolAccess(
    organizationId,
    userId,
    { fromApp: caller.appId, toApp: app },
    tool,
  );
  if (access.denied) return refuse(access.denied);
  const { member, role, target } = access;
  const descriptor = target.tools[0];
  if (
    !descriptor ||
    !isAppCallable(descriptor) ||
    grant.tools[tool] !== descriptor.risk
  )
    return refuse("app_tool_unavailable");
  const [consent] = await AppToolGrantRepository.forPair(
    {
      organizationId,
      userId,
      callerId: caller.rowId,
      targetId: target.appRowId,
    },
    tool,
  );
  if (
    !consent ||
    consent.permissionHash !== (await permissionHash(grant.why, descriptor))
  )
    return refuse("app_tool_consent_required");

  // Only the selected local tool is in the view. Gateway built-ins, wrappers
  // and cross-app routing are unavailable even to the workspace owner.
  const view = appSurfaceView(serveCatalog(target), {
    userId,
    email: member.email,
    organizationId,
    organizationName: member.organizationName,
    orgRole: role,
    credential: { kind: "app", id: caller.appId, rowId: caller.rowId },
    access: descriptor.risk,
    appScope: "selected",
  });
  const response = await executeToolCall(
    view,
    { name: tool, arguments: args },
    toolCallDeps(createArgumentsDigester),
  );
  return response.kind === "result"
    ? Response.json(response.result)
    : capabilityRefusal(
        403,
        "app_tool_not_allowed",
        "This app tool is unavailable or access was denied.",
      );
}
