import { type GatewayNames } from "@every-app/perimeter/manifest";
import { accessApplicationNames } from "./applications";
import { accessStateOf } from "./settings";
import { applicationUpdateBody, listAccessApplications, updateAccessApplication, type AccessApplication } from "@/lib/cf/access";
import type { CfRunner } from "@/lib/cf/runner";
import { listWorkerSecrets } from "@/lib/cf/secrets";
import { APP_ROUTE_CHECK_PATH } from "@/lib/domains/certWait";
import { appWildcardName } from "@/lib/domains/wildcard";
import { EveryAppError } from "@/lib/errors";
import { isInterrupted, onInterrupt } from "@/lib/interrupt";
import { during, type EventSink } from "@/lib/output/events";
import { thisCommand } from "@/lib/output/command";

/**
 * A sign-in page proves nothing about which Worker would answer. Allow just
 * the version check on one unused, migration-specific host. Its double
 * hyphen is reserved by registration. The migration ID survives a killed CLI
 * so the same retry can find and remove its destination before switching.
 */
export async function withMigrationProbe(
  cf: CfRunner,
  names: GatewayNames,
  base: string,
  host: string,
  out: EventSink,
  check: (accessPending: boolean) => Promise<void>,
): Promise<void> {
  if (!accessStateOf(await listWorkerSecrets(cf, names.worker)).on) return check(false);
  const wildcard = appWildcardName(base);
  const expected = accessApplicationNames(names).apps;
  const invalid = () => new EveryAppError(
    "APP_ROUTE_UNVERIFIED",
    `Could not safely configure the Gateway check at ${host}`,
    { fix: `check the Access application "${expected}" covering ${wildcard} and its destinations`, rerun: thisCommand() },
  );
  const destination = {
    type: "public", uri: host,
    overrides: [{ path_pattern: APP_ROUTE_CHECK_PATH, behavior: "public" }],
  };
  // PUT replaces the application. Re-read it on cleanup, retaining unrelated
  // edits and refusing to rewrite inline policies or foreign destinations.
  async function read() {
    const apps = await listAccessApplications(cf);
    const uri = (value?: string | null) => value?.toLowerCase().replace(/\/+$/, "");
    const matches = apps.filter((app) => app.type === "self_hosted" &&
      app.destinations?.some((d) => uri(d.uri) === wildcard));
    const app = matches[0];
    if (matches.length !== 1 || !app || app.name !== expected ||
      !app.policies?.length || app.policies.some((p) => !p.reusable)) throw invalid();
    for (const other of apps) {
      for (const d of other.destinations ?? []) {
        const name = uri(d.uri);
        if (name?.split("/")[0] !== host) continue;
        if (other.id !== app.id || name !== host || d.type !== "public" ||
          d.overrides?.length !== 1 || d.overrides[0]?.path_pattern !== APP_ROUTE_CHECK_PATH ||
          d.overrides[0].behavior !== "public") throw invalid();
      }
    }
    const all = app.destinations ?? [];
    const remaining = all.filter((d) => uri(d.uri) !== host);
    return { app, remaining, present: remaining.length !== all.length };
  }
  const set = async (app: AccessApplication, destinations: AccessApplication["destinations"]) =>
    updateAccessApplication(cf, app.id, { ...applicationUpdateBody(app, {}), destinations });
  const original = await read();
  const cleanup = async () => {
    const current = await read();
    if (current.app.id !== original.app.id) throw invalid();
    if (current.present) {
      const restored = await set(current.app, current.remaining);
      if (restored.destinations?.some((d) => d.uri === host)) throw invalid();
    }
  };
  const forget = onInterrupt({ async: cleanup });
  try {
    if (!original.present) await set(original.app, [...original.remaining, destination]);
    await check(true);
  } finally {
    if (!isInterrupted()) {
      try {
        await during(out, "gateway.restore", "Restoring access rules", cleanup);
      } finally {
        forget();
      }
    }
  }
}
