/**
 * Deploying the gateway, shared by `everyapp setup` (install, upgrade,
 * repair; ./source.ts picks the release) and the rebind of `deploy` and
 * `delete`, which deploys the live release again (./liveRelease.ts) and
 * so never changes the Gateway's code.
 *
 * Under the `gateway` deploy lease, in this order:
 *
 *   1. warn when the release is older than the live one, which the install
 *      row names (GATEWAY_DOWNGRADE);
 *   2. a new install's row (or one whose first upload never finished),
 *      with nothing live yet, so a run that stops before its first upload
 *      resumes from it without --domain;
 *   3. unless this is a reconcile with the release that is live, check what
 *      could stop the upload: the release patches into a valid Build
 *      Output, and the Worker serves a version everyapp recorded (cf's
 *      strict mode) or a person agrees to replace it. A Worker that holds
 *      the row's own hostname as a Custom Domain while the row records no
 *      version is this install's own upload, from a run that stopped
 *      after it (a workers.dev subdomain to register): replaced without
 *      asking. A database migrated under old code that keeps serving is
 *      what a failed upgrade must not leave behind;
 *   4. (likewise) migrate the gateway's D1 — bookmark, then
 *      `cf d1 migrations apply` — so a failed migration leaves the gateway
 *      that is serving untouched;
 *   5. read which app Workers the registry says to bind, and their hosts;
 *   6. patch a private copy of the release's Build Output with them and
 *      this install's ids, its own host (a Workers Custom Domain) and the
 *      apps' wildcard route, validated with cf's schema;
 *   7. before the database changes, check the Gateway host and ensure
 *      the apps' wildcard record. Only an explicit update can change an
 *      existing Gateway from individual addresses to the wildcard;
 *   8. save the release in the account's R2 (./releaseStore.ts), unless it
 *      came from there: before the upload, so the release the install row
 *      names is there however the upload ends. A save that fails is a
 *      warning, and the deploy goes on;
 *   9. `cf deploy --prebuilt` (twice for the one-time switch): with the secrets file on a first
 *      upload (no Worker yet, or none the row recorded), and the install
 *      row recorded as soon as the upload is known
 *      (on the way out of a Ctrl+C too), with the public half of any
 *      identity key pair the upload sets. The hostnames are recorded only
 *      once cf has published them: when it stops after the upload, only
 *      the version is (record()). An app that registers meanwhile is bound
 *      by its own deploy's rebind, which waits for this lease;
 *  10. remove the saved releases beyond the live one and the last two.
 *
 * During the switch only, stage the route alongside the existing domains,
 * verify the staged Worker version over HTTPS, then remove the individual
 * domains. A new install waits for certificates once the lease is free.
 */
import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DEFAULT_GATEWAY_NAMES, type GatewayNames } from "@every-app/perimeter/manifest";
import { withMigrationProbe } from "@/lib/access/migrationProbe";
import type { D1Database } from "@/lib/cf/d1";
import { assertReplaceable, cfDeploy } from "@/lib/cf/deploy";
import { CfError } from "@/lib/cf/errors";
import { privateTempDir } from "@/lib/cf/privateDir";
import type { CfRunner } from "@/lib/cf/runner";
import { getWorkerDeployment, workerCustomDomains } from "@/lib/cf/workers";
import { verifyAppRoute } from "@/lib/domains/certWait";
import { publishedAppHosts } from "@/lib/domains/hostnames";
import { dnsRecordsAt } from "@/lib/domains/records";
import { preflightDomains } from "@/lib/domains/preflight";
import {
  appWildcardName,
  ensureAppWildcard,
  isAppWildcardRecord,
  wildcardBlockedError,
} from "@/lib/domains/wildcard";
import { afterMigration, EveryAppError, type Rollback } from "@/lib/errors";
import type { Confirm } from "@/lib/output/prompt";
import {
  migrateRemoteD1,
  migrationEventData,
  restorePointNote,
} from "@/lib/migrations/remote";
import { GATEWAY_RESTORE_TARGET } from "./restorePoints";
import { CLI, thisCommand } from "@/lib/output/command";
import type { EventSink } from "@/lib/output/events";
import { plural } from "@/lib/output/text";
import {
  readDesiredState,
  workerExistence,
  type DesiredState,
} from "./desiredState";
import { appAddressUpdateRequired, needsAppAddressUpdate, readInstall, writeInstall, type InstallRecord } from "./install";
import { acquireGatewayLease, LeasePurpose, type Lease } from "./lease";
import { patchGatewayBuildOutput } from "./patchBuildOutput";
import {
  compareReleaseOrder,
  describeOrigin,
  isPublishedRelease,
  type CandidateRelease,
  type GatewayRelease,
} from "./release";
import { pruneSavedReleases, saveRelease } from "./releaseStore";
import { removeLeftoverActivationQueue, type GatewayResources } from "./resources";
import { newGatewaySecrets, type DeploymentMode } from "./secretsFile";

