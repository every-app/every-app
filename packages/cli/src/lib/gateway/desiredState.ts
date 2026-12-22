/**
 * Which app Workers the gateway should bind, read from its registry: apps
 * that are uploaded (`binding`), live (`active`) or switched off
 * (`disabled`, still bound so turning it on again is instant). `pending`
 * apps are never bound, since their Worker may not exist yet. A row is bound
 * only if its Worker is the one the naming rule gives it
 * (`every-<orgKey>-<appId>`; on a named Gateway `every-<name>--<orgKey>-<appId>`;
 * for a renamed app, one of the ids it had), so the registry can never point the gateway
 * at another Worker in the account, and only if
 * that Worker exists: a deploy moves a row to `binding` on the CLI's
 * word, and an `active` row outlives a Worker deleted by hand. Binding a
 * missing Worker fails the whole deploy of the gateway, so one stale row would
 * hold up every app.
 */
import { isRegistryWorkerName, type GatewayNames } from "@every-app/perimeter/manifest";
import type { D1Database } from "@/lib/cf/d1";
import type { CfRunner } from "@/lib/cf/runner";
import { getWorkerDeployment, listWorkers } from "@/lib/cf/workers";

const DESIRED_APPS = `SELECT apps.app_slug, apps.worker_name, apps.hostname, apps.status,
  organization_keys.org_key,
  (SELECT json_group_array(app_previous_ids.app_slug) FROM app_previous_ids
    WHERE app_previous_ids.app_row_id = apps.id) AS previous_ids,
  (SELECT json_group_array(app_previous_ids.hostname) FROM app_previous_ids
    WHERE app_previous_ids.app_row_id = apps.id
      AND app_previous_ids.retired_at IS NULL) AS previous_hostnames
FROM apps LEFT JOIN organization_keys
  ON organization_keys.organization_id = apps.organization_id
WHERE apps.status IN ('binding', 'active', 'disabled')
  AND apps.worker_name IS NOT NULL AND apps.hostname IS NOT NULL
ORDER BY apps.worker_name`;

interface BoundApp {
  appId: string;
  workerName: string;
  hostname: string;
  status: string;
  /**
   * A renamed app's previous hostnames while they are served
   * (docs/design/2026-11-app-rename.md): published beside its own.
   */
  previousHostnames: string[];
}

/** A JSON string[] column (`json_group_array`), or none. */
function stringList(value: unknown): string[] {
  if (typeof value !== "string") return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

export interface DesiredState {
  apps: BoundApp[];
  /** Sorted, unique. */
  appWorkers: string[];
  /** The bound apps' hostnames, their served previous ones included, sorted, unique. */
  appHosts: string[];
  /** Rows not bound because their Worker name breaks the naming rule. */
  skipped: Array<{ appId: string; workerName: string }>;
  /** Rows not bound because their Worker doesn't exist. */
  missing: Array<{ appId: string; workerName: string }>;
}

/**
 * Whether a Worker exists, from one listing of the account's Workers for a
 * whole deploy. A Worker the listing lacks is asked for by name before it
 * counts as missing, since the Gateway stops routing to a missing one: the
 * listing may be cut short, refused, or from just before its first deploy.
 */
export function workerExistence(
  cf: CfRunner,
): (workerName: string) => Promise<boolean> {
  const known = new Map<string, Promise<boolean>>();
  let listed: Promise<Set<string>> | undefined;
  const isListed = async (workerName: string) => {
    listed ??= listWorkers(cf).then(
      (workers) => new Set(workers.map((worker) => worker.name)),
      () => new Set(),
    );
    return (await listed).has(workerName);
  };
  return (workerName) => {
    let exists = known.get(workerName);
    if (!exists) {
      exists = isListed(workerName).then(
        async (found) => found || (await getWorkerDeployment(cf, workerName)) !== null,
      );
      known.set(workerName, exists);
    }
    return exists;
  };
}

const EXISTENCE_CHECKS_AT_ONCE = 4;

export async function readDesiredState(
  db: D1Database,
  workerExists: (workerName: string) => Promise<boolean>,
  /** The Gateway's names: its apps' Workers are named after it. */
  names: Pick<GatewayNames, "name">,
  progress?: (completed: number, total: number) => void,
): Promise<DesiredState> {
  const [rows = []] = await db.run([{ sql: DESIRED_APPS }]);
  const named: BoundApp[] = [];
  const skipped: DesiredState["skipped"] = [];
  for (const row of rows) {
    const app = {
      appId: String(row["app_slug"]),
      workerName: String(row["worker_name"]),
      hostname: String(row["hostname"]),
      status: String(row["status"]),
      previousHostnames: stringList(row["previous_hostnames"]),
    };
    // A renamed app keeps the Worker an id it had named.
    const valid = isRegistryWorkerName({
      appId: app.appId,
      workerName: app.workerName,
      orgKey: typeof row["org_key"] === "string" ? row["org_key"] : null,
      gatewayName: names.name,
      previousAppIds: stringList(row["previous_ids"]),
    });
    if (valid) named.push(app);
    else skipped.push({ appId: app.appId, workerName: app.workerName });
  }

  const exists: boolean[] = [];
  let completed = 0;
  if (named.length) progress?.(0, named.length);
  for (let i = 0; i < named.length; i += EXISTENCE_CHECKS_AT_ONCE) {
    const batch = named.slice(i, i + EXISTENCE_CHECKS_AT_ONCE);
    exists.push(...(await Promise.all(batch.map(async (app) => {
      const present = await workerExists(app.workerName);
      progress?.(++completed, named.length);
      return present;
    }))));
  }
  const apps = named.filter((_app, index) => exists[index]);
  const missing = named
    .filter((_app, index) => !exists[index])
    .map(({ appId, workerName }) => ({ appId, workerName }));

  const appWorkers = [...new Set(apps.map((app) => app.workerName))].sort();
  return {
    apps,
    appWorkers,
    appHosts: [
      ...new Set(
        apps.flatMap((app) => [app.hostname, ...app.previousHostnames].map((host) => host.toLowerCase())),
      ),
    ].sort(),
    skipped,
    missing,
  };
}
