import type { AppSetup, ProviderRegistry } from "@every-app/sdk/internal";
import { accessStateOf, type AccessState } from "@/lib/access/settings";
import { createCfRunner, type CfRunner } from "@/lib/cf/runner";
import { WorkerReaders } from "@/lib/cf/workerReaders";
import type { D1Database } from "@/lib/cf/d1";
import { hyperdriveOriginVariables } from "@/lib/app/deploySecrets";
import { emailRouteProblems } from "@/lib/app/emailRoutes";
import { readResourcesOfKind } from "@/lib/app/ownership";
import {
  appSetupFrom,
  declaresSettings,
  listAppSecretNames,
  listGatewaySecretNames,
  nativeAiChoices,
  listsComposioProvider,
  oauthProvidersSetUp,
} from "@/lib/app/settings";
import { getWorkerDeployment } from "@/lib/cf/workers";
import { checkAppWildcard } from "@/lib/domains/wildcard";
import { certificateStatus } from "@/lib/domains/certificates";
import { isOneLabelBelow } from "@/lib/domains/hostnames";
import { readDesiredState, workerExistence } from "@/lib/gateway/desiredState";
import { findCheckoutRoot } from "@/lib/checkout";
import { errorMessage, EveryAppError } from "@/lib/errors";
import { olderThanInstalled } from "@/lib/gateway/apply";
import { checkoutSource } from "@/lib/gateway/checkoutRelease";
import type { FoundGateway } from "@/lib/gateway/discover";
import type { InstallRecord } from "@/lib/gateway/install";
import type { CandidateRelease } from "@/lib/gateway/release";
import { readOrganizationCounts } from "@/lib/gateway/counts";
import { readLiveLeases } from "@/lib/gateway/lease";
import { gatewayDomains } from "@/lib/gateway/patchBuildOutput";
import {
  PROVIDER_APP_IDS,
  PROVIDER_APP_TIER,
  PROVIDER_APPS,
  providerAppKeySetting,
} from "@every-app/sdk/internal";
import { composioOrganizations, gatewayRegistry, readUploadedClients } from "@/lib/gateway/providers";
import { listApps, refreshAppSecretNames, type RegisteredAppInfo } from "@/lib/gateway/registry";
import { hasGatewaySchema, requireGatewaySchema } from "@/lib/gateway/schema";
import { readOwnerOrganization } from "@/lib/gateway/setup-link";
import { during, type EventSink } from "@/lib/output/events";
import { statusReads } from "./reads";
import { existingGateway, requestedGatewayUrl } from "@/lib/gateway/connect";
import { runCommand } from "@/lib/output/run";
import { plural } from "@/lib/output/text";
import { nextStepsFor, type NextStep, type ProviderFact } from "./next";
import {
  needsFixing,
  notInstalled,
  problemsFor,
  type AppState,
  type CheckoutState,
  type MissingOrigin,
  type Problem,
  type Unread,
} from "./problems";
import { renderNotInstalled, renderStatus } from "./render";

interface StatusFlags {
  "account-id"?: string;
  gateway?: string;
  json?: boolean;
  verbose?: boolean;
  all?: boolean;
  "check-dns"?: boolean;
}

/**
 * How the gateway in this account stands, all of it from its D1 and cf,
 * nothing over HTTPS: its deployment mode and the release its install row
 * records, whether the Worker serves the version that row names, whether
 * it was built from this checkout's Gateway sources (`upToDate`, by tree
 * hash, nothing built), its owner, the apps its registry lists and whether the live version binds
 * them, what each installation sends as and receives at (`everyapp email
 * set`), whether every stored address has its route and Email Routing
 * still delivers it, what each app's manifest needs set and whether it is
 * (the Gateway Worker's secret names and each app Worker's, which it
 * records on the app's row for the gateway), what each app's deployed
 * manifest opens without a sign-in (its public routes), each published hostname's
 * certificate (Cloudflare's certificate packs), whether Cloudflare Access
 * is in front (the Gateway Worker's settings, by name), any deploy in
 * progress, what an app whose first deploy stopped still needs for its
 * Hyperdrive configs (their origins, which only the deploying machine
 * holds), `fixes`: what is off, and what to run about it, and `next`:
 * what isn't done yet (next.ts), from the same reads plus the MCP app
 * rows and five counts in the install organization.
 */