type ApplyReason = "deploy" | "upgrade" | "reconcile";

/** How the install row says the gateway is published: its Custom Domains, and whether the apps share the wildcard. */
type Publication = Pick<InstallRecord, "liveDomains" | "appWildcard" | "wildcardMigration">;

/** What the install row recorded before this run: its publication, and whether an upload ever was. */
type Recorded = Publication & Pick<InstallRecord, "liveVersionId">;

export interface ApplyGatewayOptions {
  cf: CfRunner;
  out: EventSink;
  reason: ApplyReason;
  release: GatewayRelease;
  accountId: string;
  /** The Gateway's names (its Worker above all); the default's when absent. */
  names?: GatewayNames;
  gatewayHost: string;
  zone: { id: string; name: string };
  /** Where app hosts live; the gateway host. */
  appBaseDomain: string;
  resources: GatewayResources;
  db: D1Database;
  /** Apply setup choices that must be in place before the first upload. */
  afterMigrations?: (db: D1Database) => Promise<void>;
  /** Publish new hostnames over the DNS records that answer them (--force-dns). */
  forceDns?: boolean;
  /**
   * Hostnames the caller checked already (lib/domains/preflight.ts), before
   * it said anything was starting: setup's own host.
   */
  checkedDomains?: readonly string[];
  /** Replace a live Gateway that is newer than this release (--downgrade). */
  allowDowngrade?: boolean;
  /** Setup's pre-build checkout state, which the built bundle does not carry. */
  checkoutGuard?: { source: CandidateRelease; allowUnmerged?: boolean };
  /** A person at a terminal answers cf's own prompts. */
  interactive: boolean;
  /** Asks that person before replacing a version everyapp didn't record (tests). */
  confirm?: Confirm;
  /**
   * The release as that question names it, when the caller knows more than
   * its version: setup's `releaseName` ("commit 6236fee4" for a checkout).
   */
  releaseName?: string;
  cliVersion: string;
  /** Gateway settings sent with the upload (tests; `everyapp secret set` changes the live Worker instead). */
  stagedSecrets?: Record<string, string>;
  /**
   * GATEWAY_DEPLOYMENT_MODE for a Worker's first upload (default
   * `self_hosted`) when the install row records none; later uploads keep
   * the one it has.
   */
  deploymentMode?: DeploymentMode;
  /** The gateway lease the caller holds (a reconcile picks its release under it). */
  heldLease?: Lease;
  migrationProbe?: Parameters<typeof verifyAppRoute>[4];
  sleep?: (ms: number) => Promise<void>;
  /** How long to wait for another deploy's lease. */
  leaseWaitMs?: number;
}

export interface ApplyGatewayResult {
  versionId: string | null;
  firstDeploy: boolean;
  appWorkers: string[];
  /** The Gateway Worker's Custom Domains now: its own host, and no app's once they share the wildcard. */
  domains: string[];
  /** Hostnames this run published for the first time: they wait for certificates. */
  newHosts: string[];
  /** This run gave the apps their wildcard address: a new Gateway waits until it answers. */
  newWildcard: boolean;
}

/** The Worker this deploy uploads: the Gateway's own (the default's unless named). */
const gatewayWorker = (options: Pick<ApplyGatewayOptions, "names">): string =>
  (options.names ?? DEFAULT_GATEWAY_NAMES).worker;

/** The lease purpose of each reason the Gateway is deployed. */
const GATEWAY_LEASE_PURPOSES: Readonly<Record<ApplyReason, LeasePurpose>> = {
  deploy: LeasePurpose.GatewayDeploy,
  upgrade: LeasePurpose.GatewayUpgrade,
  reconcile: LeasePurpose.GatewayReconcile,
};

/** What the guard knows of a release this run opened. */
export function candidate(release: GatewayRelease): CandidateRelease {
  return {
    ...release.source,
    version: release.manifest.version,
    sha256: release.manifest.sha256,
  };
}

/**
 * Whether a release is the one the install row says is live: the same
 * bytes, or a build of the same sources. Builds aren't reproducible (two
 * builds of one tree name their client chunks differently), so another
 * machine at the same commit builds another SHA-256 of the same Gateway.
 */
export function isLiveRelease(
  release: GatewayRelease,
  install: InstallRecord,
): boolean {
  if (install.liveVersionId === null) return false;
  return (
    release.manifest.sha256 === install.releaseSha256 ||
    (release.source.treeSha256 !== null &&
      release.source.treeSha256 === install.sourceTreeSha256)
  );
}

