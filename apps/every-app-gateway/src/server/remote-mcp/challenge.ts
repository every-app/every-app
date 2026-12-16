import {
  parseWwwAuthenticate,
  type McpBearerChallenge,
  type McpOAuthFetch,
} from "@every-app/sdk/internal";
import { RemoteMcpClient } from "@every-app/toolbus/remote";

/**
 * Ask a URL the registry already approved, without a credential. The normal
 * client handles both protocol versions, time and size limits, and refuses
 * redirects. Only a 401/403 tells us the server requires a credential.
 * An empty challenge means it didn't advertise OAuth metadata.
 */
export async function mcpChallenge(
  url: string,
  fetcher: McpOAuthFetch,
): Promise<McpBearerChallenge | null | "unreachable"> {
  let challenge: McpBearerChallenge | null = null;
  const client = new RemoteMcpClient({
    url,
    fetch: async (input, init) => {
      const request = new Request(input, init);
      const response = await fetcher(request.url, {
        method: request.method,
        headers: request.headers,
        body: await request.text(),
        signal: request.signal,
        redirect: "manual",
      });
      if (response.status === 401 || response.status === 403) {
        challenge =
          parseWwwAuthenticate(response.headers.get("www-authenticate")) ?? {};
      }
      return response;
    },
  });
  try {
    await client.listTools();
    return challenge;
  } catch {
    // The client throws on an authentication challenge as well as on
    // timeouts, redirects and invalid replies. Only a listing proves access.
    return challenge ?? "unreachable";
  }
}
