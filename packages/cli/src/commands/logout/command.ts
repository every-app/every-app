import { buildCommand } from "@stricli/core";
import { jsonFlag, verboseFlag } from "../flags";

export const logoutCommand = buildCommand({
  loader: async () => {
    const { logout } = await import(".");
    return logout;
  },
  parameters: {
    positional: { kind: "tuple", parameters: [] },
    flags: {
      gateway: {
        kind: "parsed",
        parse: String,
        optional: true,
        placeholder: "url",
        brief: "Sign out of this Gateway instead: revoke this machine's sign-in there and forget it",
      },
      json: jsonFlag,
      verbose: verboseFlag,
    },
  },
  docs: {
    brief: "Log out of Cloudflare, or sign out of a Gateway with --gateway",
    fullDescription: [
      "Log out of Cloudflare",
      "",
      "Removes the Cloudflare login this machine keeps, the one login, setup, status, deploy and",
      "update use. Already logged out, it says so. CLOUDFLARE_API_TOKEN is not a login: while it",
      "is set, commands keep working with it, and the result says how to clear it. Gateway",
      "sign-ins stay; each one is listed with the command that signs out of it.",
      "",
      "Sign out of a Gateway (--gateway <url>)",
      "",
      "Revokes the sign-in the workspace, events, ai and call commands use at that Gateway and",
      "forgets it here. The Cloudflare login stays.",
    ].join("\n"),
  },
});