/**
 * Whether a Gateway (this checkout's, or a release's) is older than the
 * one the install row says is live: not the same release or the same sources, and earlier in
 * the history (`compareReleaseOrder`: its newest migration, then when its
 * sources were last committed).
 */
export function olderThanInstalled(
  release: CandidateRelease,
  install: InstallRecord,
): boolean {
  if (release.sha256 && release.sha256 === install.releaseSha256) return false;
  if (release.treeSha256 && release.treeSha256 === install.sourceTreeSha256) {
    return false;
  }
  return compareReleaseOrder(release.order, install.releaseOrder) < 0;
}

/**
 * A release older than the live one. A rebind (`reconcile`) never changes
 * the Gateway's code, so one that waited for the lease while an upgrade
 * went live is refused (GATEWAY_UPDATED; run it again and it takes the new
 * release). `setup` and `update` refuse it too (GATEWAY_DOWNGRADE), unless
 * told to with --downgrade: then they deploy it, saying so. A rollback is
 * that deploy of the older release, and `db restore` for its database.
 */
export function checkDowngrade(
  out: EventSink,
  reason: ApplyReason,
  release: CandidateRelease,
  install: InstallRecord,
  allowDowngrade = false,
): void {
  if (!olderThanInstalled(release, install)) return;
  if (reason === "reconcile") {
    throw new EveryAppError(
      "GATEWAY_UPDATED",
      `The Gateway was updated to ${install.releaseVersion} while this waited\nNothing changed; run it again to deploy against the Gateway that is live now.`,
      { retryable: true, data: { live: install.releaseVersion, candidate: release.version } },
    );
  }
  const checkout = release.origin.kind === "checkout";
  const what = checkout ? "This checkout's Gateway" : `The Gateway from ${describeOrigin(release.origin)}`;
  const live = release.version === install.releaseVersion ? "" : ` (${install.releaseVersion})`;
  const headline = `${what} (${release.version}) is older than the live one${live}`;
  const forward = `${checkout ? "git pull" : "update everyapp"}, then update the Gateway again`;
  // The older Gateway knows fewer migrations than the database has.
  const schemaAhead = release.order.schema < install.releaseOrder.schema;
  const data = { live: install.releaseVersion, candidate: release.version, schemaAhead };
  if (!allowDowngrade) {
    throw new EveryAppError(
      "GATEWAY_DOWNGRADE",
      [
        headline,
        "Nothing changed. Deploying it puts the older code back and leaves the database as it is.",
        schemaAhead
          ? `The database has migrations this older Gateway doesn't know. They stay, so the older code must run on them; ${CLI} db restore --gateway puts the database back to before its last migrating update, and loses what was written since.`
          : "Its database has no migration this older Gateway doesn't know.",
      ].join("\n"),
      {
        fix: `to go forward instead: ${forward}`,
        rerun: thisCommand(["--downgrade"]),
        authorize: true,
        data,
      },
    );
  }
  out.emit({
    type: "warning",
    code: "GATEWAY_DOWNGRADE",
    message: `${headline}\nDeploying it for --downgrade${schemaAhead ? "; the database keeps the migrations it doesn't know" : ""}. To go forward again, ${forward}.`,
    data,
  });
}

/**
 * A live Gateway replaced from a checkout takes whatever the checkout holds,
 * and a migration it applies can't be taken back. So the checkout must be
 * what its main branch holds: no uncommitted change to the Gateway's
 * sources (CHECKOUT_UNCOMMITTED), and HEAD on the remote's main branch
 * (CHECKOUT_UNMERGED), unless told otherwise with --unmerged. A first
 * install replaces nothing and is never refused.
 */
export function checkCheckout(release: CandidateRelease, allowUnmerged = false): void {
  const state = release.checkout;
  if (allowUnmerged || release.origin.kind !== "checkout" || !state) return;
  const next = {
    rerun: thisCommand(["--unmerged"]),
    authorize: true,
    data: { commit: state.hash, uncommitted: state.uncommitted, notOn: state.notOn },
  };
  const why =
    "Nothing changed. An update deploys this checkout's Gateway as it is on disk, and a migration it applies to the live database can't be taken back.";
  if (state.uncommitted) {
    throw new EveryAppError(
      "CHECKOUT_UNCOMMITTED",
      `This checkout's Gateway has changes git hasn't committed\n${why}`,
      { fix: "commit or stash them (git status shows which files)", ...next },
    );
  }
  if (state.notOn) {
    throw new EveryAppError(
      "CHECKOUT_UNMERGED",
      `This checkout is at ${state.hash}, which isn't on ${state.notOn}\n${why}`,
      {
        fix: "switch to the main branch and git pull, or merge this commit there first",
        ...next,
      },
    );
  }
}

