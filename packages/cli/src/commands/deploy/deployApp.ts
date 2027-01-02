/**
 * Deploying an app (`everyapp deploy`):
 *
 *   1. find the gateway through the Cloudflare login: its D1 database and
 *      install row, in its account (lib/gateway/connect.ts); with none in
 *      any account, `deploy` offers to install one (steps/offerGateway.ts);
 *   2. register the app in the gateway's D1 (lib/gateway/registry.ts, with
 *      the rules in @every-app/perimeter/registry): its Worker, resource
 *      and host names, and for a new app (`pending`, unbound) who can open
 *      it;
 *   3. under the app's deploy lease, the install engine the Gateway's
 *      browser installs run too (installApp, @every-app/perimeter/install
 *      app-install.ts), with `cf` as its port: claim the app's Workers,
 *      plan its Email Routing routes (the installation's inbound addresses,
 *      `everyapp email set --inbound`: checked before anything is created,
 *      Email Routing turned on for a domain only at a terminal or with
 *      --enable-email-routing), find or create its resources (only ever the
 *      app's own; a Hyperdrive config from the origin in the app's secrets
 *      file, lib/app/deploySecrets.ts), `cf build` the app (tenant-neutral:
 *      placeholders for everything install-specific), install the Build
 *      Output for this deploy and check it against the app policy and its
 *      Workflows' names, check that its drizzle migrations still describe
 *      its schema (steps/checkSchemaDrift.ts), make sure an unattended run
 *      may replace the Worker, and only then (the lease checked again
 *      before each) migrate D1 (bookmark, then `cf d1 migrations apply`),
 *      or Postgres (`drizzle-kit migrate`, lib/migrations/postgres.ts, or
 *      `prisma migrate deploy`, lib/migrations/prisma.ts), and upload the
 *      helper Workers (`workers`, `<worker>--<name>`), then the app's
 *      (`cf deploy --prebuilt`, with GATEWAY_URL and EVERY_APP_ORG_ID in
 *      the secrets file; cf creates or updates its Workflows), so a deploy
 *      that can't upload leaves the database alone. Workflows the app
 *      dropped (with --allow-delete-workflows) go once the upload is live,
 *      and its mail routes are made; then the registry records the
 *      version, its manifest and who deployed it (`pending` → `binding`);
 *   4. bind the Worker on the gateway and publish the app's hostname as a
 *      Workers Custom Domain if the install row says it doesn't yet (a
 *      reconcile: the live Gateway's own release, had again from where
 *      the install row says it came, lib/gateway/liveRelease.ts; what
 *      setup would deploy when it can't be, said so),
 *      then wait for the app to go live: the gateway activates it on the
 *      first request that reaches it (steps/waitForLive.ts).
 *
 * From an app release (`release`: `everyapp install <github url | tarball>`,
 * lib/app/release.ts) the pipeline is the same with the extracted release
 * as the Build Output root and its manifest as the app's: nothing is
 * installed or built, and the schema check is left to the publisher's
 * build, which ran it when it packed the release.
 *
 * A new hostname is checked (DNS records that answer it, the zone's room)
 * right after registering, before anything is created or uploaded.
 * A redeploy of an app the gateway already binds and serves never touches
 * the gateway. The gateway takes the app's agent tools itself, on first use
 * and whenever the app's version changes.
 */
import { prepareBasinToken } from "@/lib/app/basin";
import { pipelinesNeedingToken, revokeSinkTokens } from "@/lib/app/pipelineCleanup";
import { enableCatalog } from "@/lib/cf/basin";
import { installApp } from "@every-app/perimeter/install";
import path from "node:path";
import { cliVersion } from "@/lib/version";
import { manifestTierProblems, validateManifestStrict, type GatewayNames } from "@every-app/perimeter/manifest";
import {
  capabilityIdsOf,
  providerIds,
  withOAuthPresets,
  type AppSetup,
  type CapabilityLookup,
  type ProviderRegistry,
} from "@every-app/sdk/internal";
import {
  awaitLive,
  bindIfNeeded,
  gatewayFor,
  registerFromManifest,
  type ReconcileSeams,
} from "@/commands/appGateway";
import { setupDeps, type SetupDeps } from "@/commands/setup/runSetup";
import { checkSchemaDrift } from "./steps/checkSchemaDrift";
import { offerGateway } from "./steps/offerGateway";
import { LiveWaitVerb, type LiveWaitSeams } from "./steps/waitForLive";
import { publicSurfaceKey } from "@/lib/access/settings";
import { updateAccessIfOn } from "@/commands/access";
import { buildApp } from "@/lib/app/buildApp";
import {
  MISSING_CLOUDFLARE_CONFIG,
  readCloudflareConfig,
} from "@/lib/app/cloudflareConfig";
import type { InstallTarget, OwnedResource } from "@every-app/perimeter/install";
import {
  APP_SECRETS_FILE,
  POSTGRES_URL_VARIABLE,
  readAppSecrets,
  type AppSecrets,
} from "@/lib/app/deploySecrets";
import { readBuildOutput, writeBuildOutput } from "@/lib/app/policy";
import { publicRoutesOf, type PublicRouteSummary } from "@/lib/app/publicRoutes";
import {
  checkReleaseMigrations,
  describeAppOrigin,
  installedRelease,
  releaseDrizzleMigrationsTable,
  type AppRelease,
} from "@/lib/app/release";
import { recordUploadedVersion } from "@/lib/app/ownership";
import { resourceInstaller } from "@/lib/app/resources";
import {
  appSetupFrom,
  declaresSettings,
  describeUnmet,
  listGatewaySecretNames,
  listsComposioProvider,
  namesToSet,
  oauthProvidersSetUp,
} from "@/lib/app/settings";
import { emailInstaller } from "@/lib/app/emailRoutes";
import type { D1Database } from "@/lib/cf/d1";
import { assertReplaceable, cfDeploy } from "@/lib/cf/deploy";
import { isCfError } from "@/lib/cf/errors";
import type { CfRunner } from "@/lib/cf/runner";
import { listWorkerSecrets } from "@/lib/cf/secrets";
import { deleteWorkflowIfExists, getWorkflow } from "@/lib/cf/workflows";
import { checkAppHost } from "@/lib/domains/preflight";
import { afterMigration, errorMessage, EveryAppError, type Rollback } from "@/lib/errors";
import { directoryExists } from "@/lib/file-operations";
import { connectToGateway } from "@/lib/gateway/connect";
import { appAddressUpdateRequired, type InstallRecord } from "@/lib/gateway/install";
import { acquireAppLease, LeasePurpose } from "@/lib/gateway/lease";
import { composioOrganizations, gatewayRegistry, readUploadedClients, registerPresetProviders } from "@/lib/gateway/providers";
import {
  assertMayRenameShared,
  findRegisteredApp,
  installOrganization,
  markDeployed,
  readAppEmail,
  type Deployer,
} from "@/lib/gateway/registry";
import {
  describeRename,
  finishMoves,
  planRenameFor,
  changesPreviousHosts,
  syncPreviousIds,
  writeRename,
} from "@/lib/gateway/rename";
import type { PreviousIdRow, RenamePlan } from "@every-app/perimeter/registry";
import {
  loadEveryAppManifest,
  migrationsDir,
  resolveMigrationBinding,
  type EveryAppCliManifest,
} from "@/lib/manifest";
import {
  applyDrizzlePostgresMigrations,
  postgresConnectionUrl,
  type DrizzleMigration,
  type DrizzleMigrationsTable,
  type PostgresConnector,
} from "@/lib/migrations/drizzlePostgres";
import type { MigrationCliRunner } from "@/lib/migrations/localCli";
import { migratePostgres } from "@/lib/migrations/postgres";
import { migratePrismaPostgres } from "@/lib/migrations/prisma";
import {
  migrateRemoteD1,
  migrationEventData,
  restorePointNote,
} from "@/lib/migrations/remote";
import { appRestoreTarget } from "@/lib/gateway/restorePoints";
import { CLI, thisCommand } from "@/lib/output/command";
import type { EventSink } from "@/lib/output/events";
import { canPromptInTerminal, confirmUnlessYes, type Confirm } from "@/lib/output/prompt";
import { listed } from "@/lib/output/text";
import { installDependencies } from "@/lib/package-manager";
import { warnSdkVersion } from "@/lib/app/sdkVersion";
import { readBundledProviderSpecs, releasedProviderSpecs } from "@/lib/app/bundledProviders";
import { registerBundledProviders } from "./steps/bundledProviders";
import { approveAppTools } from "./steps/appTools";
import { approvePipelines, pipelinesNotAllowed } from "./steps/pipelineAccess";