export async function status(flags: StatusFlags,
): Promise<void> {
  await runCommand(flags, async (out) => {
    const requested = requestedGatewayUrl(flags.gateway);
    const readers = new WorkerReaders();
    try {
      const gateway = await during(out, "status.discovery", "Finding your Gateway", () =>
        existingGateway({
          json: flags.json, out, accountId: flags["account-id"], gateway: requested,
          createCf: (accountId) => createCfRunner({ accountId, readers }),
        }));
      const root = findCheckoutRoot();
      await reportStatus({
        gateway,
        out,
        checkout: root ? () => checkoutSource(root) : null,
        checkDns: flags["check-dns"],
        allSettings: flags.all === true || flags.verbose === true,
      });
    } finally {
      await readers.close();
    }
  });
}

/**
 * A problem as `data.fixes` carries it for a script: its severity, so an
 * informational item isn't taken for something to fix, and the note after
 * `run`, so what it does isn't lost.
 */
function fixData(problem: Problem) {
  return {
    code: problem.code,
    severity: problem.severity,
    message: [problem.headline, ...problem.detail].join("\n"),
    run: problem.run?.text ?? null,
    ...(problem.runNote ? { note: problem.runNote } : {}),
    ...(problem.fix ? { fix: problem.fix.text } : {}),
  };
}