/**
 * Check the Gateway's own host before it is first published (DNS records
 * that answer it, who may hold it), unless the install already serves it
 * or the caller checked.
 */
async function checkGatewayHost(options: ApplyGatewayOptions, liveDomains: readonly string[]): Promise<void> {
  const { gatewayHost } = options;
  if (liveDomains.includes(gatewayHost) || options.checkedDomains?.includes(gatewayHost)) return;
  await preflightDomains({
    cf: options.cf,
    names: options.names ?? DEFAULT_GATEWAY_NAMES,
    out: options.out,
    step: "gateway.domains",
    zone: options.zone,
    domains: [gatewayHost],
    forceDns: options.forceDns,
    cfAsks: options.interactive && options.out.verbose,
  });
}

/** A missing record can be restored, but an update never proceeds on a conflict. */
async function ensureAddressing(
  options: ApplyGatewayOptions,
  install: InstallRecord | null,
  probeHost?: string,
): Promise<void> {
  const { cf, out, zone, appBaseDomain: base, forceDns } = options;
  const step = "gateway.domains";
  let result: Awaited<ReturnType<typeof ensureAppWildcard>>;
  try {
    if (probeHost && (await dnsRecordsAt(cf, zone.id, probeHost)).length > 0) {
      throw new EveryAppError("DNS_NAME_TAKEN", `${probeHost} has its own DNS record`, {
        fix: "move that record before testing the shared address", rerun: thisCommand(),
      });
    }
    result = await ensureAppWildcard({
      cf, zone, base, forceDns, out, step,
      ownHosts: install?.liveDomains,
      checkConflicts: probeHost !== undefined,
    });
  } catch (error) {
    // A rebind on an already migrated Gateway needs no DNS permissions.
    if (
      install?.appWildcard && options.reason === "reconcile" &&
      error instanceof EveryAppError && error.code === "DNS_UNREADABLE" && !error.data?.["missing"]
    ) return;
    if (error instanceof CfError && error.kind === "auth") {
      throw new EveryAppError("DNS_UNREADABLE", `Can't check the shared address in ${zone.name}`, {
        fix: "give the API token Zone → DNS → Edit", rerun: thisCommand(), authorize: false,
      });
    }
    if (error instanceof CfError) {
      throw new EveryAppError("APP_DNS_FAILED", `Cloudflare could not set up ${appWildcardName(base)}\n${error.message}`, {
        fix: `check DNS in ${zone.name} and resolve the Cloudflare error above`, rerun: thisCommand(),
      });
    }
    throw error;
  }
  if (result.blocked) throw wildcardBlockedError(result.blocked);
  if (install?.appWildcard && result.created) {
    out.emit({
      type: "warning",
      code: "WILDCARD_RESTORED",
      step,
      message: `Put back the apps' DNS record, ${appWildcardName(base)}`,
    });
  }
}

function warnOutsideBase(options: ApplyGatewayOptions, appHosts: readonly string[]): void {
  const { appBaseDomain, out } = options;
  const published = publishedAppHosts(appHosts, appBaseDomain);
  const stray = appHosts.filter((host) => !published.includes(host));
  if (stray.length > 0) {
    out.emit({
      type: "warning",
      code: "APP_HOST_OUTSIDE_BASE",
      message: `Skipping ${stray.join(", ")}: ${stray.length === 1 ? "it isn't" : "they aren't"} under ${appBaseDomain}\nApps live one level below the Gateway's domain (<name>.${appBaseDomain}).`,
      data: { hosts: stray },
    });
  }
}

