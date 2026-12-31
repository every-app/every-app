import { EveryAppError } from "@/lib/errors";
import type { EveryAppCliManifest } from "@/lib/manifest";
import { thisCommand } from "@/lib/output/command";
import { confirmAtTerminal, confirmOrCancel, type Confirm } from "@/lib/output/prompt";
import { listed } from "@/lib/output/text";

/**
 * A sink's token can read details about every catalog in the account
 * (lib/cf/basin.ts says why), so the operator allows it before the deploy makes one. `--yes` doesn't. A redeploy that makes no token doesn't ask.
 */
export async function approvePipelines({
  manifest,
  needKey,
  accountName,
  interactive,
  confirm,
}: {
  manifest: EveryAppCliManifest;
  /** The pipelines this deploy would make a token for (`pipelinesNeedingToken`). */
  needKey: readonly string[];
  accountName: string | null;
  interactive: boolean;
  confirm?: Confirm;
}): Promise<void> {
  if (needKey.length === 0) return;

  if (!interactive) throw pipelinesNotAllowed(manifest.id, needKey, accountName);
  await confirmOrCancel(confirm ?? confirmAtTerminal, `Do you trust ${manifest.id} and want to allow this?`, {
    context: keyContext(manifest.id, needKey, accountName),
    cancelled: "Cancelled. Nothing was installed or deployed.",
  });
}

export function pipelinesNotAllowed(
  appId: string,
  needKey: readonly string[],
  accountName: string | null,
): EveryAppError {
  return new EveryAppError("CONFIRMATION_REQUIRED", keyContext(appId, needKey, accountName).join("\n"), {
    rerun: thisCommand(["--allow-account-wide-key"]),
    rerunNote: "only if you trust this app",
    authorize: true,
    data: { appId, pipelines: needKey },
  });
}

function keyContext(appId: string, needKey: readonly string[], accountName: string | null): string[] {
  return [
    `${appId} saves events with Cloudflare Pipelines (${listed(needKey)}) in ${accountName ?? "your Cloudflare account"}.`,
    "Cloudflare needs a key for that. The key can change only this app's own data.",
    "It can also read details about this account's other data catalogs, such as bucket, table and column names and row counts, but not the rows.",
    "Cloudflare keeps the key. The app never gets it.",
  ];
}