/** The status of the Gateway discovery found, as the command's `done` event. */
export async function reportStatus({
  gateway,
  out,
  checkout,
  checkDns = false,
  allSettings = false,
}: {
  gateway: FoundGateway;
  out: EventSink;
  checkDns?: boolean;
  /** List every app setting, not only those an app is waiting for. */
  allSettings?: boolean;
  /**
   * What this checkout's Gateway is, without building it; null when
   * everyapp doesn't run from a checkout.
   */
  checkout: (() => Promise<CandidateRelease>) | null;
}): Promise<void> {
  const { cf, account, install } = gateway;
  const db = statusReads(gateway.db);
  const accountName = account.name ?? account.id;
  if (!install) {
    const problem = notInstalled();
    out.emit({
      type: "done",
      message: `${accountName} has the Gateway's database, but its install didn't finish`,
      display: renderNotInstalled(accountName, problem),
      data: {
        deployed: true,
        installed: false,
        accountId: account.id,
        fixes: [fixData(problem)],
      },
    });
    return;
  }
  out.emit({ type: "step", step: "status.check", status: "start", message: "Checking the Gateway" });
  if (checkDns) {
    await checkAppWildcard({
      cf,
      zone: { id: install.zoneId, name: install.zoneName },
      base: install.appBaseDomain,
      ownHosts: install.liveDomains,
    });
  }
  const uploaded = install.liveVersionId !== null;
  // Access is the Gateway Worker's: a hosted Gateway ignores its settings,
  // and before the first upload there is no Worker to read.
  const accessApplies = install.deploymentMode !== "hosted" && uploaded;
  const [desired, allApps, leases, claimed, serving, emailRoutes, gatewayNames] =
    await Promise.all([
      readDesiredState(db, workerExistence(cf), gateway.names, countChecks(out, "status.apps", "Checking apps")),
      listApps(db),
      readLiveLeases(db),
      readOwnerOrganization(db),
      getWorkerDeployment(cf, gateway.names.worker),
      readResourcesOfKind(db, "email-route"),
      // The Gateway Worker's secret names, once: Access, each app's settings
      // and the next steps read them. Nothing to list before the first upload.
      uploaded ? readOrUnread(() => listGatewaySecretNames(cf, gateway.names)) : null,
    ]).catch(async (error: unknown): Promise<never> => {
      // Status normally describes even an older Gateway. If the report
      // needs a missing column, give the same update path as other commands.
      if (uploaded && /no such (table|column)/i.test(errorMessage(error))) {
        await requireGatewaySchema(db);
      }
      throw error;
    });
  const owner = claimed?.owner ?? null;
  // An MCP app (tier `provider`) has no Worker or host to report on; `mcp
  // list` is its command. Its row says whether it is on, for the next steps.
  const registered = allApps.filter((app) => app.tier !== PROVIDER_APP_TIER);
  const providers: ProviderFact[] = PROVIDER_APP_IDS.map((id) => ({
    id,
    name: PROVIDER_APPS[id].name,
    capability: PROVIDER_APPS[id].capability,
    keySetting: providerAppKeySetting(id),
    on: allApps.some((app) => app.tier === PROVIDER_APP_TIER && app.appSlug === id),
  }));
  // Whether Access is on, from the Gateway Worker's settings alone.
  const access: { value: AccessState } | Unread | null = !accessApplies
    ? null
    : gatewayNames && "error" in gatewayNames
      ? gatewayNames
      : { value: accessStateOf(gatewayNames!.value) };
  const accessState = access && "value" in access ? access.value : null;
  const accessUnread = access && "error" in access ? access : null;
  const missingWorkers = new Set(desired.missing.map((row) => row.workerName));
  const [certificates, emailProblems, settings, counts, missingOrigins, source, schemaCurrent] = await Promise.all([
    readOrUnread(() => certificateStatus(cf, install.zoneId, install.liveDomains)),
    readOrUnread(async () =>
      emailRoutes.length === 0 ? [] : emailRouteProblems(cf, emailRoutes),
    ),
    gatewayRegistry(db, install).then((registry) =>
      readSettings(cf, gateway.names, db, registered, missingWorkers, gatewayNames, registry,
        countChecks(out, "status.settings", "Checking settings")),
    ),
    // The install organization's counts, for the next steps; a Gateway
    // from before one of the tables, or cf failing, leaves them unread.
    claimed
      ? readOrganizationCounts(db, claimed.organizationId).catch(() => null)
      : null,
    missingHyperdriveOrigins(db, registered),
    checkoutAgainst(install, checkout),
    // An unreadable schema leaves the rest of the report available.
    hasGatewaySchema(db).catch(() => null),
  ]);

  const gatewayUrl = `https://${install.gatewayHost}`;
  // The Worker's Custom Domains: its own host, and (only on a Gateway from
  // before the apps' wildcard address) one per app.
  const wanted = gatewayDomains({
    gatewayHost: install.gatewayHost,
    appHosts: install.appWildcard
      ? []
      : desired.appHosts.filter((host) => isOneLabelBelow(host, install.appBaseDomain)),
  });
  const unpublished = wanted.filter((host) => !install.liveDomains.includes(host));
  const stale = install.liveDomains.filter((host) => !wanted.includes(host));
  const unbound = desired.appWorkers.filter(
    (worker) => !install.liveAppWorkers.includes(worker),
  );
  const strayBindings = install.liveAppWorkers.filter(
    (worker) => !desired.appWorkers.includes(worker),
  );
  const servingRecorded =
    Boolean(serving?.versionId) && serving?.versionId === install.liveVersionId;
  const inSync =
    servingRecorded &&
    unbound.length === 0 &&
    strayBindings.length === 0 &&
    unpublished.length === 0 &&
    stale.length === 0;
  const apps: AppState[] = registered.map((app) => ({
    id: app.appSlug,
    hostname: app.hostname,
    workerName: app.workerName,
    status: app.status,
    bound: install.liveAppWorkers.includes(app.workerName),
    deployedBy: app.deployedBy,
    email: {
      senders: app.email.senders,
      inbound: app.email.inbound,
      routed: emailRoutes
        .filter((route) => route.workerName === app.workerName)
        .map((route) => route.name),
      declaresInbound: app.declaresInbound,
    },
    publicRoutes: app.publicRoutes,
    setup: settings.setups.get(app.appSlug) ?? null,
  }));
  const readCertificates = "error" in certificates ? null : certificates.value;
  const waiting = (readCertificates ?? []).filter((c) => !c.ready).map((c) => c.host);
  const problems = problemsFor({
    install,
    desired,
    apps,
    unboundApps: apps.filter((app) => unbound.includes(app.workerName)).map((app) => app.id),
    owner,
    servingVersionId: serving?.versionId ?? null,
    inSync,
    waitingCertificates: waiting,
    certificates: "error" in certificates ? certificates : null,
    access: accessUnread,
    accessState,
    leases,
    checkout: source,
    schemaCurrent,
    emailProblems: "error" in emailProblems ? emailProblems : emailProblems.value,
    settings: settings.unread,
    missingOrigins,
  });
  const next = nextStepsFor({
    mode: install.deploymentMode,
    uploaded,
    gatewayUrl,
    owner,
    apps,
    gatewayNames: gatewayNames && "value" in gatewayNames ? gatewayNames.value : null,
    access: accessState,
    providers,
    counts,
    problems,
  });
  const display = renderStatus({
    install,
    gatewayWorker: gateway.names.name ? gateway.names.worker : null,
    accountName,
    owner,
    servingRecorded,
    checkout: source,
    certificates: readCertificates,
    waitingCertificates: waiting,
    access: accessUnread ?? accessState,
    leases,
    apps,
    missingWorkers,
    skippedWorkers: new Set(desired.skipped.map((row) => row.workerName)),
    emailProblems: "error" in emailProblems ? [] : emailProblems.value,
    problems,
    allSettings,
  });
  out.emit({ type: "step", step: "status.check", status: "ok" });
  out.emit({
    type: "done",
    message: summary(gatewayUrl, apps, problems),
    display,
    data: {
      deployed: true,
      installed: true,
      gatewayUrl,
      // A named Gateway says which (the default's output is as it always was).
      ...(gateway.names.name ? { gatewayName: gateway.names.name, gatewayWorker: gateway.names.worker } : {}),
      accountId: account.id,
      mode: install.deploymentMode,
      release: {
        version: install.releaseVersion,
        sha256: install.releaseSha256,
        origin: install.releaseOrigin,
        gitSha: install.releaseGitSha,
      },
      versionId: serving?.versionId ?? null,
      recordedVersionId: install.liveVersionId,
      owner,
      claimed: owner !== null,
      apps,
      desiredApps: desired.appWorkers,
      liveApps: install.liveAppWorkers,
      appBaseDomain: install.appBaseDomain,
      domains: wanted,
      liveDomains: install.liveDomains,
      inSync,
      upToDate: source.upToDate,
      checkout: source.checkout,
      tls: readCertificates === null ? null : !waiting.includes(install.gatewayHost),
      certificates: readCertificates,
      // Null when it doesn't apply (a hosted Gateway, no Worker yet) or cf couldn't say.
      access: accessState,
      leases,
      fixes: problems.map(fixData),
      next: next.map(nextData),
    },
  });
}

