/**
 * What the app commands that change the Gateway share (`deploy`,
 * `delete`): the Gateway release their rebind deploys, the rebind itself,
 * the registration from a manifest, and the wait for the app to go live.
 */
import { appBindingName, type GatewayNames } from "@every-app/perimeter/manifest";
import type { D1Database } from "@/lib/cf/d1";
import type { CfRunner } from "@/lib/cf/runner";
import { EveryAppError } from "@/lib/errors";
import { readInstall, type InstallRecord } from "@/lib/gateway/install";
import { liveGatewaySource } from "@/lib/gateway/liveRelease";
import { reconcileGateway } from "@/lib/gateway/reconcile";
import { register, type Deployer } from "@/lib/gateway/registry";
import type { CandidateRelease, GatewayRelease } from "@/lib/gateway/release";
import type { EveryAppCliManifest } from "@/lib/manifest";
import type { EventSink } from "@/lib/output/events";
import { CLI } from "@/lib/output/command";
import { cliVersion } from "@/lib/version";
import { LiveWaitVerb, waitForLive, type LiveWaitSeams } from "./deploy/steps/waitForLive";

/**
 * The rebind's seams (tests): how long it waits for the gateway's lease,
 * how it sleeps, and the release it deploys (default: the live Gateway's
 * own release, lib/gateway/liveRelease.ts).
 */
export interface ReconcileSeams {
  sleep?: (ms: number) => Promise<void>;
  leaseWaitMs?: number;
  openRelease?: () => Promise<GatewayRelease>;
  /** What that release is, without building it from a checkout. */
  source?: () => Promise<CandidateRelease>;
}

/**
 * The Gateway an app command's rebind deploys, unless a test says: the
 * release that is live, had again from its saved copy in the account's R2
 * or from where the install row says it came (lib/gateway/liveRelease.ts), so a deploy never changes the
 * Gateway's code on the way; one source for the downgrade guard and the
 * rebind, so a release is fetched once.
 */
export function gatewayFor(
  seams: ReconcileSeams | undefined,
  install: InstallRecord | null,
  out: EventSink,
  verbose?: boolean,
  /** The Gateway's account and names: its saved releases in R2 come first (lib/gateway/releaseStore.ts). */
  store?: { cf: CfRunner; names: GatewayNames },
): Required<Pick<ReconcileSeams, "openRelease" | "source">> {
  const gateway = liveGatewaySource({ install, store, out, verbose, cliVersion });
  return {
    openRelease: seams?.openRelease ?? gateway.open,
    source: seams?.source ?? gateway.describe,
  };
}

/** Register the app its manifest describes, one label below the Gateway's base. */
export function registerFromManifest(
  registry: D1Database,
  {
    manifest,
    install,
    names,
    deployer,
    accountName,
  }: {
    manifest: EveryAppCliManifest;
    install: Pick<InstallRecord, "appBaseDomain">;
    /** The Gateway's names: its apps' Worker names start with its app prefix. */
    names: GatewayNames;
    deployer: Deployer;
    /** Names the organization created when the gateway has none yet. */
    accountName: string | null;
  },
) {
  return register(registry, {
    appSlug: manifest.id,
    name: manifest.name ?? manifest.id,
    description: manifest.description ?? manifest.id,
    manifest,
    appBaseDomain: install.appBaseDomain,
    gatewayName: names.name,
    deployer,
    organizationName: accountName ?? "",
  });
}

/** What an app command that couldn't bind leaves in place. */
const KEPT: Readonly<Record<LiveWaitVerb, string>> = {
  [LiveWaitVerb.Deploy]: "This app's upload is kept; deploying again binds it and makes it live.",
};

/**
 * Reconcile the gateway when the install row says it doesn't bind this
 * app's Worker yet. Returns whether the Gateway was redeployed.
 */
export async function bindIfNeeded({
  cf,
  db,
  databaseId,
  names,
  out,
  accountId,
  appId,
  workerName,
  interactive,
  seams,
  verb,
}: {
  cf: CfRunner;
  db: D1Database;
  databaseId: string;
  /** The Gateway's names: which Worker the rebind redeploys. */
  names: GatewayNames;
  out: EventSink;
  accountId: string;
  appId: string;
  workerName: string;
  interactive: boolean;
  seams: ReconcileSeams & Required<Pick<ReconcileSeams, "openRelease">>;
  /** The command binding it, to say what's kept when the Gateway is busy. */
  verb: LiveWaitVerb;
}): Promise<boolean> {
  const install = await readInstall(db);
  if (install?.liveAppWorkers.includes(workerName)) return false;
  out.emit({
    type: "step",
    step: "app.bind",
    status: "start",
    message: `Binding ${appBindingName(workerName)} on the Gateway...`,
    data: { appId },
  });
  // The Gateway this run deploys is the live one (lib/gateway/liveRelease.ts):
  // binding an app never changes its code.
  try {
    const result = await reconcileGateway({
      cf,
      out,
      accountId,
      names,
      databaseId,
      interactive,
      cliVersion,
      force: true,
      ...seams,
    });
    if (!result.appWorkers.includes(workerName)) {
      throw new EveryAppError(
        "APP_NOT_BOUND",
        `The Gateway didn't bind ${appId} (${workerName})\n${KEPT[verb]}`,
        {
          retryable: true,
          rerun: `${CLI} status`,
          rerunNote: `then ${verb} again`,
          data: { appId, workerName },
        },
      );
    }
    out.emit({
      type: "step",
      step: "app.bind",
      status: "ok",
      message: `The Gateway binds ${appBindingName(workerName)} (Gateway version ${result.versionId ?? "unknown"}).`,
      data: { versionId: result.versionId, newHosts: result.newHosts },
    });
    return true;
  } catch (error) {
    if (error instanceof EveryAppError && error.code === "LEASE_HELD") {
      // Run again as typed (the rerun of a retryable error).
      throw new EveryAppError(
        "LEASE_HELD",
        `${error.message}\n${KEPT[verb]}`,
        { retryable: true, rerunNote: "once the other deploy finishes", data: error.data },
      );
    }
    throw error;
  }
}

/**
 * With `wait`, wait for the app to go live, and once it is say `message`
 * on `app.live`. Returns whether it is live.
 */
export async function awaitLive({
  wait,
  db,
  appRowId,
  appId,
  hostname,
  rebound,
  deployer,
  out,
  seams,
  message,
  verb,
}: {
  wait: boolean;
  db: D1Database;
  appRowId: string;
  appId: string;
  hostname: string;
  rebound?: boolean;
  deployer?: Deployer;
  out: EventSink;
  seams?: LiveWaitSeams;
  message: string;
  verb: LiveWaitVerb;
}): Promise<boolean> {
  if (!wait) return false;
  const { outcome, waited } = await waitForLive({ db, appRowId, appId, hostname, rebound, deployer, out, verb, ...seams });
  if (outcome !== "live") return false;
  out.emit({
    type: "step",
    step: "app.live",
    status: "ok",
    message,
    data: { hostname, url: `https://${hostname}`, ...(waited ? { waited } : {}) },
  });
  return true;
}

/** The `done` data of a deploy: where the app is, and whether it is live. */
export function liveDone(result: {
  liveUrl: string;
  workerName: string;
  versionId: string;
  live: boolean;
}) {
  return {
    url: result.liveUrl,
    workerName: result.workerName,
    versionId: result.versionId,
    live: result.live,
  };
}
