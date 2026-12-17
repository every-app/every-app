import {
  APP_TOOL_CALL_PATH,
  ConfigurationError,
  IDENTITY_HEADER,
  type ToolCallResultV1,
  type ToolRisk,
} from "../internal/index.js";
import {
  applyAttribution,
  attributionFor,
  AttributionError,
  isRequest,
} from "./attribution.js";
import { BINDING_ORIGIN, type GatewayServiceBinding } from "./gatewayFetch.js";
import { GatewayRefusalError, gatewayRefusal } from "./refusal.js";

export interface CallAppToolOptions {
  env: object;
  /** Target app id and local tool name as declared in the calling app's manifest. */
  app: string;
  tool: string;
  arguments: Record<string, unknown>;
  /** Defaults to the signed-in request being served. No background calls. */
  for?: Request;
}

/**
 * Call one opted-in tool as the signed-in person. A refused call throws
 * GatewayRefusalError. A tool-level error returns a result with isError set.
 */
export async function callAppTool({
  env,
  app,
  tool,
  arguments: args,
  for: request,
}: CallAppToolOptions): Promise<ToolCallResultV1> {
  return requestAppTools(env, request, { app, tool, arguments: args });
}

/** Check consent without invoking tools. Use the target app's title and risk when displaying permissions. */
export async function appToolPermissions({
  env,
  app,
  for: request,
}: Pick<CallAppToolOptions, "env" | "app" | "for">): Promise<
  { tool: string; title: string; risk: ToolRisk; granted: boolean }[]
> {
  return requestAppTools(env, request, { app, permissions: true });
}

async function requestAppTools<Result>(
  env: object,
  request: Request | undefined,
  body: object,
): Promise<Result> {
  const method = "permissions" in body ? "appToolPermissions" : "callAppTool";
  const target = attributionFor(env, request, method);
  if (!isRequest(target) || !target.headers.get(IDENTITY_HEADER)) {
    throw new AttributionError(method + " needs a signed-in request.");
  }
  // App calls require the deployed app's binding, never a linked-dev tunnel.
  const binding = (env as { EVERY_APP_GATEWAY?: GatewayServiceBinding })
    .EVERY_APP_GATEWAY;
  if (typeof binding?.fetch !== "function") {
    throw new ConfigurationError(
      method + " needs the EVERY_APP_GATEWAY binding.",
    );
  }
  const headers = new Headers({ "content-type": "application/json" });
  applyAttribution(headers, target);
  const response = await binding.fetch(
    new Request(BINDING_ORIGIN + APP_TOOL_CALL_PATH, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    }),
  );
  const refusal = await gatewayRefusal(response);
  if (refusal) throw new GatewayRefusalError(refusal);
  if (!response.ok) {
    throw new GatewayRefusalError({
      status: response.status,
      code: "app_tool_call_failed",
      message: `The EveryApp gateway answered ${response.status} to the app tool call.`,
    });
  }
  return response.json() as Promise<Result>;
}