/** A next step as `data.next` carries it: its code, the command or the page, what it does and why. */
function nextData(step: NextStep) {
  return {
    code: step.code,
    ...(step.command ? { command: step.command } : {}),
    ...(step.url ? { url: step.url } : {}),
    note: step.note,
    why: step.why,
  };
}

/** The report in one line, for a script: "Gateway https://…: 1 app live, nothing to fix". */
function summary(gatewayUrl: string, apps: AppState[], problems: Problem[]): string {
  const live = apps.filter((app) => app.status === "active" && app.bound).length;
  const toFix = problems.filter(needsFixing).length;
  return `Gateway ${gatewayUrl}: ${plural(live, "app")} live, ${toFix === 0 ? "nothing to fix" : `${plural(toFix, "problem")} to fix`}`;
}

/**
 * Each deployed app's settings against what is set: the Gateway Worker's
 * secret names, and the app Worker's, recorded on the app's row when they
 * differ from what it holds, so an out-of-band change or a row from before
 * the column heals here. A `pending` app or one whose Worker no longer
 * exists has nothing to evaluate yet (its own problem says so), and a
 * dispatch-tier app's settings the platform doesn't gate, so it is left
 * out too (`setup: null`). A list that fails leaves its names unknown
 * (`set: null`, which never blocks) and is said once, as SETTINGS_UNKNOWN.
 * The Gateway Worker's names come from the caller when it listed them
 * already; null means it had no Worker to list.
 */