interface DeployAppOptions {
  /** The app's directory; with `release`, where its secrets file is read. */
  cwd: string;
  manifest?: EveryAppCliManifest;
  /**
   * Deploy this app release (its manifest the app's) instead of building
   * the app in `cwd`.
   */
  release?: AppRelease;
  /** The gateway `--gateway` or EVERYAPP_GATEWAY_URL names, checked against the install. */
  gateway?: string;
  /** The Gateway's Cloudflare account (`--account-id`), when the login sees several. */
  accountId?: string;
  out: EventSink;
  json?: boolean;
  verbose?: boolean;
  allowDeleteDurableObjectData?: boolean;
  /** Delete the Workflows the app dropped, with their instances (`--allow-delete-workflows`). */
  allowDeleteWorkflows?: boolean;
  /**
   * Turn Email Routing on for the domains the app's inbound addresses name
   * that don't route mail yet, without asking (`--enable-email-routing`).
   */
  enableEmailRouting?: boolean;
  /**
   * Turn Email Routing on even for a domain whose MX records deliver its
   * mail elsewhere, replacing them (`--replace-mx`).
   */
  replaceMx?: boolean;
  /**
   * Wait for the app to go live, its new hostname's certificate included
   * (default true; `--no-wait`). Without the wait, it goes live on its
   * first visit.
   */
  waitForLive?: boolean;
  /**
   * `--register-providers`: register the providers the app bundles
   * (`.everyapp/providers`, a release's `providers`) without asking.
   * `--yes` alone doesn't: a bundled spec names the hosts the operator's
   * key will go to, so an agent's habitual `--yes` must not approve it.
   */
  registerProviders?: boolean;
  /** The operator's approval digest for this app's tool requests on this Gateway. */
  approveAppTools?: string;
  /** `--allow-account-wide-key`: let the app's pipelines have their Cloudflare keys without asking; `--yes` doesn't. */
  allowAccountWideKey?: boolean;
  /**
   * `--yes`: rename the app its `previousIds` names without asking
   * (docs/design/2026-11-app-rename.md). Unattended without it, a rename
   * stops with CONFIRMATION_REQUIRED before anything is written.
   */
  yes?: boolean;
  /**
   * With no Gateway in any account the login sees, offer to install one
   * (`deploy`): at a terminal setup's pipeline runs
   * first, unattended the run stops with `install_gateway`. `yes` installs
   * at apps.<zone> without asking; `confirm` and `setup` are test seams.
   */
  offerInstall?: { yes?: boolean; confirm?: Confirm; setup?: Partial<SetupDeps> };
  /** Seams for tests. */
  interactive?: boolean;
  confirm?: Confirm;
  createCf?: (accountId?: string) => CfRunner;
  installDeps?: typeof installDependencies;
  /** Runs drizzle-kit for Postgres migrations (default: the app's own). */
  drizzleKit?: MigrationCliRunner;
  postgres?: PostgresConnector;
  /** Runs the Prisma CLI for migrations.engine "prisma" (default: the app's own). */
  prisma?: MigrationCliRunner;
  reconcile?: ReconcileSeams;
  live?: LiveWaitSeams;
}

interface DeployAppResult {
  liveUrl: string;
  gatewayUrl: string;
  organizationId: string;
  organizationName: string;
  hostname: string;
  workerName: string;
  versionId: string;
  /** The registry says the app is active (it can also go live on its first visit). */
  live: boolean;
  /** The routes the manifest opens to anyone on the internet (`done`'s `data.publicRoutes`). */
  publicRoutes: PublicRouteSummary[];
  /** What to run next, when something is left to do (`done`'s `data.next`). */
  next: Array<{ command: string; note: string }>;
}

/** An app in these states has never been live: its deploy is still its first. */
const NEVER_LIVE = new Set(["pending", "binding"]);

export async function deployApp(
  options: DeployAppOptions,
): Promise<DeployAppResult> {
  const migrated: Migrated = { rollback: null };
  try {
    return await deploySteps(options, migrated);
  } catch (error) {
    // Once the app's database changed, a failure says how to put it back.
    throw afterMigration(error, migrated.rollback);
  }
}

/** The restore point of the app's database, once this deploy migrated it. */
interface Migrated {
  rollback: Rollback | null;
}