export async function applyGateway(
  options: ApplyGatewayOptions,
): Promise<ApplyGatewayResult> {
  const { cf, reason, release, db } = options;
  const ownLease = options.heldLease
    ? null
    : await acquireGatewayLease(options, GATEWAY_LEASE_PURPOSES[reason]);
  const lease = options.heldLease ?? ownLease!;
  // Once the database is migrated, a failure says how to put it back.
  let rollback: Rollback | null = null;
  try {
    // Only now is the install record the last deploy's for sure: another
    // upgrade may have finished while this one waited for the lease.
    const install = await readInstall(db);
    const moving = install && needsAppAddressUpdate(install);
    if (moving && reason !== "upgrade") throw appAddressUpdateRequired(install);
    if (install?.liveVersionId) {
      checkDowngrade(options.out, reason, candidate(release), install, options.allowDowngrade);
      if (options.checkoutGuard) checkCheckout(options.checkoutGuard.source, options.checkoutGuard.allowUnmerged);
    }
    // A Worker holding the row's hostname while the row names no version:
    // this install's own upload, from a run that stopped after it. Skipping
    // assertReplaceable's question isn't a silent takeover: one edited in
    // the dashboard since the stop is still cf's strict mode's to refuse
    // (unattended: strict_conflict → rerun_interactive; at a terminal cf
    // asks), after a migration that is a no-op on an install that never
    // finished.
    const ownUpload =
      install !== null &&
      install.liveVersionId === null &&
      (await workerCustomDomains(cf, gatewayWorker(options))).includes(
        install.gatewayHost.toLowerCase(),
      );
    if (!install || install.liveVersionId === null) {
      // A new install is recorded before anything can stop it, so a run
      // that does (a DNS record in the way, no workers.dev subdomain yet)
      // resumes from the row, without --domain. Nothing is live yet, so a
      // run that never got further may still change where it goes.
      await writeInstall(
        db,
        installRecord(options, {
          liveVersionId: null,
          liveDomains: [],
          appWildcard: false,
          liveAppWorkers: [],
          jwtPublicKey: null,
          deploymentMode: null,
        }),
      );
    }
    const recorded: Recorded = {
      liveDomains: install?.liveDomains ?? [],
      appWildcard: install?.appWildcard ?? false,
      liveVersionId: install?.liveVersionId ?? null,
    };
    // Before the database changes: what could refuse this Gateway its addresses.
    await checkGatewayHost(options, recorded.liveDomains);
    let probeHost: string | undefined;
    if (moving) {
      // Scope the Access destination and the final upload to this migration.
      const id = install.wildcardMigration ?? randomBytes(16).toString("hex");
      probeHost = `everyapp-check--${id}.${options.appBaseDomain}`;
      recorded.wildcardMigration = id;
      // A stale install row must never make us recreate a domain someone
      // moved, or omit one cf would silently drop during staging.
      const attached = await workerCustomDomains(cf, gatewayWorker(options));
      const changed = attached.sort().join("\n") !== [...recorded.liveDomains].sort().join("\n");
      if (changed) {
        // cf replaces all domains in one operation. If that succeeded but
        // its D1 write was lost, verify the exact final upload before
        // repairing the row. Never recreate old domains or adopt other drift.
        const current = await getWorkerDeployment(cf, gatewayWorker(options));
        if (!install.wildcardMigration || attached.length !== 1 || attached[0] !== options.gatewayHost ||
          !recorded.liveDomains.includes(options.gatewayHost) || !current?.versionId ||
          !current.message?.endsWith(cutoverMarker(id)) ||
          !(await dnsRecordsAt(cf, options.zone.id, appWildcardName(options.appBaseDomain))).some(isAppWildcardRecord)) {
          throw new EveryAppError(
            "APP_DOMAINS_CHANGED",
            `The addresses on ${gatewayWorker(options)} differ from this Gateway's last deployment`,
            {
              fix: `check its Custom Domains in Cloudflare and restore the recorded list (${recorded.liveDomains.join(", ")})`,
              rerun: thisCommand(),
              data: { attached, recorded: recorded.liveDomains },
            },
          );
        }
        await ensureAddressing(options, install, probeHost);
        await lease.check();
        await checkSharedRoute(options, probeHost, current.versionId);
        await lease.check();
        recorded.liveDomains = attached;
        recorded.appWildcard = true;
        recorded.liveVersionId = current.versionId;
        delete recorded.wildcardMigration;
        await writeInstall(db, { ...install, ...recorded });
        probeHost = undefined;
      }
    }
    if (!moving || probeHost) await ensureAddressing(options, install, probeHost);
    const workerExists = workerExistence(cf);
    // A reconcile with the release that is live only rebinds; any other
    // deploy brings the database up to this release first.
    const sameRelease = install !== null && isLiveRelease(release, install);
    if (reason !== "reconcile" || !sameRelease) {
      // Before migrating: the registry's newest columns may not exist yet,
      // so no app is bound in this check.
      await withPatchedRelease(
        options,
        { appWorkers: [], domains: [options.gatewayHost] },
        async () => undefined,
      );
      if (ownUpload) {
        options.out.emit({
          type: "step",
          step: "gateway.resume",
          status: "ok",
          message: `Replacing the Gateway an earlier run uploaded at ${install.gatewayHost}\nThat run stopped before it could finish; nothing uses that upload yet.`,
          data: { gatewayHost: install.gatewayHost },
        });
      } else {
        await assertReplaceable({
          cf,
          workerName: gatewayWorker(options),
          shownAs: "the Gateway",
          recordedVersionIds: [recorded.liveVersionId],
          interactive: options.interactive,
          confirm: options.confirm,
          // Who changed it says when it is an upgrade that stopped before
          // recording itself ("deployed “everyapp 0.4.0 gateway 0.4.0
          // (upgrade)”"), so a newer release isn't replaced unknowingly.
          change: { question: `Replace it with ${options.releaseName ?? release.manifest.version}?` },
        });
      }
      await lease.check();
      // Leave even old queue consumers alone until DNS preflight succeeds.
      if (reason !== "reconcile") {
        const leftover = await removeLeftoverActivationQueue(cf, options.names);
        if (leftover) {
          options.out.emit({ type: "progress", step: "gateway.leftover", message: `Removed the old activation queue ${leftover}` });
        }
      }
      rollback = await migrate(options);
      await options.afterMigrations?.(db);
    }
    // A mode the install row records is the gateway's for good: a Worker
    // that comes back (deleted by hand) gets the one it was installed with.
    const deploymentMode = install?.deploymentMode ?? options.deploymentMode;
    return await deploy({ ...options, deploymentMode }, probeHost, workerExists, recorded, lease);
  } catch (error) {
    if (error instanceof CfError && error.kind === "auth" && reason === "upgrade") {
      const permission = new EveryAppError(
        "GATEWAY_UPDATE_PERMISSION",
        `Cloudflare refused the Gateway update at ${options.gatewayHost}\n${error.message}`,
        {
          fix: `check the token's Workers Scripts Edit, D1 Edit and Workers Routes Edit for ${options.zone.name}`,
          rerun: thisCommand(),
        },
      );
      throw afterMigration(permission, rollback);
    }
    if (reason === "upgrade" && error instanceof CfError && /trigger configuration|custom domain|worker route/i.test(error.message)) {
      const publication = new EveryAppError(
        "GATEWAY_ROUTE_FAILED",
        `Cloudflare could not finish publishing the Gateway addresses\n${error.message}`,
        {
          fix: `check Custom Domains and the route ${appWildcardName(options.appBaseDomain)}/* on ${gatewayWorker(options)} for the conflict above. Keep the existing app addresses attached`,
          rerun: thisCommand(),
        },
      );
      throw afterMigration(publication, rollback);
    }
    throw afterMigration(error, rollback);
  } finally {
    await ownLease?.release();
  }
}