async function readSettings(
  cf: FoundGateway["cf"],
  gatewayOwn: FoundGateway["names"],
  db: FoundGateway["db"],
  apps: Awaited<ReturnType<typeof listApps>>,
  missingWorkers: Set<string>,
  gatewayNames: { value: string[] } | Unread | null,
  /** The catalog and the Gateway's registered providers. */
  registry: ProviderRegistry,
  progress: (completed: number, total: number) => void,
): Promise<{ setups: Map<string, AppSetup>; unread: Unread | null }> {
  const setups = new Map<string, AppSetup>();
  const declaring = apps.filter(
    (app) =>
      app.manifest &&
      declaresSettings(app.manifest, registry) &&
      app.tier !== "dispatch" &&
      app.status !== "pending" &&
      !missingWorkers.has(app.workerName),
  );
  if (declaring.length === 0) return { setups, unread: null };
  let unread: Unread | null = null;
  const gateway = gatewayNames ?? (await readOrUnread(() => listGatewaySecretNames(cf, gatewayOwn)));
  if ("error" in gateway) unread = gateway;
  // The clients pasted under Manage workspace → Providers count as the Gateway counts them,
  // and so does Composio where an app's organization turned it on (read only when an app
  // lists a provider it could serve).
  const [pasted, composio, results, aiChoices] = await Promise.all([
    readOrUnread(() => readUploadedClients(db)),
    declaring.some((app) => listsComposioProvider(app.manifest!))
      ? readOrUnread(() => composioOrganizations(db))
      : { value: new Set<string>() },
    readAppSettings(cf, declaring, progress),
    declaring.some((app) => app.manifest?.ai?.chat) ? nativeAiChoices(cf, gatewayOwn, db) : undefined,
  ]);
  // Process results in registry order, including the first warning and all repairs.
  if ("error" in pasted) unread ??= pasted;
  if ("error" in composio) unread ??= composio;
  for (const [index, app] of declaring.entries()) {
    const own = results[index]!;
    if ("error" in own) unread ??= own;
    const secretNames = "error" in own ? null : own.value;
    if (secretNames) await refreshAppSecretNames(db, app, secretNames);
    const { setup } = appSetupFrom({
      manifest: app.manifest!,
      appId: app.appSlug,
      gatewayNames: "error" in gateway ? null : gateway.value,
      secretNames,
      lookup: registry,
      ...(aiChoices ? { nativeAiChoice: aiChoices.get(app.organizationId) ?? null } : {}),
      ...("error" in pasted || "error" in composio
        ? {}
        : {
            oauthReady: oauthProvidersSetUp({
              manifest: app.manifest!,
              lookup: registry,
              gatewayNames: "error" in gateway ? null : gateway.value,
              pasted: pasted.value,
              composioOn: composio.value.has(app.organizationId),
            }),
          }),
    });
    setups.set(app.appSlug, setup);
  }
  return { setups, unread };
}