async function deploySteps(
  options: DeployAppOptions,
  migrated: Migrated,
): Promise<DeployAppResult> {
  const { cwd, out } = options;
  const interactive =
    options.interactive ?? canPromptInTerminal(options.json ?? false);

  const release = options.release;
  const manifest =
    release?.manifest ?? options.manifest ?? (await loadEveryAppManifest(cwd));
  // Where the Build Output and the migrations are.
  const root = release?.dir ?? cwd;
  const releaseFiles = release
    ? await checkReleaseMigrations(manifest, path.resolve(root, migrationsDir(manifest)), () => releasePrismaRefused(manifest))
    : null;
  const releaseMigrations =
    release && releaseFiles
      ? { migrations: releaseFiles, migrationsTable: releaseDrizzleMigrationsTable(release) }
      : null;
  // What reaches the app's Postgres database, checked before anything is created.
  const postgresMigrations = manifest.migrations?.dialect === "postgresql";
  const appSecrets: AppSecrets =
    postgresMigrations ||
    manifest.resources?.hyperdrive?.length ||
    manifest.resources?.secretsStore?.length
      ? await readAppSecrets(cwd)
      : {};
  if (postgresMigrations && !appSecrets[POSTGRES_URL_VARIABLE]) {
    throw new EveryAppError(
      "POSTGRES_URL_MISSING",
      `${manifest.id} needs a Postgres URL to migrate its database\nFormat: postgres://<user>:<password>@<host>:<port>/<database>`,
      release
        ? {
            fix: `set ${POSTGRES_URL_VARIABLE} in ${APP_SECRETS_FILE} in this directory`,
            rerun: thisCommand(),
          }
        : { fix: `set ${POSTGRES_URL_VARIABLE} in ${APP_SECRETS_FILE}, then deploy again` },
    );
  }
  if (releaseMigrations) postgresConnectionUrl(appSecrets[POSTGRES_URL_VARIABLE]!);
  // A release's Build Output is checked against the policy all the same.
  const cloudflareConfig = release ? null : await readCloudflareConfig(cwd);
  if (!release && !cloudflareConfig) {
    throw new EveryAppError("MISSING_CLOUDFLARE_CONFIG", MISSING_CLOUDFLARE_CONFIG);
  }
  if (cloudflareConfig && !cloudflareConfig.usesEveryAppWorker) {
    out.emit({
      type: "warning",
      code: "NONSTANDARD_CLOUDFLARE_CONFIG",
      message:
        "cloudflare.config.ts doesn't use everyAppWorker()\nThe deploy checks the Worker it builds against the app policy.",
    });
  }

  // 1. The gateway, through the Cloudflare login: its account, D1 and
  // install. With none anywhere, `deploy` offers to install one first.
  const offer = options.offerInstall;
  // Setup can write before connectToGateway returns. Ask once, and check
  // that the Gateway found after setup is the one the operator approved.
  let approvedGateway: string | undefined;
  const reviewTools = async (gatewayUrl: string) => {
    if (gatewayUrl === approvedGateway) return;
    await approveAppTools({
      manifest, gatewayUrl, out, interactive,
      approval: options.approveAppTools,
      confirm: options.confirm,
    });
    approvedGateway = gatewayUrl;
  };
  const pipelines = (manifest.resources?.pipelines ?? []).map((pipeline) => pipeline.name);
  let pipelinesReviewed = options.allowAccountWideKey ?? false;
  const allowedPipelines = new Set(options.allowAccountWideKey ? pipelines : []);
  const reviewPipelines = async (needKey: string[], account: string | null) => {
    await approvePipelines({ manifest, needKey, accountName: account, interactive, confirm: options.confirm });
    pipelinesReviewed = true;
    for (const binding of needKey) allowedPipelines.add(binding);
  };
  // A Gateway installed on the way comes from where setup takes it (no install row yet).
  const setupGateway = gatewayFor(options.reconcile, null, out, options.verbose);
  out.emit({ type: "step", step: "app.connect", status: "start", message: "Finding your Gateway..." });
  const { cf, accountId, accountName, databaseId, names, db: registry, install, gatewayUrl, deployer } =
    await connectToGateway({
      gateway: options.gateway,
      accountId: options.accountId,
      interactive,
      // An agent reading --json gets cf's device login, and the run waits.
      login: { json: options.json, out, step: "app.login" },
      createCf: options.createCf,
      onNoGateway: offer
        ? ({ whoami, discovery }) =>
            offerGateway({
              whoami,
              discovery,
              out,
              offer: {
                accountId: options.accountId,
                yes: offer.yes,
                confirm: offer.confirm,
                beforeInstall: async (url) => {
                  await reviewTools(url);
                  if (!pipelinesReviewed) await reviewPipelines(pipelines, null);
                },
                verbose: options.verbose,
                deps: {
                  ...setupDeps({ gateway: setupGateway, interactive }),
                  ...(options.createCf ? { createCf: options.createCf } : {}),
                  ...offer.setup,
                },
              },
            })
        : undefined,
    });
  out.emit({ type: "step", step: "app.connect", status: "ok", data: { gatewayUrl } });
  await reviewTools(gatewayUrl);
  if (pipelines.length > 0 && !pipelinesReviewed) {
    // A rename keeps the app's Worker, and so its sinks and their tokens.
    const rename = await planRenameFor(registry, {
      manifest,
      appBaseDomain: install.appBaseDomain,
      gatewayName: names.name,
    });
    const existing = rename?.kind === "rename" ? rename.plan.app : await findRegisteredApp(registry, manifest.id);
    await reviewPipelines(
      existing?.workerName ? await pipelinesNeedingToken(cf, registry, existing.workerName, pipelines) : pipelines,
      accountName,
    );
  }
  out.emit({ type: "step", step: "app.prepare", status: "start", message: "Preparing your app" });
  // Before provider registration, renames, or app writes. A code-only
  // redeploy of an already bound and published app needs no Gateway upload.
  if (!install.appWildcard) {
    const app = await findRegisteredApp(registry, manifest.id);
    if (
      !app ||
      !install.liveAppWorkers.includes(app.workerName) ||
      !install.liveDomains.includes(app.hostname) ||
      (await changesPreviousHosts(registry, app.id, manifest.previousIds))
    ) {
      throw appAddressUpdateRequired(install);
    }
  }
  // The providers the app bundles (`.everyapp/providers`, or a release's
  // `providers`), registered after one confirmation, before the manifest
  // is checked against the registry they join.
  const bundled = await registerBundledProviders({
    specs: release ? releasedProviderSpecs(release.release.providers) : await readBundledProviderSpecs(cwd),
    appId: manifest.id,
    db: registry,
    install,
    deployer,
    gatewayUrl,
    out,
    interactive,
    registerProviders: options.registerProviders,
    confirm: options.confirm,
  });
  // The manifest against what this Gateway offers: the catalog, the
  // providers registered on it and the OAuth presets the next step
  // registers, before anything is registered or built.
  let providers = await gatewayRegistry(registry, install);
  checkCapabilitiesOffered(manifest, withOAuthPresets(providers), gatewayUrl);
  // The OAuth presets the app lists (`google-workspace`, `github-oauth`),
  // registered from their presets when this Gateway has no row for them:
  // the operator then only sets each client.
  const presets = await registerPresetProviders(registry, Object.keys(manifest.capabilities ?? {}), { deployer, install });
  if (presets.length > 0) {
    out.emit({
      type: "step",
      step: "app.providers",
      status: "ok",
      message: `Registered ${listed(presets)} on ${gatewayUrl.replace(/^https:\/\//, "")} from ${presets.length === 1 ? "its preset" : "their presets"}`,
      data: { presets },
    });
    providers = await gatewayRegistry(registry, install);
  }
  // The Gateway a rebind deploys: the live one again
  // (lib/gateway/liveRelease.ts). A deploy that will rebind refuses before
  // anything is written when it can't be had (GATEWAY_RELEASE_UNAVAILABLE).
  const gateway = gatewayFor(options.reconcile, install, out, options.verbose, { cf, names });
  // A rename is checked against the new hostname, shown and confirmed
  // before anything is registered. Write it before the
  // usual registration, which then finds the app under its new id.
  const { renamed, history, renamedHost } = await renameIfAsked({
    cf,
    registry,
    manifest,
    install,
    names,
    deployer,
    out,
    interactive,
    yes: options.yes,
    confirm: options.confirm,
    gatewayUrl,
    source: gateway.source,
  });
  // A person's first line, before anything can stop the run: where this
  // goes, and whether the app has ever been live (a first deploy that
  // stopped part way is still the first).
  const [installOrg, registered] = await Promise.all([
    installOrganization(registry),
    findRegisteredApp(registry, manifest.id),
  ]);
  const firstDeploy = !registered || NEVER_LIVE.has(registered.status);
  out.emit({
    type: "step",
    step: "app.deploy",
    status: "ok",
    message: `Deploying ${manifest.id}${release ? ` ${release.release.version} from ${describeAppOrigin(release.origin)}` : ""} to ${gatewayUrl}.`,
    data: {
      appId: manifest.id,
      organizationName: installOrg?.organization.name ?? accountName,
      firstDeploy,
      gatewayUrl,
      gatewayHost: new URL(gatewayUrl).host,
      ...(release
        ? {
            version: release.release.version,
            origin: describeAppOrigin(release.origin),
            release: {
              version: release.release.version,
              gitSha: release.release.gitSha,
              origin: release.origin,
              sha256: release.release.sha256,
            },
          }
        : {}),
    },
  });
  // `previousIds` names nothing on this Gateway: said once, so a mistyped
  // id isn't a silent second app.
  if (history) {
    out.emit({
      type: "step",
      step: "app.rename",
      status: "skip",
      message: `No app on ${new URL(gatewayUrl).host} is or was ${history.join(" or ")}, so there is nothing to rename: ${manifest.id} is deployed as a new app.`,
      data: { appId: manifest.id, previousIds: history, newApp: true, gatewayUrl },
    });
  }
  // Only a new binding needs the Gateway release. The wildcard already
  // serves a renamed app, whose Worker and binding stay the same.
  if (!registered || !install.liveAppWorkers.includes(registered.workerName)) await gateway.source();
  const identityKey = install.jwtPublicKey;
  if (!identityKey) {
    throw new EveryAppError(
      "IDENTITY_KEY_UNKNOWN",
      "The Gateway is missing its sign-in public key\nApp Workers need it to check who is signed in.",
      {
        fix: "restore JWT_PUBLIC_KEY as in https://github.com/every-app/every-app/blob/main/docs/runbooks/key-rotation.md",
      },
    );
  }

  // 2. Register: the rules name everything.
  const { plan, organization, hasOwner } = await registerFromManifest(
    registry,
    { manifest, install, names, deployer, accountName },
  );
  const hostname = plan.app.hostname!;
  const workerName = plan.app.workerName!;
  const isNew = plan.kind !== "existing";
  const tierProblems = manifestTierProblems(manifest, plan.app.tier);
  if (tierProblems.length > 0) {
    throw new EveryAppError(
      "TIER_POLICY",
      `${manifest.id} can't be deployed as configured\n${tierProblems.join("\n")}`,
      { fix: "change everyapp.config.ts, then deploy again" },
    );
  }
  // Until the app has been live once, the end of the run says who can open
  // it; what the manifest opens to the internet it says every time; so
  // does the manifest's `ai.routes` (OpenAI paths beyond inference on the
  // Gateway's shared key: the manifest is their grant, so the deploy shows
  // them). App tool grants are also shown on every deploy.
  const publicRoutes = publicRoutesOf(manifest);
  const aiRoutes = manifest.ai?.routes ?? [];
  out.emit({
    type: "step",
    step: "app.register",
    status: "ok",
    message: `${isNew ? "Registered" : "Updating"} ${manifest.id} as ${workerName} at https://${hostname} (${plan.app.status}).`,
    data: {
      appId: manifest.id,
      workerName,
      hostname,
      status: plan.app.status,
      existingApp: !isNew,
      firstDeploy,
      defaultAccess: plan.app.everyone,
      hasOwner,
      publicRoutes,
      ...(aiRoutes.length > 0 ? { aiRoutes } : {}),
      ...(manifest.apps ? { appTools: manifest.apps } : {}),
      scope: plan.app.scope,
      organizationId: organization.id,
      organizationName: organization.name,
      gatewayUrl,
    },
  });

  // A hostname the gateway doesn't serve yet is checked before anything is
  // created or uploaded. One that isn't one label below the base is never
  // served, so it is not checked (said at the end).
  const { outsideBase, unchecked } =
    renamedHost ?? (await checkAppHost({ cf, install, hostname, known: install.liveAppWorkers.includes(workerName) }));

  if (unchecked) {
    out.emit({
      type: "warning",
      code: "APP_DNS_UNCHECKED",
      message: `Couldn't check whether a DNS record already answers ${hostname}\nThis login lacks DNS read access. A record at that name can prevent the app from opening.`,
      data: { hostname, fix: `ask the zone owner to check ${hostname} or grant Zone → DNS → Read` },
    });
  }

  // 3. Everything that touches the app's Worker and data, one deploy at a time.
  const lease = await acquireAppLease(
    { db: registry, out },
    { workerName, appId: manifest.id, purpose: LeasePurpose.AppDeploy },
  );
  let basin: Awaited<ReturnType<typeof prepareBasinToken>>;
  let undeclaredSinkTokens: OwnedResource[] = [];
  let uploadedApp = false;
  let versionId: string;
  let status: string;
  let next: DeployAppResult["next"];
  let previous: Awaited<ReturnType<typeof syncPreviousIds>>;
  let rebound = false;
  try {
    if ((await findRegisteredApp(registry, manifest.id))?.workerName !== workerName) {
      throw new EveryAppError("APP_NOT_FOUND", `${manifest.id} was deleted or renamed while this deploy waited for it`, {
        rerun: thisCommand(),
        rerunNote: "to deploy it again",
      });
    }
    const replace = {
      question: "Replace the version that's serving?",
      effect: "Migrations run first.",
    };
    const installed = await installApp(
      {
        manifest,
        previousManifest: plan.previousManifest,
        workerName,
        resources: plan.resources,
        recordedVersionId: plan.versionId,
        organizationId: organization.id,
        accountId,
        gatewayUrl,
        gatewayWorker: names.worker,
        identityPublicKeys: [identityKey],
        secrets: appSecrets,
        readEmail: () => readAppEmail(registry, plan.app.id),
        // The installation's senders are its own to set, on a Gateway that takes them.
        sendersSettable:
          emailInstaller.emailDeclarations(manifest).sends && install.deploymentMode !== "hosted",
        interactive,
        confirm: options.confirm,
        enableEmailRouting: options.enableEmailRouting,
        replaceMx: options.replaceMx,
        allowDeleteDurableObjectData: options.allowDeleteDurableObjectData,
        allowDeleteWorkflows: options.allowDeleteWorkflows,
      },
      {
        cf,
        db: registry,
        out,
        CLI,
        thisCommand: () => thisCommand(),
        resources: resourceInstaller,
        enableCatalog: (bucket) => enableCatalog(cf, accountId, bucket),
        allowSinkToken: (binding) => {
          if (!allowedPipelines.has(binding)) throw pipelinesNotAllowed(manifest.id, [binding], accountName);
        },
        email: emailInstaller,
        getWorkflow,
        deleteWorkflow: async (cf, name) => {
          await deleteWorkflowIfExists(cf, name);
        },
        workerSecretNames: async (cf, name) => {
          try {
            return await listWorkerSecrets(cf, name);
          } catch (error) {
            if (isCfError(error, "not_found")) return [];
            throw error;
          }
        },
        build: release
          ? undefined
          : async () => {
              if (manifest.install !== false) {
                out.emit({ type: "step", step: "app.install", status: "start", message: "Installing dependencies..." });
                await (options.installDeps ?? installDependencies)({
                  cwd,
                  description: "Installing dependencies...",
                  install: manifest.install,
                  verbose: options.verbose ?? false,
                });
                out.emit({ type: "step", step: "app.install", status: "ok" });
              }
              warnSdkVersion(cwd, out);
              out.emit({ type: "step", step: "app.build", status: "start", message: "Building..." });
              await buildApp({
                cwd,
                cf,
                buildCommand: manifest.build,
                verbose: options.verbose ?? false,
              });
            },
        readBuildOutput: () => readBuildOutput(root),
        writeBuildOutput: (workers) => writeBuildOutput(root, workers),
        built: async (workflows) => {
          out.emit({
            type: "step",
            step: "app.build",
            status: "ok",
            message: `${release ? "Installed the release" : "Built the app"} and checked its Worker${manifest.workers?.length ? "s" : ""}.`,
            data: { release: release !== undefined, workflows },
          });
          // Migrations that lag the schema would go live with code that needs more.
          if (release) {
            out.emit({
              type: "progress",
              step: "app.schema",
              message: `The release's publisher checked its migrations against its schema when it packed ${manifest.id} ${release.release.version}.`,
            });
          } else {
            await checkSchemaDrift({ cwd, manifest, out });
          }
        },
        replaceable: (worker) =>
          assertReplaceable({ cf, ...worker, interactive, confirm: options.confirm, change: replace }),
        migrate: async (resources, owned) => {
          // A prior upload may have gone live before its manifest was recorded.
          // Use the installer's ledger read even when neither manifest names Basin.
          const grants = owned.filter((row) => row.kind === "basin-token");
          const declared = new Set((manifest.resources?.pipelines ?? []).map((pipeline) => pipeline.name));
          undeclaredSinkTokens = owned.filter((row) => row.kind === "pipeline-token" && !declared.has(row.binding));
          if (resources.catalog || grants.some((row) => row.resourceId)) {
            basin = await prepareBasinToken(
              { cf, db: registry, workerName }, accountId, manifest, resources.catalog?.bucket, grants,
            );
            await lease.check();
          }
          migrated.rollback = await migrate({
            cf,
            out,
            cwd: root,
            manifest,
            resources,
            accountId,
            registry,
            workerName,
            // A release isn't deployed from the app's directory.
            restoreCommand: `${CLI} db restore${release ? ` ${manifest.id}` : ""}`,
            appSecrets,
            releaseMigrations,
            drizzleKit: options.drizzleKit,
            postgres: options.postgres,
            prisma: options.prisma,
          });
        },
        upload: async (worker, values) => {
          const uploaded = await cfDeploy({
            cf,
            cwd: root,
            // A release is deployed with the CLI's own cf, which deploys
            // the v1 Build Output opening it made; an app's own build, with
            // the cf the app pins (lib/cf/bin.ts).
            ...(release ? { cliCf: true } : {}),
            workerName: worker.workerName,
            ...(worker.helper ? { buildOutputWorker: worker.workerName } : {}),
            accountId,
            message: `everyapp ${cliVersion} ${manifest.id}${worker.helper ? ` ${worker.helper}` : ""}`,
            secrets: { ...values, ...(!worker.helper && basin?.value ? { BASIN_TOKEN: basin.value } : {}) },
            interactive,
            attach: out.verbose,
            out,
            step: worker.helper ? "app.helper" : "app.upload",
            // Recorded at once, before the registry hears of it: a retry
            // must find this upload was everyapp's, however this run ends.
            onUploaded: async (uploadedVersion) => {
              if (!worker.helper) uploadedApp = true;
              await recordUploadedVersion(registry, workerName, uploadedVersion, worker.helper);
            },
          });
          return uploaded.versionId;
        },
        checkpoint: () => lease.check(),
      },
    ).catch((error: unknown) => {
      throw EveryAppError.fromInstallation(error);
    });
    out.emit({ type: "step", step: "app.prepare", status: "ok" });
    out.emit({ type: "step", step: "app.finish", status: "start", message: "Finishing your deploy" });
    if (basin) {
      await lease.check();
      await basin.finish();
    }
    if (undeclaredSinkTokens.length > 0) {
      const failed: Awaited<ReturnType<typeof revokeSinkTokens>> = [];
      try {
        for (const token of undeclaredSinkTokens) {
          await lease.check();
          failed.push(...(await revokeSinkTokens(cf, registry, workerName, [token])));
        }
      } finally {
        warnUnrevokedSinkTokens(out, manifest.id, failed.filter((failure) => failure.live));
      }
      await lease.check();
    }
    versionId = installed.versionId;
    next = installed.next;
    const { secretNames } = installed;
    status = await markDeployed(registry, plan.app.id, {
      versionId,
      manifest,
      actor: deployer.actor,
      email: deployer.email,
      source: release ? "release" : "cli",
      ...(release ? { release: installedRelease(release) } : {}),
      ...(secretNames ? { secretNames } : {}),
    });
    // The previous ids the manifest still lists stay served; the rest retire.
    previous = await syncPreviousIds(registry, plan.app.id, manifest.previousIds, Date.now());
    if (previous.retire.length > 0) {
      out.emit({
        type: "step",
        step: "app.rename",
        status: "ok",
        message: `${listed(previous.retire)} left previousIds, so ${listed(hostnamesOf(previous.rows, previous.retire))} ${previous.retire.length === 1 ? "is" : "are"} no longer served.`,
        data: { retired: previous.retire, hostnames: hostnamesOf(previous.rows, previous.retire) },
      });
    }
    // What the app still needs set, once its upload is on record: a
    // warning with the one command, said again under Next. The Gateway
    // records the app's setup state when it next evaluates it.
    await warnIfNeedsSetup({
      cf,
      db: registry,
      gateway: names,
      manifest,
      appId: manifest.id,
      organizationId: organization.id,
      secretNames,
      out,
      next,
      providers,
    });

    // 4. Bind and publish under the gateway's lease, the app's still held: a
    // delete in between would leave the Gateway binding a deleted app.
    rebound = await bindIfNeeded({
      cf,
      db: registry,
      databaseId,
      names,
      out,
      accountId,
      appId: manifest.id,
      workerName,
      interactive,
      seams: { ...options.reconcile, openRelease: gateway.openRelease, source: gateway.source },
      verb: LiveWaitVerb.Deploy,
    });
  } finally {
    try {
      if (!uploadedApp) await basin?.cancel();
    } finally {
      await lease.release();
    }
  }

  // Hostnames the gateway publishes changed: the new one of a rename, or a
  // previous one that retired or came back.
  const hostsChanged = renamed !== null || previous.retire.length > 0 || previous.restore.length > 0;

  // Then go live.
  const url = `https://${hostname}`;
  // A hostname the gateway doesn't publish never answers.
  const wait = !outsideBase && (options.waitForLive ?? true);
  out.emit({ type: "step", step: "app.finish", status: "ok" });
  if (wait) out.emit({ type: "step", step: "app.live", status: "start", message: "Checking your app" });
  const live = await awaitLive({
    wait,
    db: registry,
    appRowId: plan.app.id,
    appId: manifest.id,
    hostname,
    rebound,
    deployer,
    out,
    seams: options.live,
    message: `${manifest.id} is live at ${url}.`,
    verb: LiveWaitVerb.Deploy,
  });
  if (!live) {
    // An app live before this redeploy stays live; the rest go live on
    // their first visit (or, outside the base domain, never).
    const reason = outsideBase
      ? "outside-base"
      : wait
        ? undefined
        : "first-visit";
    out.emit(
      status === "active" && !outsideBase
        ? { type: "step", step: "app.live", status: "ok", message: `${manifest.id} is live at ${url}.`, data: { hostname, url } }
        : {
            type: "step",
            step: "app.live",
            status: "skip",
            message: `${manifest.id} isn't live yet: ${url}.`,
            data: { hostname, url, ...(reason ? { reason } : {}) },
          },
    );
  }
  // A renamed app's previous hostnames redirect page loads once its
  // hostname answers; until then they serve it in full.
  await finishMoves({
    db: registry,
    appRowId: plan.app.id,
    appId: manifest.id,
    hostname,
    rows: previous.rows,
    wait,
    out,
    seams: options.live,
  });
  // Behind Cloudflare Access, new or removed public routes are let through
  // by `access on`'s recipe, run again here only when this deploy changed
  // them or the hostnames they are served on.
  if (hostsChanged || publicSurfaceKey(plan.previousManifest) !== publicSurfaceKey(manifest)) {
    await updateAccessIfOn(
      {
        cf,
        createCf: options.createCf,
        out,
        accountId,
        gatewayUrl,
        worker: names.worker,
        hosted: install.deploymentMode === "hosted",
      },
      { what: `${manifest.id}'s public routes`, data: { appId: manifest.id } },
    );
  }
  if (outsideBase) {
    out.emit({
      type: "warning",
      code: "APP_HOST_OUTSIDE_BASE",
      step: "app.domain",
      message: `${hostname} isn't one label below ${install.appBaseDomain}\nThe Gateway only serves names directly under ${install.appBaseDomain}, so ${manifest.id} can't be reached.`,
    });
  }

  return {
    liveUrl: url,
    gatewayUrl,
    organizationId: organization.id,
    organizationName: organization.name,
    hostname,
    workerName,
    versionId,
    live: live || (status === "active" && !outsideBase),
    publicRoutes,
    next,
  };
}

