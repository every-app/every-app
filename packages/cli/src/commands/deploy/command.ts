import { buildCommand } from "@stricli/core";
import { CLI } from "@/lib/output/command";
import { accountFlag, appTakeoverFlags, gatewayFlag, jsonFlag, verboseFlag } from "../flags";

export const deployCommand = buildCommand({
  loader: async () => {
    const { deploy } = await import(".");
    return deploy;
  },
  parameters: {
    positional: { kind: "tuple", parameters: [] },
    flags: {
      gateway: gatewayFlag,
      "account-id": accountFlag,
      ...appTakeoverFlags,
      "trusted-project": {
        kind: "boolean",
        brief: "Allow this project's config and build scripts to run locally for this deploy (--yes doesn't)",
        optional: true,
      },
      "no-wait": {
        kind: "boolean",
        brief:
          "Don't wait for the app to go live; the Gateway makes it live within a minute, or on its first visit",
        optional: true,
      },
      yes: {
        kind: "boolean",
        brief:
          "With no Gateway yet, install one at apps.<zone> without asking, and rename the app previousIds names without asking (never Cloudflare's own questions, or replacing a Worker changed outside everyapp)",
        optional: true,
      },
      json: jsonFlag,
      verbose: verboseFlag,
    },
    aliases: { y: "yes" },
  },
  docs: {
    brief: "Deploy the app in this directory",
    fullDescription: [
      "Deploy runs project code on this machine. Confirm you trust the project each time,",
      "or pass --trusted-project for a trusted checkout in CI or with --json.",
      "For someone else's app, run this outside the project to install its published release.",
      "  everyapp install <repository-url>",
      "",
      "Deploys the app in this directory as a private Cloudflare Worker defined by cloudflare.config.ts,",
      "with cf and your Cloudflare login (or CLOUDFLARE_API_TOKEN), in the Gateway's account:",
      "  1. Registers the app in the Gateway's database, which names its Worker, resources and hostname",
      "  2. Creates or links the D1 databases and KV namespaces in everyapp.config.ts",
      "  3. Installs dependencies and builds (cf build, or the manifest's build command), then checks",
      "     the built Worker against the app policy and the drizzle migrations against the schema",
      "  4. Bookmarks the production D1 database, then applies its migrations",
      "  5. Uploads the Worker with its secrets, its helper Workers, its Workflows and the Email",
      "     Routing rules for its inbound addresses (turning routing on for a domain asks first)",
      "  6. Binds a new app on the Gateway, then waits for the app's hostname to go live",
      "",
      "No Gateway in any account the login sees, and none named? At a terminal it offers to install one at",
      `apps.<zone> (what ${CLI} setup does), then deploys; otherwise it stops with action_required`,
      "install_gateway and the setup command to run.",
      "",
      "A rename: change id in everyapp.config.ts and list the old one under previousIds. When the new id",
      "isn't registered and a previous one is, the deploy shows what moves (the id and hostname; the",
      "Worker, its data and the Gateway's state stay) and asks first (--yes for CI); the old hostname",
      "keeps working. When no app has or had any of the previous ids, there is nothing to rename and the",
      "app is deployed as a new one.",
      "",
      "Install and build output goes to a log file. Safe to run again.",
      "",
      `To package this app for others, run ${CLI} release.`,
    ].join("\n"),
  },
});
