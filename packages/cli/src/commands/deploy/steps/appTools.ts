import { createHash } from "node:crypto";
import { stripVTControlCharacters } from "node:util";
import { canonicalJson } from "@/lib/app/bundledProviders";
import { EveryAppError } from "@/lib/errors";
import type { EveryAppCliManifest } from "@/lib/manifest";
import { thisCommandWithout } from "@/lib/output/command";
import type { EventSink } from "@/lib/output/events";
import { formatFacts, type Fact } from "@/lib/output/table";
import { capitalize } from "@/lib/output/text";
import { proseWidth } from "@/lib/output/wrap";
import { confirmAtTerminal, confirmOrCancel, type Confirm } from "@/lib/output/prompt";

/** Use the same review for a dry run, an interactive prompt and an unattended deploy. */
export function appToolFacts(apps: EveryAppCliManifest["apps"]): Fact[] {
  return Object.entries(apps ?? {}).flatMap(([app, { tools, why }]) => {
    const facts = [{ label: "App", value: app }];
    for (const [risk, names] of Map.groupBy(Object.keys(tools), (name) => tools[name]!)) {
      facts.push({ label: capitalize(risk), value: names.join(", ") });
    }
    return [...facts, { label: "Why", value: why }];
  });
}

/** A release can change between review and install. Pin approval to what was shown. */
export async function approveAppTools({
  manifest: { id: appId, apps: appTools },
  gatewayUrl,
  out,
  interactive,
  approval,
  confirm,
}: {
  manifest: EveryAppCliManifest;
  gatewayUrl: string;
  out: EventSink;
  interactive: boolean;
  approval?: string;
  confirm?: Confirm;
}): Promise<void> {
  const facts = appToolFacts(appTools);
  if (facts.length === 0) return;

  const data = { gatewayUrl, appId, appTools };
  const digest = createHash("sha256").update(canonicalJson(data)).digest("hex");
  const context = [
    `App permissions for ${appId} on ${new URL(gatewayUrl).host}`,
    ...formatFacts(facts, proseWidth() - 2).map((line) => `  ${stripVTControlCharacters(line)}`),
  ];
  const message = context.join("\n");
  if (approval === digest) {
    out.emit({ type: "step", step: "app.tools", status: "ok", message, data });
    return;
  }
  if (!interactive || approval !== undefined) {
    throw new EveryAppError(
      "CONFIRMATION_REQUIRED",
      `${message}\nReview these permissions before continuing. --yes does not approve them.`,
      {
        rerun: `${thisCommandWithout("--approve-app-tools")} --approve-app-tools ${digest}`,
        authorize: true,
        data,
      },
    );
  }
  // The prompt and the permissions must travel together, even with stdout redirected.
  await confirmOrCancel(
    confirm ?? confirmAtTerminal,
    `Let ${appId} ask users for this access?`,
    { context, cancelled: "Cancelled. Nothing was installed or deployed." },
  );
  out.emit({ type: "step", step: "app.tools", status: "ok", data });
}