/** Returns the restore point saved before the database changed, if one was. */
async function migrate({
  cf,
  out,
  resources,
  release,
  accountId,
  db,
}: ApplyGatewayOptions): Promise<Rollback | null> {
  out.emit({
    type: "step",
    step: "gateway.migrations",
    status: "start",
    message: "Migrating the Gateway's database",
  });
  const result = await migrateRemoteD1({
    cf,
    databaseId: resources.d1Id,
    accountId,
    dir: path.join(release.dir, "drizzle"),
    registry: db,
    target: GATEWAY_RESTORE_TARGET,
    restoreCommand: `${CLI} db restore --gateway`,
  });
  out.emit({
    type: "step",
    step: "gateway.migrations",
    status: "ok",
    message: result.fresh
      ? "Database created"
      : result.applied.length > 0
        ? `Applied ${plural(result.applied.length, "migration")}.${restorePointNote(result.rollback)}`
        : "Database up to date",
    data: migrationEventData(result),
  });
  return result.rollback;
}

/**
 * Bind what the registry says now. Whatever changes it (an app's deploy
 * or delete) rebinds the gateway itself, under this same lease, once this
 * deploy frees it.
 */
async function deploy(
  options: ApplyGatewayOptions,
  probeHost: string | undefined,
  workerExists: (workerName: string) => Promise<boolean>,
  /** What the install row records before this run. */
  recorded: Recorded,
  /** Checked before the upload. */
  lease: Lease,
): Promise<ApplyGatewayResult> {
  const { cf, out, release, db, gatewayHost } = options;
  const firstDeploy =
    (await getWorkerDeployment(cf, gatewayWorker(options))) === null;
  // The row's first upload: no Worker yet, or one the row never recorded
  // (its own, from a run that stopped; or one a person agreed to replace).
  const firstUpload = firstDeploy || recorded.liveVersionId === null;
  const desired = await readDesiredState(db, workerExists, options.names ?? DEFAULT_GATEWAY_NAMES);
  for (const row of desired.skipped) {
    out.emit({
      type: "warning",
      code: "APP_NOT_BOUND",
      message: `Skipping ${row.appId}: its Worker isn't the one everyapp registered\nSo the Gateway won't route to it.`,
      data: {
        appId: row.appId,
        workerName: row.workerName,
        fix: `deploy ${row.appId} again, or remove it with ${CLI} delete ${row.appId}`,
      },
    });
  }
  for (const row of desired.missing) {
    out.emit({
      type: "warning",
      code: "APP_WORKER_MISSING",
      message: `Skipping ${row.appId}: its Worker is missing\nIt was deleted by hand or never uploaded, so the Gateway won't route to it.`,
      data: {
        appId: row.appId,
        workerName: row.workerName,
        fix: `deploy ${row.appId} again, or remove it with ${CLI} delete ${row.appId}`,
      },
    });
  }
  warnOutsideBase(options, desired.appHosts);
  const domains = [gatewayHost];
  await lease.check();
  out.emit({
    type: "step",
    step: "gateway.deploy",
    status: "start",
    message: `Uploading Gateway ${release.manifest.version} with ${plural(desired.appWorkers.length, "app")}`,
    data: { appWorkers: desired.appWorkers, domains },
  });
  // A Worker without a version the row knows gets a new identity key pair
  // and its deployment mode, and the install row the public half and the
  // mode with the upload, for the apps' deploys to hand their Workers and
  // status to show.
  const deploymentMode = options.deploymentMode ?? "self_hosted";
  // Saved before the upload: whatever the install row then names is in R2.
  const names = options.names ?? DEFAULT_GATEWAY_NAMES;
  const saved = release.saved ? null : await saveRelease({ cf, names, out, release });
  // Saving can take longer than the lease, even if the save succeeds.
  if (!release.saved) await lease.check();
  const keys = firstUpload
    ? newGatewaySecrets({
        gatewayUrl: `https://${gatewayHost}`,
        accountId: options.accountId,
        deploymentMode,
      })
    : null;
  const credentials = {
    secrets: { ...keys?.secrets, ...options.stagedSecrets },
    jwtPublicKey: keys?.jwtPublicKey ?? null,
    deploymentMode: keys ? deploymentMode : null,
  };
  let before = recorded;
  if (probeHost) {
    // Both uploads include the wildcard. The first retains exactly the
    // domains already attached and records the new version, but leaves the
    // migration pending. Even a partial second upload is safe to retry.
    await lease.check();
    const staged = await upload(options, desired, recorded, { before, ...credentials });
    if (!staged.versionId) {
      throw new EveryAppError(
        "APP_ROUTE_UNVERIFIED",
        "Cloudflare did not report the Gateway version to check",
        { rerun: thisCommand() },
      );
    }
    await lease.check();
    await checkSharedRoute(options, probeHost, staged.versionId);
    before = { ...recorded, liveVersionId: staged.versionId };
    await lease.check();
  }
  const deployed = await upload(options, desired, { liveDomains: domains, appWildcard: true }, {
    before, ...credentials,
  });
  if (probeHost) {
    const wildcard = appWildcardName(options.appBaseDomain);
    out.emit({
      type: "step",
      step: "gateway.wildcard",
      status: "ok",
      message: `Apps now share one address, ${wildcard}\nExisting URLs still work. New apps no longer need their own DNS record or certificate.`,
      data: { wildcard, removed: recorded.liveDomains.filter((host) => host !== gatewayHost).length },
    });
  }
  const newHosts = domains.filter((host) => !recorded.liveDomains.includes(host));
  out.emit({
    type: "step",
    step: "gateway.deploy",
    status: "ok",
    message: deployed.versionId ? `Uploaded version ${deployed.versionId}` : "Uploaded",
    data: { versionId: deployed.versionId },
  });
  if (saved) {
    await pruneSavedReleases({ cf, names, saved, liveSha256: release.manifest.sha256 });
  }
  return {
    versionId: deployed.versionId,
    firstDeploy,
    appWorkers: desired.appWorkers,
    domains,
    newHosts,
    newWildcard: !recorded.appWildcard,
  };
}