/**
 * What each `pending` app's next deploy needs before it can create its
 * Hyperdrive configs: every binding its registered manifest declares under
 * `resources.hyperdrive` with no config recorded as the app's, and where
 * its origin goes (the deploy's HYPERDRIVE_ORIGIN_MISSING says the same).
 * The origin is on the machine that deploys, never on the Gateway, so this
 * is all status can tell. The ledger is read only for such an app; a read
 * that fails leaves the hint out.
 */
async function missingHyperdriveOrigins(
  db: FoundGateway["db"],
  apps: RegisteredAppInfo[],
): Promise<Map<string, MissingOrigin[]>> {
  const missing = new Map<string, MissingOrigin[]>();
  const waiting = apps
    .filter((app) => app.status === "pending")
    .map((app) => ({ app, bindings: hyperdriveBindingsOf(app.manifest) }))
    .filter(({ bindings }) => bindings.length > 0);
  if (waiting.length === 0) return missing;
  const recorded = await readResourcesOfKind(db, "hyperdrive").catch(() => null);
  if (!recorded) return missing;
  for (const { app, bindings } of waiting) {
    const unmade = bindings.filter(
      (binding) =>
        !recorded.some(
          (config) => config.workerName === app.workerName && config.binding === binding && config.resourceId,
        ),
    );
    if (unmade.length === 0) continue;
    missing.set(
      app.appSlug,
      unmade.map((binding) => ({ binding, variables: hyperdriveOriginVariables(binding, bindings.length) })),
    );
  }
  return missing;
}

/** The Hyperdrive bindings a stored manifest declares, read as JSON parsed it. */
function hyperdriveBindingsOf(manifest: RegisteredAppInfo["manifest"]): string[] {
  const configs = (manifest as { resources?: { hyperdrive?: unknown } } | null)?.resources?.hyperdrive;
  if (!Array.isArray(configs)) return [];
  return configs.flatMap((config: unknown) => {
    const name = (config as { name?: unknown } | null)?.name;
    return typeof name === "string" && name ? [name] : [];
  });
}

/** One counter per group. Individual checks can finish in any order. */
function countChecks(out: EventSink, step: string, label: string) {
  return (completed: number, total: number) => {
    out.emit({
      type: "progress", step, message: total > 1 ? `${label} · ${completed}/${total}` : label,
      data: { completed, total },
    });
    if (completed === total) out.emit({ type: "step", step, status: "ok" });
  };
}

async function readAppSettings(
  cf: CfRunner, apps: RegisteredAppInfo[], progress: (completed: number, total: number) => void,
) {
  const results: Array<{ value: string[] } | Unread> = [];
  let next = 0;
  let completed = 0;
  progress(0, apps.length);
  // Refill a slot as soon as its read finishes, even if another app is slow.
  async function readNext() {
    while (next < apps.length) {
      const index = next++;
      results[index] = await readOrUnread(() => listAppSecretNames(cf, apps[index]!.workerName));
      progress(++completed, apps.length);
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, apps.length) }, readNext));
  return results;
}

/** What cf says, or why it couldn't say: the rest of the report goes on. */
async function readOrUnread<T>(read: () => Promise<T>): Promise<{ value: T } | Unread> {
  try {
    return { value: await read() };
  } catch (error) {
    return { error: errorMessage(error) };
  }
}

async function checkoutAgainst(
  install: InstallRecord,
  checkout: (() => Promise<CandidateRelease>) | null,
): Promise<CheckoutState> {
  // A checkout that can't be read doesn't stop the rest of the report.
  const source = checkout ? await checkout().catch(() => null) : null;
  if (!source) return { upToDate: null, behind: false, checkout: null };
  const upToDate =
    source.treeSha256 && install.sourceTreeSha256
      ? source.treeSha256 === install.sourceTreeSha256
      : null;
  return {
    upToDate,
    behind: upToDate === false && olderThanInstalled(source, install),
    checkout: { version: source.version, treeSha256: source.treeSha256 },
  };
}