/** The hostnames of the previous ids named, in their order. */
function hostnamesOf(rows: readonly PreviousIdRow[], ids: readonly string[]): string[] {
  return ids.map((id) => {
    const host = rows.find((row) => row.appSlug === id)?.hostname;
    return host ? `https://${host}` : id;
  });
}

/**
 * Rename the app `previousIds` names to the manifest's id, when that's what
 * this deploy is (lib/gateway/rename.ts decides, and refuses what isn't a
 * rename of exactly one app): show what moves, ask (`--yes` answers
 * for CI), then write it. Null when it's no rename.
 */
async function renameIfAsked({
  cf,
  registry,
  manifest,
  install,
  names,
  deployer,
  out,
  interactive,
  yes,
  confirm,
  gatewayUrl,
  source,
}: {
  cf: CfRunner;
  registry: D1Database;
  manifest: EveryAppCliManifest;
  install: Pick<InstallRecord, "appBaseDomain" | "liveDomains" | "liveAppWorkers" | "zoneId" | "zoneName">;
  names: GatewayNames;
  deployer: Deployer;
  out: EventSink;
  interactive: boolean;
  yes?: boolean;
  confirm?: Confirm;
  gatewayUrl: string;
  source: () => Promise<unknown>;
}): Promise<{
  renamed: RenamePlan | null;
  history: string[] | null;
  /** The new hostname's check, made before the rename was written. */
  renamedHost: Awaited<ReturnType<typeof checkAppHost>> | null;
}> {
  const planned = await planRenameFor(registry, {
    manifest,
    appBaseDomain: install.appBaseDomain,
    gatewayName: names.name,
  });
  if (!planned) return { renamed: null, history: null, renamedHost: null };
  // Nothing here answers to a previous id: a new app.
  if (planned.kind === "new") return { renamed: null, history: planned.previousIds, renamedHost: null };
  const { plan, organization } = planned;
  const { from } = plan;
  if (plan.app.scope === "shared") await assertMayRenameShared(registry, deployer, organization);
  // A prior interrupted deploy may still need to bind this Worker.
  if (!install.liveAppWorkers.includes(plan.app.workerName!)) await source();
  // The wildcard serves the new name unless an exact DNS record shadows it.
  const renamedHost = await checkAppHost({ cf, install, hostname: plan.app.hostname!, known: false });
  const lines = describeRename(plan, plan.app.workerName!);
  const data = {
    from: from.appSlug,
    to: plan.app.appSlug,
    fromHostname: from.hostname,
    hostname: plan.app.hostname,
    workerName: plan.app.workerName,
    resources: plan.resources,
    gatewayUrl,
  };
  out.emit({
    type: "step",
    step: "app.rename",
    status: "start",
    message: `${manifest.id} lists ${from.appSlug} under previousIds: this deploy renames ${from.appSlug} to ${manifest.id}
  ${lines.join("\n  ")}`,
    data,
  });
  await confirmUnlessYes({
    yes,
    interactive,
    confirm,
    question: `Rename ${from.appSlug} to ${manifest.id}?`,
    context: [
      `${manifest.id} lists ${from.appSlug} under previousIds, so this deploy renames ${from.appSlug} on ${gatewayUrl.replace(/^https:\/\//, "")}:`,
      ...lines.map((line) => `  ${line}`),
    ],
    unattended: `This deploy renames ${from.appSlug} to ${manifest.id} on ${gatewayUrl.replace(/^https:\/\//, "")}, which needs confirmation at a terminal, or --yes\nIts hostname becomes ${plan.app.hostname}; ${from.hostname} keeps working. Nothing was renamed or deployed.`,
    cancelled: "Nothing was renamed or deployed.",
    data,
  });
  await writeRename(registry, plan, Date.now());
  out.emit({
    type: "step",
    step: "app.rename",
    status: "ok",
    message: `Renamed ${from.appSlug} to ${manifest.id}: https://${plan.app.hostname}, with https://${from.hostname} serving it until the new hostname answers.`,
    data,
  });
  return { renamed: plan, history: null, renamedHost };
}

