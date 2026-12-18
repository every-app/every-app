import { EveryAppError } from "@/lib/errors";
import { CLI } from "@/lib/output/command";
import type { GatewayApi } from "./index";

// Older Gateways expose the same tool names, but can silently narrow a
// grant or leave credentials behind. Check the deployed behavior before
// writing, even when the database and package versions happen to match.
export async function requireMcpAdmin(api: GatewayApi): Promise<void> {
  const { features } = await api.call("everyapp_mcp_list", {});
  if (Array.isArray(features) && features.includes("managed-mcp-apps")) return;
  throw new EveryAppError(
    "GATEWAY_OUTDATED",
    "This Gateway needs an update to manage MCP apps. Nothing changed.",
    {
      fix: `Ask the operator to run ${CLI} update --gateway ${api.gateway}, then try again.`,
      data: { gateway: api.gateway, needs: "managed-mcp-apps" },
    },
  );
}
