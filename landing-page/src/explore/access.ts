import { readBody } from "./body";
import { jwtVerify } from "jose";
import { reviewKey, type ExploreSettings } from "./settings";

// The staff Worker signs the entire command with the Gateway-verified user ID.
// Never accept the reviewer from an inbound header or a listing field.
export async function reviewCommand(req: Request, env: ExploreSettings) {
  const key = reviewKey(env);
  if (
    !key ||
    req.method !== "POST" ||
    req.headers.has("origin") ||
    req.headers.get("content-type") !== "application/jwt"
  )
    return null;
  try {
    const token = await readBody(req, 12288);
    if (!token) return null;
    const { payload } = await jwtVerify(token, new TextEncoder().encode(key), {
      algorithms: ["HS256"],
      issuer: "https://explore-reviews.everyapp.team",
      audience: "https://everyapp.com/api/explore/reviews",
      requiredClaims: ["exp", "sub", "iat"],
      maxTokenAge: "60s",
    });
    if (
      !payload.sub ||
      typeof payload.sub !== "string" ||
      payload.sub.length > 160
    )
      return null;
    return { reviewer: payload.sub, command: payload.command };
  } catch {
    return null;
  }
}