/**
 * After the upload is recorded: the manifest's settings against the
 * Gateway's names and the Worker's own. An app that needs setup gets an
 * APP_NEEDS_SETUP warning ("crm won't open until CONTEXT_API_KEY is set",
 * the first unmet setting's why under it) and one `next` entry with the
 * command that opens it (`everyapp configure <app>`). Nothing when the app declares nothing to set
 * (the Gateway's secrets aren't listed then). A list that fails leaves
 * its names unknown, which never blocks: with the Gateway's unlisted, a
 * secret of the app's own that is known to be unset still warns. Returns
 * the setup, for the state on the app's row.
 */
async function warnIfNeedsSetup({
  cf,
  db,
  gateway,
  manifest,
  appId,
  organizationId,
  secretNames,
  out,
  next,
  providers,
}: {
  cf: CfRunner;
  /** The Gateway's database: the OAuth clients pasted under Manage workspace → Providers, and the Composio switch. */
  db: D1Database;
  /** The Gateway's names: its Worker holds the settings. */
  gateway: GatewayNames;
  manifest: EveryAppCliManifest;
  appId: string;
  /** The app's organization: its Composio switch counts. */
  organizationId: string;
  secretNames: string[] | null;
  out: EventSink;
  next: DeployAppResult["next"];
  /** The catalog and the Gateway's registered providers. */
  providers: ProviderRegistry;
}): Promise<AppSetup> {
  // Nothing to set: ready, with nothing to list.
  if (!declaresSettings(manifest, providers)) {
    return appSetupFrom({ manifest, appId, gatewayNames: [], secretNames: [], lookup: providers }).setup;
  }
  const [gatewayNames, pasted, composio] = await Promise.all([
    listGatewaySecretNames(cf, gateway).catch(() => null),
    readUploadedClients(db).catch(() => null),
    listsComposioProvider(manifest) ? composioOrganizations(db).catch(() => null) : new Set<string>(),
  ]);
  const { setup } = appSetupFrom({
    manifest,
    appId,
    gatewayNames,
    secretNames,
    lookup: providers,
    ...(pasted && composio
      ? {
          oauthReady: oauthProvidersSetUp({
            manifest,
            lookup: providers,
            gatewayNames,
            pasted,
            composioOn: composio.has(organizationId),
          }),
        }
      : {}),
  });
  if (setup.ready || !setup.command) return setup;
  const names = namesToSet(setup);
  const why = setup.unmet.find((setting) => setting.why);
  out.emit({
    type: "warning",
    code: "APP_NEEDS_SETUP",
    step: "app.secrets",
    message: [
      `${appId} won't open until ${listed(names)} ${names.length === 1 ? "is" : "are"} set`,
      ...(why ? [describeUnmet(why)[0]!] : []),
    ].join("\n"),
    data: { setup },
  });
  next.push({ command: setup.command.command, note: `asks for each; ${appId} opens once they are set` });
  return setup;
}

