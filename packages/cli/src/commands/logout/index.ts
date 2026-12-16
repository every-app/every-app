import { runCfJson, createCfRunner, type CfRunner } from "@/lib/cf/runner";
import { CfWhoamiOutput, type CfWhoami } from "@/lib/cf/schemas";
import { EveryAppError } from "@/lib/errors";
import { signedInGateways, signOutOfGateway } from "@/lib/gatewayApi";
import { gatewayOrigin } from "@/lib/linkedDev";
import { CLI } from "@/lib/output/command";
import type { EventSink } from "@/lib/output/events";
import { commandLines, factLines, finish } from "@/lib/output/result";
import { runCommand } from "@/lib/output/run";

/** Env vars cf accepts as an API token (`CF_API_TOKEN` is cf's legacy fallback). */
const TOKEN_VARS = ["CLOUDFLARE_API_TOKEN", "CF_API_TOKEN"] as const;
const PROFILE_VAR = "CLOUDFLARE_AUTH_PROFILE";

interface LogoutCommandFlags {
  gateway?: string;
  json?: boolean;
  verbose?: boolean;
}

/**
 * `everyapp logout`: log cf out of Cloudflare.
 * `everyapp logout --gateway <url>`: revoke and forget the sign-in to that
 * Gateway's admin API.
 */
export async function logout(flags: LogoutCommandFlags): Promise<void> {
  await runCommand(flags, async (out) => {
    await runLogout(flags, out);
  });
}

/** Dispatch `everyapp logout` to Gateway sign-out (whenever `--gateway` was passed, even empty) or Cloudflare logout. */
export async function runLogout(
  flags: Pick<LogoutCommandFlags, "gateway">,
  out: EventSink,
  deps: {
    signOut?: typeof signOutOfGateway;
    cloudflare?: Omit<LogOutOfCloudflareOptions, "out">;
  } = {},
): Promise<void> {
  if (flags.gateway !== undefined) {
    await signOutOfGatewayAndSay(out, gatewayOrigin(flags.gateway), deps.signOut);
    return;
  }
  await logOutOfCloudflare({ out, ...deps.cloudflare });
}

/** Sign out of `gateway` and say what happened: signed out, forgotten here only, or never signed in. */
export async function signOutOfGatewayAndSay(
  out: EventSink,
  gateway: string,
  signOut: typeof signOutOfGateway = signOutOfGateway,
): Promise<void> {
  const signedOut = await signOut(gateway);
  const said = signedOut
    ? `Signed out of ${gateway}${signedOut.revoked ? "" : " (forgotten here; revoke it under Settings → Agents there)"}.`
    : `Not signed in to ${gateway}.`;
  finish(out, {
    headline: signedOut ? `Signed out of ${gateway}` : `Not signed in to ${gateway}`,
    ticked: signedOut !== null,
    // Forgotten on this computer only: the Gateway still honors it until it is revoked there.
    blocks: [signedOut && !signedOut.revoked ? factLines([{ label: "Revoke it there too", value: "Settings → Agents" }]) : []],
    message: [said],
    data: { gateway, signedIn: false, revoked: signedOut?.revoked ?? false },
  });
}

interface LogOutOfCloudflareOptions {
  out: EventSink;
  cf?: CfRunner;
  env?: NodeJS.ProcessEnv;
  /** The Gateways this machine is signed in to. */
  gateways?: () => string[];
  platform?: NodeJS.Platform;
}

/**
 * Remove the Cloudflare login cf keeps, and say what still gives this
 * machine access: CLOUDFLARE_API_TOKEN / CF_API_TOKEN while set, and each
 * Gateway sign-in (never signed out of here: that takes `--gateway <url>`).
 */
