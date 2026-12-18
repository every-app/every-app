import { createRemoteJWKSet, jwtVerify } from "jose";

import { teamName, type ExploreSettings } from "./settings";

let keys: ReturnType<typeof createRemoteJWKSet> | undefined;
let team: string | undefined;

// Access protects /explore/admin and all its descendants. Verify the application
// assertion again here, including on direct requests to the moderation API.
export async function reviewer(req: Request, env: ExploreSettings) {
  const token = req.headers.get("Cf-Access-Jwt-Assertion");
  const name = env.EXPLORE_ACCESS_TEAM;
  const audience = env.EXPLORE_ACCESS_AUD;
  if (!name || !teamName.test(name) || !audience || !token) return null;
  const issuer = "https://" + name + ".cloudflareaccess.com";
  if (!keys || team !== name) {
    keys = createRemoteJWKSet(new URL(issuer + "/cdn-cgi/access/certs"));
    team = name;
  }
  try {
    const { payload } = await jwtVerify(token, keys, {
      issuer,
      audience,
      algorithms: ["RS256"],
      requiredClaims: ["exp", "sub", "email"],
    });
    return (
      (payload.type === "app" &&
        typeof payload.email === "string" &&
        payload.email.includes("@") &&
        payload.email_verified !== false &&
        typeof payload.sub === "string" &&
        payload.email &&
        payload.sub) ||
      null
    );
  } catch {
    return null;
  }
}