function warnUnrevokedSinkTokens(out: EventSink, appId: string, live: Array<{ id: string; error: unknown }>): void {
  if (live.length === 0) return;
  out.emit({
    type: "warning",
    code: "PIPELINE_TOKEN_NOT_REVOKED",
    message: `${appId} is deployed, but ${live.length === 1 ? "a token of a pipeline it no longer declares" : `${live.length} tokens of pipelines it no longer declares`} couldn't be revoked, and may still be live\n${errorMessage(live[0]!.error)}`,
    data: {
      fix: "deploy again to revoke them, or revoke them in Cloudflare → Account API tokens",
      tokens: live.map((revoke) => revoke.id),
    },
  });
}

/**
 * The manifest against the Gateway's registry, once connected (the load
 * before it accepted any well-formed capability id): an id neither the
 * catalog nor the Gateway's registered providers have is
 * CAPABILITY_UNKNOWN, naming the command that registers one; then the
 * strict validator with the registry, which checks a registered
 * provider's entry as a catalog one's (the access it offers) and refuses
 * an app secret a registered provider holds, in the words it refuses a
 * catalog key in (INVALID_MANIFEST).
 */
function checkCapabilitiesOffered(
  manifest: EveryAppCliManifest,
  providers: CapabilityLookup,
  gatewayUrl: string,
): void {
  // The AI providers under `providers` too: the catalog's `ai` entries and
  // the registered `ai` rows (an OpenAI-compatible spec).
  const unknownProviders = providerIds(manifest).filter((id) => providers.get(id)?.mode !== "ai");
  if (unknownProviders.length > 0) {
    const offered = providers.ids().filter((id) => providers.get(id)?.mode === "ai" && !("kind" in providers.get(id)!));
    throw new EveryAppError(
      "CAPABILITY_UNKNOWN",
      [
        `${manifest.id} lists ${listed(unknownProviders)} under providers, which ${gatewayUrl.replace(/^https:\/\//, "")} doesn't offer as a model provider`,
        `Neither the built-in catalog nor the providers registered on this Gateway ${unknownProviders.length === 1 ? "has it" : "have them"}. It offers: ${offered.join(", ")}.`,
      ].join("\n"),
      {
        fix: `register ${unknownProviders.length === 1 ? "it" : "each"} with ${CLI} provider add <spec.json> (an OpenAI-compatible provider is a spec with mode "ai"; or fix the id in everyapp.config.ts), then deploy again`,
        data: { unknown: unknownProviders, offered },
      },
    );
  }
  const unknown = Object.keys(manifest.capabilities ?? {}).filter((id) => !providers.get(id));
  if (unknown.length > 0) {
    const offered = capabilityIdsOf(providers);
    throw new EveryAppError(
      "CAPABILITY_UNKNOWN",
      [
        `${manifest.id} lists ${listed(unknown)} under capabilities, which ${gatewayUrl.replace(/^https:\/\//, "")} doesn't offer`,
        `Neither the built-in catalog nor the providers registered on this Gateway ${unknown.length === 1 ? "has it" : "have them"}. It offers: ${offered.join(", ")}.`,
      ].join("\n"),
      {
        fix: `register ${unknown.length === 1 ? "it" : "each"} with ${CLI} provider add <spec.json or https URL> (or fix the id in everyapp.config.ts), then deploy again`,
        data: { unknown, offered },
      },
    );
  }
  validateManifestStrict(manifest, { capabilities: providers });
}