/** The final upload alone carries the move ID stored by the staged upload. */
const cutoverMarker = (id: string) => ` switch:${id}`;

function checkSharedRoute(options: ApplyGatewayOptions, host: string, version: string) {
  const { cf, names = DEFAULT_GATEWAY_NAMES, appBaseDomain, out } = options;
  return withMigrationProbe(cf, names, appBaseDomain, host, (accessPending) =>
    verifyAppRoute(appBaseDomain, host, version, out, { ...options.migrationProbe, accessPending }));
}

function upload(
  options: ApplyGatewayOptions,
  desired: DesiredState,
  publication: Publication,
  {
    before,
    secrets,
    jwtPublicKey,
    deploymentMode,
  }: {
    /** What the install row records: it stays if cf stops after the upload. */
    before: Recorded;
    secrets: Record<string, string>;
    /**
     * The identity key's public half, whenever this upload sets a new pair:
     * the install row must name the key the gateway signs with.
     */
    jwtPublicKey: string | null;
    /** The deployment mode, whenever this upload sets it (a first one). */
    deploymentMode: DeploymentMode | null;
  },
): Promise<{ versionId: string | null; output: string }> {
  const marker = publication.appWildcard && before.wildcardMigration ? cutoverMarker(before.wildcardMigration) : "";
  const patch = {
    appWorkers: desired.appWorkers,
    domains: publication.liveDomains,
  };
  return withPatchedRelease(options, patch, (workdir) =>
    cfDeploy({
      cf: options.cf,
      cwd: workdir,
      workerName: gatewayWorker(options),
      accountId: options.accountId,
      message: `everyapp ${options.cliVersion} gateway ${options.release.manifest.version} (${options.reason})${marker}`,
      secrets,
      interactive: options.interactive,
      attach: options.out.verbose,
      cliCf: true,
      recordedVersionIds: [before.liveVersionId],
      out: options.out,
      step: "gateway.deploy",
      sleep: options.sleep,
      onUploaded: (versionId, finished) =>
        record(
          options,
          desired,
          versionId,
          finished ? publication : before,
          { jwtPublicKey, deploymentMode },
        ),
    }),
  );
}

