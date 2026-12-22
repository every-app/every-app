import { EveryAppError } from "@/lib/errors";
import { requestedGatewayUrl } from "@/lib/gateway/connect";
import { loadEveryAppManifest } from "@/lib/manifest";
import { thisCommand } from "@/lib/output/command";
import { canPromptInTerminal, confirmAtTerminal, confirmOrCancel } from "@/lib/output/prompt";
import { runCommand } from "@/lib/output/run";
import { liveDone } from "../appGateway";
import type { AppDeployFlags } from "../flags";
import { deployApp } from "./deployApp";

/**
 * `everyapp deploy`: the app in this directory, built here. Setup, app tool
 * permissions, bundled providers and renames may need confirmation.
 * The first line says what is deployed where (`Deploying todo to example.com (Acme)`),
 * and the last that it is live, at its URL. A published release is
 * `everyapp install <source>` (commands/install), and packing one is
 * `everyapp release` (commands/release).
 */
export async function deploy(flags: AppDeployFlags & { "trusted-project"?: boolean }): Promise<void> {
  const cwd = process.cwd();
  // The manifest itself is executable TypeScript. Ask before importing it,
  // once per invocation even if runCommand retries after a Gateway update.
  let trusted = flags["trusted-project"];
  await runCommand(flags, async (out) => {
    if (!trusted) {
      const context = [
        `Project directory  ${JSON.stringify(cwd)}`,
        "Deploy runs project code on your machine, including config and build scripts.",
        "For a safer install, run this outside the project with a trusted CLI.",
        "  everyapp install <repository-url>",
      ];
      if (!canPromptInTerminal(flags.json ?? false)) {
        throw new EveryAppError(
          "CONFIRMATION_REQUIRED",
          ["Deploy stopped before running project code", ...context].join("\n"),
          {
            rerun: thisCommand(["--trusted-project"]),
            rerunNote: "only if you trust this project",
            authorize: true,
            data: { cwd },
          },
        );
      }
      await confirmOrCancel(confirmAtTerminal, "Do you trust this project and want to deploy it?", { context });
      trusted = true;
    }
    const result = await deployApp({
      cwd,
      manifest: await loadEveryAppManifest(cwd),
      gateway: requestedGatewayUrl(flags.gateway),
      accountId: flags["account-id"],
      out,
      json: flags.json,
      verbose: flags.verbose,
      allowDeleteDurableObjectData: flags["allow-delete-durable-object-data"],
      allowDeleteWorkflows: flags["allow-delete-workflows"],
      enableEmailRouting: flags["enable-email-routing"],
      replaceMx: flags["replace-mx"],
      waitForLive: !flags["no-wait"],
      registerProviders: flags["register-providers"],
      approveAppTools: flags["approve-app-tools"],
      allowAccountWideKey: flags["allow-account-wide-key"],
      yes: flags.yes,
      offerInstall: { yes: flags.yes },
    });
    // `app.live` said it to a person already (or that it goes live on its
    // first visit).
    out.emit({ type: "done", ...deployDone(result) });
  });
}

/**
 * `deploy`'s and `install`'s `done`, for a script: where the app is, the
 * routes its manifest opens to the internet (`publicRoutes`, empty when
 * none) and what is left to run (`next`).
 */
export function deployDone(result: Awaited<ReturnType<typeof deployApp>>): {
  data: Record<string, unknown>;
} {
  return {
    data: {
      ...liveDone(result),
      organization: result.organizationName,
      publicRoutes: result.publicRoutes,
      ...(result.next.length > 0 ? { next: result.next } : {}),
    },
  };
}