function releasePrismaRefused(manifest: EveryAppCliManifest): EveryAppError {
  return new EveryAppError(
    "RELEASE_MIGRATIONS_UNSUPPORTED",
    `${manifest.id} can't be installed from this release because it uses Prisma migrations`,
    { fix: "ask the maintainer to publish a release with supported migrations" },
  );
}

/** Returns the restore point saved before the database changed, if one was. */
async function migrate({
  cf,
  out,
  cwd,
  manifest,
  resources,
  accountId,
  registry,
  workerName,
  restoreCommand,
  appSecrets,
  releaseMigrations,
  drizzleKit,
  postgres,
  prisma,
}: {
  cf: CfRunner;
  out: EventSink;
  cwd: string;
  manifest: EveryAppCliManifest;
  resources: InstallTarget["resources"];
  accountId: string;
  /** Where the restore point is recorded. */
  registry: D1Database;
  workerName: string;
  /** How a person restores it. */
  restoreCommand: string;
  appSecrets: AppSecrets;
  releaseMigrations: { migrations: readonly DrizzleMigration[]; migrationsTable: DrizzleMigrationsTable } | null;
  drizzleKit?: MigrationCliRunner;
  postgres?: PostgresConnector;
  prisma?: MigrationCliRunner;
}): Promise<Rollback | null> {
  if (manifest.migrations?.dialect === "postgresql") {
    await migratePostgresDatabase({ out, cwd, manifest, appSecrets, releaseMigrations, drizzleKit, postgres, prisma });
    return null;
  }
  const bindings = manifest.resources?.d1 ?? [];
  if (bindings.length === 0) return null;
  const binding = resolveMigrationBinding(bindings, manifest.migrations);
  const databaseId = resources.d1?.[binding]?.id;
  const dir = path.resolve(cwd, migrationsDir(manifest));
  if (!databaseId || !(await directoryExists(dir))) {
    skipMigrations(out);
    return null;
  }
  out.emit({
    type: "step",
    step: "app.migrations",
    status: "start",
    message: "Migrating the database...",
  });
  const result = await migrateRemoteD1({
    cf,
    databaseId,
    accountId,
    dir,
    registry,
    target: appRestoreTarget(workerName),
    restoreCommand,
  });
  out.emit({
    type: "step",
    step: "app.migrations",
    status: "ok",
    message: result.applied.length > 0
      ? `Applied ${result.applied.join(", ")}.${restorePointNote(result.rollback)}`
      : "The app's database is up to date.",
    data: migrationEventData(result),
  });
  return result.rollback;
}