export async function logOutOfCloudflare({
  out,
  cf = createCfRunner(),
  env = process.env,
  gateways = signedInGateways,
  platform = process.platform,
}: LogOutOfCloudflareOptions): Promise<void> {
  const envProfile = env[PROFILE_VAR]?.trim();
  if (envProfile && envProfile !== "default") {
    throw namedProfileError(envProfile, PROFILE_VAR, env, platform);
  }

  const before = await storedLogin(cf);
  if (before.profile?.name && before.profile.name !== "default") {
    throw namedProfileError(before.profile.name, before.profile.source ?? undefined, env, platform);
  }

  // Always, not only when whoami found a login: a stored one Cloudflare no longer accepts is removed too.
  await cf.run({ plane: "account", mode: "text", args: ["auth", "logout"], env: WITHOUT_TOKENS });
  if (before.authenticated && (await storedLogin(cf)).authenticated) {
    throw new EveryAppError(
      "CLOUDFLARE_LOGOUT_FAILED",
      "Still logged in to Cloudflare\nCloudflare's logout ran, and the login is still there.",
      { retryable: true, rerun: `${CLI} logout` },
    );
  }

  const tokenVars = TOKEN_VARS.filter((name) => Boolean(env[name]));
  const token = tokenVars.length > 0;
  const email = before.authenticated ? (before.email ?? null) : null;
  const signedIn = gateways().map((gateway) => ({ gateway, signOut: `${CLI} logout --gateway ${gateway}` }));
  const clearToken = token ? clearVars(tokenVars, env, platform) : undefined;
  const tokenLabel = tokenVars.join(" and ");
  const plural = tokenVars.length > 1;
  const headline = before.authenticated ? "Logged out of Cloudflare" : "Already logged out of Cloudflare";
  finish(out, {
    headline,
    ticked: before.authenticated,
    blocks: [
      clearToken
        ? [
            `${tokenLabel} ${plural ? "are" : "is"} still set: commands in this shell keep working with ${plural ? "them" : "it"}.`,
            ...commandLines(plural ? "Clear them" : "Clear it", [clearToken]),
          ]
        : [],
      signedIn.length > 0
        ? [
            signedIn.length === 1 ? "Still signed in to a Gateway. Sign out:" : `Still signed in to ${signedIn.length} Gateways. Sign out of each:`,
            ...signedIn.map(({ signOut }) => `  ${signOut}`),
          ]
        : [],
    ],
    message: [
      `${headline}${email ? ` (${email})` : ""}.`,
      ...(clearToken
        ? [
            `${tokenLabel} ${plural ? "are" : "is"} still set, and commands keep working with ${plural ? "them" : "it"}. Clear ${plural ? "them" : "it"}: ${clearToken}`,
          ]
        : []),
      ...signedIn.map(({ gateway, signOut }) => `Still signed in to ${gateway}. Sign out: ${signOut}`),
    ],
    data: { loggedOut: before.authenticated, email, token, ...(clearToken ? { clearToken } : {}), gateways: signedIn },
  });
}

/** For cf, as if no API token env var were set: cf prefers either var, and with one set neither sees nor removes the stored login. */
const WITHOUT_TOKENS = {
  CLOUDFLARE_API_TOKEN: undefined,
  CF_API_TOKEN: undefined,
};

/** The login cf keeps on this machine, whatever API token env vars say. */
function storedLogin(cf: CfRunner): Promise<CfWhoami> {
  return runCfJson(cf, { plane: "account", args: ["auth", "whoami"], env: WITHOUT_TOKENS }, CfWhoamiOutput);
}

/** Refuse to touch credentials while a named cf profile is active (`cf auth logout` always removes only the default profile). */
function namedProfileError(
  profile: string,
  source: string | undefined,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): EveryAppError {
  const fromEnv = source === PROFILE_VAR || Boolean(env[PROFILE_VAR]?.trim());
  const fix = fromEnv
    ? `clear ${PROFILE_VAR} (${clearVars([PROFILE_VAR], env, platform)}) to log out of the default profile, or delete "${profile}" with \`cf auth delete ${profile}\``
    : `delete "${profile}" with \`cf auth delete ${profile}\`, or unbind it with \`cf auth deactivate\``;
  return new EveryAppError(
    "CLOUDFLARE_NAMED_PROFILE",
    `Cloudflare profile "${profile}" is active\n${CLI} logout only removes Cloudflare's default profile, so nothing was changed.`,
    { fix, data: { profile, ...(source ? { source } : {}) } },
  );
}

/** What clears one or more environment variables in the person's shell. */
function clearVars(names: readonly string[], env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string {
  if (platform === "win32") return `Remove-Item ${names.map((name) => `Env:${name}`).join(", ")}`;
  return /(^|\/)fish$/.test(env["SHELL"] ?? "") ? `set -e ${names.join(" ")}` : `unset ${names.join(" ")}`;
}