/** A private copy of the release, patched for this install and these apps. */
async function withPatchedRelease<T>(
  options: ApplyGatewayOptions,
  /** Only staging keeps the existing per-app domains. */
  apps: Pick<DesiredState, "appWorkers"> & { domains: readonly string[] },
  use: (workdir: string) => Promise<T>,
): Promise<T> {
  // cf runs in this copy, so it lives where no one else can plant a
  // cloudflare.config.ts above it (lib/cf/privateDir.ts).
  const { dir: workdir, cleanup } = await privateTempDir("gateway-deploy-");
  try {
    await fs.cp(options.release.dir, workdir, { recursive: true });
    await patchGatewayBuildOutput(workdir, {
      names: options.names ?? DEFAULT_GATEWAY_NAMES,
      d1Id: options.resources.d1Id,
      oauthKvId: options.resources.oauthKvId,
      release: {
        version: options.release.manifest.version,
        sha256: options.release.manifest.sha256,
        // What lets the Gateway send its daily usage report: never set
        // for a build from a checkout, a fork, a URL or a file.
        ...(isPublishedRelease(options.release.source.origin) ? { published: true as const } : {}),
      },
      gatewayHost: options.gatewayHost,
      appBaseDomain: options.appBaseDomain,
      appWorkers: apps.appWorkers,
      wildcardZone: options.zone.name,
      appHosts: apps.domains.filter((host) => host !== options.gatewayHost),
    });
    return await use(workdir);
  } finally {
    await cleanup();
  }
}

/**
 * Record the version that went live: its release and the apps it binds,
 * and `publication`, how the gateway is published. That is this deploy's
 * once cf finished. When cf stopped after the upload (it couldn't publish
 * the hostname or the route: a move from another Worker declined, an API
 * error; or Ctrl+C), it is what was recorded before: the next deploy then
 * checks and publishes again. The identity key's public half and the deployment
 * mode only when this upload set them (a first one); otherwise the row
 * keeps the ones it has.
 */
function record(
  options: ApplyGatewayOptions,
  desired: DesiredState,
  versionId: string | null,
  publication: Publication,
  firstSecrets: Pick<InstallRecord, "jwtPublicKey" | "deploymentMode">,
): Promise<void> {
  return writeInstall(
    options.db,
    installRecord(options, {
      liveVersionId: versionId,
      liveDomains: publication.liveDomains,
      appWildcard: publication.appWildcard,
      wildcardMigration: publication.wildcardMigration,
      liveAppWorkers: desired.appWorkers,
      ...firstSecrets,
    }),
  );
}

/** This install, with this release, and what is live. */
function installRecord(
  options: ApplyGatewayOptions,
  live: Pick<
    InstallRecord,
    | "liveVersionId"
    | "liveDomains"
    | "appWildcard"
    | "wildcardMigration"
    | "liveAppWorkers"
    | "jwtPublicKey"
    | "deploymentMode"
  >,
): InstallRecord {
  return {
    accountId: options.accountId,
    zoneId: options.zone.id,
    zoneName: options.zone.name,
    gatewayHost: options.gatewayHost,
    appBaseDomain: options.appBaseDomain,
    oauthKvId: options.resources.oauthKvId,
    releaseVersion: options.release.manifest.version,
    releaseSha256: options.release.manifest.sha256,
    releaseOrder: options.release.source.order,
    sourceTreeSha256: options.release.source.treeSha256,
    releaseOrigin: options.release.source.origin,
    releaseGitSha: options.release.manifest.gitSha,
    ...live,
    updatedAt: Date.now(),
    updatedBy: `everyapp ${options.cliVersion} on ${os.hostname()}`,
  };
}
