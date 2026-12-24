import { env } from "cloudflare:workers";
import { createServerFn } from "@tanstack/react-start";
import { ConfigurationError, gatewayUrl } from "@every-app/sdk/server";
import { ensureUserMiddleware } from "@every-app/sdk/tanstack-start";

/** What the frame around every page shows (src/client/components/AppShell.tsx). */
export const getFrame = createServerFn()
  .middleware([ensureUserMiddleware])
  .handler(() => ({
    // The Worker holds no copy of everyapp.config.ts (the Gateway keeps it),
    // only its id: `everyapp create` names the app after it, so the frame
    // does too. Write the app's own name here once it has one.
    name: nameFromId(env.EVERYAPP_APP_ID),
    gatewayUrl: gatewayOrigin(),
  }));

/**
 * The Gateway's origin (in `everyapp dev`, the local launcher's): the way
 * back to the other apps, and the host the light/dark cookie is set on so
 * the launcher and every app share the pick. Null when the Worker has no
 * GATEWAY_URL; the pick then stays in this app's localStorage.
 */
function gatewayOrigin(): string | null {
  try {
    return new URL(gatewayUrl(env)).origin;
  } catch (error) {
    if (!(error instanceof ConfigurationError)) throw error;
    return null;
  }
}

/** `simple-todo` as "Simple Todo": each dash-separated word capitalized. */
function nameFromId(id: string): string {
  return id
    .split("-")
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}
