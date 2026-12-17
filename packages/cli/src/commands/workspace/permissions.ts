import { z } from "zod";
import { EveryAppError } from "@/lib/errors";
import { openGatewayApi } from "@/lib/gatewayApi";
import { formatRows, type ToolCommandFlags } from "@/lib/gatewayApi/command";
import { thisCommand } from "@/lib/output/command";
import { canPromptInTerminal, choose } from "@/lib/output/prompt";
import { commandLines, finish } from "@/lib/output/result";
import { runCommand } from "@/lib/output/run";
import { capitalize, plural, terminalValue } from "@/lib/output/text";

type Page = { app?: string; connectedApp?: string; after?: string };
type Flags = ToolCommandFlags & { for?: string; after?: string };

const appRows = z.array(z.object({
  app: z.string(), name: z.string(), connections: z.number().optional(), permissions: z.number(),
}));
const grants = z.array(z.object({ id: z.string(), title: z.string(), risk: z.enum(["read", "write"]) }));

function command(flags: Flags, ...args: string[]) {
  if (flags.gateway) args.push("--gateway", flags.gateway);
  if (flags["account-id"]) args.push("--account-id", flags["account-id"]);
  return thisCommand([], { argv: ["workspace", ...args] });
}

type Entry = z.infer<typeof appRows>[number] | z.infer<typeof grants>[number];

function pageBlocks(flags: Flags, page: Page, entries: Entry[], after: string | null) {
  const table = entries.map((row) => "risk" in row
    ? { Access: capitalize(row.risk), Permission: row.title, ID: row.id }
    : { App: row.name, ID: row.app, ...(row.connections !== undefined && { "Apps with access": row.connections }), Permissions: row.permissions });
  const blocks = [[formatRows(table)]];
  const path = page.app ? [page.app] : [];
  if (page.connectedApp) path.push("--for", page.connectedApp);
  if (after) blocks.push(commandLines("More", [command(flags, "app-permissions", ...path, "--after", after)]));
  const first = entries[0]!;
  if ("app" in first) {
    const next = page.app ? [page.app, "--for", first.app] : [first.app];
    blocks.push(commandLines("Open", [command(flags, "app-permissions", ...next)]));
  }
  return blocks;
}

function heading({ app, connectedApp }: Page, names: Map<string, string>) {
  if (!app) return "App permissions";
  const owner = names.get(app) ?? app;
  return connectedApp ? `${owner} · Permissions for ${names.get(connectedApp) ?? connectedApp}` : `${owner} · Apps with access`;
}

/** Browsing never revokes anything. Selecting a permission prints its separate revoke command. */
export const appPermissions = (flags: Flags, app?: string) =>
  runCommand(flags, async (out) => {
    if (flags.for && !app) throw new EveryAppError("INVALID_VALUE", "Name the app that owns the permissions before using --for.");
    const api = await openGatewayApi({ flags, out });
    const tool = "everyapp_my_app_permissions";
    const history: Page[] = [];
    const names = new Map<string, string>();
    let page: Page = { app, connectedApp: flags.for, after: flags.after };

    for (;;) {
      const answer = await api.call(tool, page);
      const data = { gateway: api.gateway, tool, ...answer };
      const title = terminalValue(heading(page, names));
      if (flags.json) return finish(out, { headline: title, data });

      const after = z.string().nullable().parse(answer["nextAfter"]);
      const entries = page.connectedApp ? grants.parse(answer["grants"]) : appRows.parse(answer["apps"]);
      if (!entries.length) {
        return finish(out, { headline: page.app || page.after ? "No matching permissions" : "No app permissions granted", data });
      }

      if (!canPromptInTerminal(false)) {
        return finish(out, { headline: title, blocks: pageBlocks(flags, page, entries, after), data });
      }

      const choices = entries.map((row) => {
        if ("risk" in row) return { label: terminalValue(row.title), hint: capitalize(row.risk), value: row };
        const hint = row.connections === undefined
          ? plural(row.permissions, "permission")
          : plural(row.connections, "app") + " with access";
        names.set(row.app, row.name);
        const label = row.name.toLowerCase() === row.app ? row.name : `${row.name} (${row.app})`;
        return { label: terminalValue(label), hint, value: row };
      });
      const selected = await choose<Entry | "more" | "back" | "done">(title, [
        ...choices,
        ...(after ? [{ label: "More…", value: "more" as const }] : []),
        ...(history.length ? [{ label: "Back", value: "back" as const }] : []),
        { label: "Done", value: "done" },
      ]);
      if (selected === "done") return finish(out, { headline: "Closed app permissions", data });
      if (selected === "back") {
        page = history.pop()!;
        continue;
      }
      if (selected !== "more" && "id" in selected) {
        return finish(out, {
          headline: `${terminalValue(selected.title)} · ${capitalize(selected.risk)}`,
          blocks: [commandLines("Revoke", [command(flags, "app-permission", "revoke", selected.id)])],
          data,
        });
      }
      history.push(page);
      if (selected === "more") page = { ...page, after: after! };
      else if (page.app) page = { app: page.app, connectedApp: selected.app };
      else page = { app: selected.app };
    }
  });