/**
 * Postgres has no restore point to offer: its own backups are the way
 * back. drizzle-kit runs when the migrations directory is there; Prisma
 * finds its migrations through its config, so its run is skipped only for
 * a `dir` the manifest names that is missing.
 */
async function migratePostgresDatabase({
  out,
  cwd,
  manifest,
  appSecrets,
  releaseMigrations,
  drizzleKit,
  postgres,
  prisma,
}: {
  out: EventSink;
  cwd: string;
  manifest: EveryAppCliManifest;
  appSecrets: AppSecrets;
  releaseMigrations: { migrations: readonly DrizzleMigration[]; migrationsTable: DrizzleMigrationsTable } | null;
  drizzleKit?: MigrationCliRunner;
  postgres?: PostgresConnector;
  prisma?: MigrationCliRunner;
}): Promise<void> {
  const engine = manifest.migrations?.engine === "prisma" ? "prisma" : "drizzle";
  const dir = engine === "drizzle" ? migrationsDir(manifest) : manifest.migrations?.dir;
  if (dir !== undefined && !(await directoryExists(path.resolve(cwd, dir)))) {
    skipMigrations(out);
    return;
  }
  out.emit({
    type: "step",
    step: "app.migrations",
    status: "start",
    message: "Migrating the Postgres database...",
    data: { dialect: "postgresql", engine },
  });
  const migration = {
    cwd,
    // Checked before anything was created (deploySteps).
    databaseUrl: appSecrets[POSTGRES_URL_VARIABLE]!,
    config: manifest.migrations?.config,
  };
  if (releaseMigrations) {
    const { applied } = await applyDrizzlePostgresMigrations({
      ...releaseMigrations,
      databaseUrl: migration.databaseUrl,
      ...(postgres ? { connect: postgres } : {}),
    });
    out.emit({
      type: "step",
      step: "app.migrations",
      status: "ok",
      message: applied.length > 0
        ? `Applied ${applied.join(", ")} to the app's Postgres database.`
        : "The app's Postgres database is up to date.",
      data: { dialect: "postgresql", engine, applied },
    });
    return;
  }
  // Prisma names the migrations it applied; drizzle-kit doesn't say.
  let applied: string[] | undefined;
  if (engine === "prisma") {
    applied = await migratePrismaPostgres({ ...migration, ...(prisma ? { run: prisma } : {}) });
  } else {
    await migratePostgres({ ...migration, ...(drizzleKit ? { run: drizzleKit } : {}) });
  }
  out.emit({
    type: "step",
    step: "app.migrations",
    status: "ok",
    message: `Migrated the app's Postgres database (${engine === "prisma" ? "prisma migrate deploy" : "drizzle-kit migrate"}).`,
    data: { dialect: "postgresql", engine, ...(applied ? { applied } : {}) },
  });
}

/** The app has no migrations to apply. */
function skipMigrations(out: EventSink): void {
  out.emit({
    type: "step",
    step: "app.migrations",
    status: "skip",
    message: "No migrations to apply.",
  });
}
