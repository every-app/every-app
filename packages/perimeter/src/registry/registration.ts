import { r2BindingsOf } from "@every-app/sdk/cloudflare/sentinel";
/**
 * The app registry's write rules, shared by everything that registers,
 * deploys or deletes an app: the CLI, which writes the gateway's D1 itself
 * in self-host (ADR-0003), and a hosted control plane later. Pure functions
 * over rows the caller reads and writes; no I/O, so they run in Workers and
 * in Node alike.
 *
 *   planRegistration ─▶ pending ─▶ markDeployedUpdate ─▶ binding ─▶ active
 *
 * `pending` apps are never bound (their Worker may not exist yet). A
 * `binding` app's Worker is uploaded, and the gateway makes it `active` on
 * the first request that reaches it over a service binding. Names are
 * assigned once, at first registration: the Worker `every-<orgKey>-<appId>`,
 * its D1, KV and R2 resources after it (`every-<orgKey>-<appId>--<binding>`), and
 * the hostname, `<appId>.<base>` for the install's own organization and
 * `<appId>-<orgKey>.<base>` for any other. Deleted apps keep their row (a
 * tombstone), so their names stay taken. A rename ({@link planRename})
 * changes an app's id and hostname and nothing else: its row, Worker and
 * resources stay, and the old id and hostname are recorded as a previous
 * id (`app_previous_ids`), whose hostname is served until it is retired. A `shared` app (a first-party app
 * every organization's members may open, on the hosted gateway) is only
 * ever the install organization's, the platform organization there, and
 * keeps its scope for good.
 */
import { PROVIDER_APP_TIER } from "@every-app/sdk/internal";
import type { AppScope, Tier } from "./apps";
import {
  bucketNameFor,
  DISPATCH_APP_TOOLS_PROBLEM,
  isRegistryWorkerName,
  isReservedAppId,
  ManifestError,
  MAX_BUCKET_NAME_LENGTH,
  MAX_ORG_KEY_LENGTH as ORG_KEY_MAX_LENGTH,
  MAX_WORKER_NAME_LENGTH,
  registryWorkerNameFor,
  RESOURCE_SEPARATOR,
  resourceNameFor,
  validateManifest,
  validateManifestStrict,
  type Manifest,
} from "../manifest/manifest";

/** The status of a deleted app's tombstone row. */
export const DELETED_APP_STATUS = "deleted";

/**
 * An `apps` row as the rules read and write it: its columns in camelCase
 * (`app_slug` is `appSlug`, `deployed_by_actor` is `deployedByActor`), with
 * `deployed_at` in epoch milliseconds and `everyone` as a boolean.
 */
export interface AppRow {
  id: string;
  organizationId: string;
  appSlug: string;
  name: string;
  description: string;
  hostname: string | null;
  workerName: string | null;
  tier: string;
  /** `org` or `shared` (./apps.ts). */
  scope: string;
  /** JSON of the manifest the live code was built from. */
  manifest: string | null;
  /** JSON string[] of the app Worker's secret names as the CLI last recorded them; null: never. */
  secretNames?: string | null;
  status: string;
  versionId: string | null;
  deployedAt: number | null;
  deployedByActor: string | null;
  /**
   * "Available to everyone": every member of the organization opens it.
   * Owners and admins open every app; anyone else needs this, a person
   * grant (`user_app_access`) or a group's.
   */
  everyone: boolean;
}

/** The row holding a hostname or Worker name, tombstones included. */
export type AppNameOwner = Pick<
  AppRow,
  "organizationId" | "appSlug" | "hostname" | "workerName"
>;

/** The D1 databases, KV namespaces and R2 buckets for an app's bindings, by binding. */
export type AppResources = {
  d1: Record<string, string>;
  kv: Record<string, string>;
  r2: Record<string, string>;
};

export type RegistrationErrorCode =
  | "RESERVED_APP_ID"
  | "INVALID_APP_ID"
  | "INVALID_MANIFEST"
  | "INVALID_APP_HOSTNAME"
  | "INVALID_WORKER_NAME"
  | "HOSTNAME_TAKEN"
  | "WORKER_NAME_TAKEN"
  | "RESOURCE_NAME_CONFLICT"
  | "ORG_KEY_UNAVAILABLE"
  | "APP_NOT_FOUND"
  | "APP_NOT_REGISTERED"
  | "SHARED_APP_NOT_PLATFORM"
  | "APP_SCOPE_MISMATCH"
  | "APP_TIER_MISMATCH"
  | "PROVIDER_APP_UNKNOWN"
  | "REMOTE_MCP_INVALID"
  | "REMOTE_MCP_URL_REFUSED"
  | "REMOTE_MCP_EXISTS"
  | "REMOTE_MCP_PROVIDER_HOST"
  | "APP_ID_RENAMED"
  | "RENAME_TARGET_EXISTS"
  | "RENAME_UNSUPPORTED";

/** A registration the rules refuse, with the HTTP status a server answers. */
export class RegistrationError extends Error {
  readonly status: number;
  readonly code: RegistrationErrorCode;

  constructor({
    status,
    code,
    message,
  }: {
    status: number;
    code: RegistrationErrorCode;
    message: string;
  }) {
    super(message);
    this.name = "RegistrationError";
    this.status = status;
    this.code = code;
  }
}

const DNS_LABEL_PATTERN = /^(?=.{1,63}$)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
const ORG_KEY_ATTEMPTS = 50;

/** The `[a-z0-9]`, at most 12 characters, an organization's key starts as. */
export function orgKeyBaseFor(slug: string): string {
  return (
    slug
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "")
      .slice(0, ORG_KEY_MAX_LENGTH) || "org"
  );
}

/**
 * The keys to try, in order, for an organization that has none: its slug's
 * letters and digits, then the same with 2, 3, … on the end (still at most
 * 12 characters). The caller claims the first one no other organization
 * holds (`organization_keys` is unique on both columns) and keeps it for
 * good; when all are taken it fails with `ORG_KEY_UNAVAILABLE`.
 */
export function orgKeyCandidates(organizationSlug: string): string[] {
  const base = orgKeyBaseFor(organizationSlug);
  return Array.from({ length: ORG_KEY_ATTEMPTS }, (_, index) => {
    const suffix = index === 0 ? "" : String(index + 1);
    return `${base.slice(0, ORG_KEY_MAX_LENGTH - suffix.length)}${suffix}`;
  });
}

function hostLabel(label: string, parts: string): string {
  const appLabel = label.trim().toLowerCase();
  if (!DNS_LABEL_PATTERN.test(appLabel)) {
    throw new RegistrationError({
      status: 400,
      code: "INVALID_APP_HOSTNAME",
      message: `${parts} must form a valid DNS label of at most 63 characters; received "${appLabel}".`,
    });
  }
  return appLabel;
}

export interface AppNamesInput {
  appSlug: string;
  /** The organization's key (claim one from {@link orgKeyCandidates} first). */
  orgKey: string;
  /** Whether the app's organization is the install's own (the owner's). */
  isInstallOrganization: boolean;
  /** The install's base domain (`APP_BASE_DOMAIN`), e.g. `apps.example.com`. */
  appBaseDomain: string;
  /** The organization's row for this app id, tombstones included. */
  existingApp: Pick<AppRow, "hostname" | "workerName"> | null;
  /**
   * The Gateway's name (manifest/gatewayNames.ts; the Worker's
   * EVERYAPP_GATEWAY_NAME): null or absent for the default Gateway. A named
   * Gateway's apps are `every-<name>--<orgKey>-<appId>`, so two Gateways in
   * one Cloudflare account never share a Worker or a resource.
   */
  gatewayName?: string | null;
  /**
   * The ids the existing app had before a rename (its `app_previous_ids`
   * rows, retired ones included): its Worker is named after the first.
   */
  previousAppIds?: readonly string[];
}

/**
 * The Worker name and hostname an app registers under: the ones its row
 * already has, else the ones the naming rules give it. The caller looks up
 * who holds them (`hostnameOwner`, `workerNameOwner`) before
 * {@link planRegistration}.
 */
export function appNames(input: AppNamesInput): {
  workerName: string;
  hostname: string;
} {
  const { appSlug, orgKey } = input;
  if (isReservedAppId(appSlug)) {
    // "everyapp" prefixes the gateway's own MCP tools.
    throw new RegistrationError({
      status: 400,
      code: "RESERVED_APP_ID",
      message: `The app id "${appSlug}" is reserved for the platform.`,
    });
  }
  if (appSlug.includes(RESOURCE_SEPARATOR)) {
    throw new RegistrationError({
      status: 400,
      code: "INVALID_APP_ID",
      message: `App id "${appSlug}" can't contain "${RESOURCE_SEPARATOR}": it separates an app's Worker name from its resources' names. Choose another id.`,
    });
  }

  const gatewayName = input.gatewayName ?? null;
  const workerName =
    input.existingApp?.workerName ??
    registryWorkerNameFor({ appId: appSlug, orgKey, gatewayName });
  const base = input.appBaseDomain.trim().toLowerCase().replace(/\.$/, "");
  const hostname =
    input.existingApp?.hostname ??
    `${
      input.isInstallOrganization
        ? hostLabel(appSlug, "The app id")
        : hostLabel(`${appSlug}-${orgKey}`, "The app id and organization key")
    }.${base}`;

  if (
    !isRegistryWorkerName({
      appId: appSlug,
      orgKey,
      workerName,
      gatewayName,
      previousAppIds: input.previousAppIds,
    })
  ) {
    throw new RegistrationError({
      status: 400,
      code: "INVALID_WORKER_NAME",
      message:
        workerName.length > MAX_WORKER_NAME_LENGTH
          ? `App id "${appSlug}" is too long: its Worker name "${workerName}" would exceed ${MAX_WORKER_NAME_LENGTH} characters.`
          : `App id "${appSlug}" can't be registered: its Worker would be "${workerName}", which is reserved for the gateway or isn't the app's own.`,
    });
  }
  return { workerName, hostname };
}

/**
 * A manifest a registration writes: strict, as the CLI checked it (a
 * provider the Gateway registered is checked against its registry there).
 */
function validateRegistryManifest(
  raw: unknown,
  appSlug: string,
  { tier, scope }: { tier?: string; scope?: string },
): Manifest {
  let manifest: Manifest;
  try {
    manifest = validateManifestStrict(raw, { unknownCapabilities: "accept" });
  } catch (error) {
    throw new RegistrationError({
      status: 400,
      code: "INVALID_MANIFEST",
      message:
        error instanceof ManifestError ? error.message : "Invalid manifest",
    });
  }
  if (manifest.id !== appSlug) {
    throw new RegistrationError({
      status: 400,
      code: "INVALID_MANIFEST",
      message: `manifest.id "${manifest.id}" does not match appId "${appSlug}"`,
    });
  }
  if (
    Object.keys(manifest.apps ?? {}).length &&
    (tier !== "service_binding" || scope !== "org")
  ) {
    throw new RegistrationError({
      status: 400,
      code: "INVALID_MANIFEST",
      message: DISPATCH_APP_TOOLS_PROBLEM,
    });
  }
  return manifest;
}

/** A stored manifest, or null when there is none or it no longer parses. */
export function parseStoredManifest(raw: string | null): Manifest | null {
  if (!raw) return null;
  try {
    return validateManifest(JSON.parse(raw));
  } catch {
    return null;
  }
}

function resourcesFor(
  workerName: string,
  manifest: Manifest | null,
): AppResources {
  const names = (
    bindings: readonly string[] | undefined,
    nameFor: (workerName: string, binding: string) => string = resourceNameFor,
  ) =>
    Object.fromEntries(
      (bindings ?? []).map((binding) => [
        binding,
        nameFor(workerName, binding),
      ]),
    );
  return {
    d1: names(manifest?.resources?.d1),
    kv: names(manifest?.resources?.kv),
    r2: names(r2BindingsOf(manifest?.resources?.r2), bucketNameFor),
  };
}

/**
 * The resources a registered app's bindings use, from its row: what a purge
 * deletes (only those the resource ledger records as the app's own).
 */
export function appResources(
  app: Pick<AppRow, "workerName" | "manifest">,
): AppResources {
  if (!app.workerName) return { d1: {}, kv: {}, r2: {} };
  return resourcesFor(app.workerName, parseStoredManifest(app.manifest));
}

const RESOURCE_LABELS: Record<keyof AppResources, string> = {
  d1: "D1 database",
  kv: "KV namespace",
  r2: "R2 bucket",
};

/**
 * Cloudflare's rule for an R2 bucket's name: lowercase letters, digits and
 * hyphens, starting and ending with a letter or digit.
 */
const BUCKET_NAME = /^[a-z0-9][a-z0-9-]*[a-z0-9]$/;

/**
 * Two bindings of one kind that would share a database, namespace or
 * bucket, or a bucket name Cloudflare refuses.
 */
function assertDistinctResources(resources: AppResources): void {
  for (const [kind, names] of Object.entries(resources) as Array<
    [keyof AppResources, Record<string, string>]
  >) {
    const seen = new Map<string, string>();
    for (const [binding, name] of Object.entries(names)) {
      const other = seen.get(name);
      if (other !== undefined) {
        throw new RegistrationError({
          status: 400,
          code: "RESOURCE_NAME_CONFLICT",
          message: `Bindings ${other} and ${binding} would share the ${RESOURCE_LABELS[kind]} "${name}". Rename one of them in everyapp.config.ts.`,
        });
      }
      if (
        kind === "r2" &&
        (name.length > MAX_BUCKET_NAME_LENGTH || !BUCKET_NAME.test(name))
      ) {
        throw new RegistrationError({
          status: 400,
          code: "INVALID_MANIFEST",
          message: `resources.r2: ${binding} would be the R2 bucket "${name}", which Cloudflare refuses (at most ${MAX_BUCKET_NAME_LENGTH} lowercase letters, digits and hyphens, starting and ending with a letter or digit). Rename the binding in everyapp.config.ts.`,
        });
      }
      seen.set(name, binding);
    }
  }
}

export interface RegistrationInput {
  organizationId: string;
  isInstallOrganization: boolean;
  /**
   * `shared` registers a first-party app for every organization (only the
   * install organization's), `org` the organization's own. Unset keeps the
   * scope of the app's row, so a redeploy (`secret set`, a plain `deploy`)
   * keeps its shape; a new app is `org`.
   */
  scope?: AppScope;
  /**
   * How the gateway reaches the app: `dispatch` for a third-party app in
   * the hosted gateway's dispatch namespace (the deploy API), otherwise a
   * service binding. A registered app keeps its tier: asking for another
   * is refused, tombstones included.
   */
  tier?: Tier;
  appSlug: string;
  name: string;
  description: string;
  /** The manifest the deploy builds from (`everyapp.config.ts`). */
  manifest: unknown;
  appBaseDomain: string;
  /** The organization's key; see {@link orgKeyCandidates}. */
  orgKey: string;
  /** The organization's row for this app id, tombstones included. */
  existingApp: AppRow | null;
  /** The row holding {@link appNames}' hostname, tombstones included. */
  hostnameOwner: AppNameOwner | null;
  /** The row holding {@link appNames}' Worker name, tombstones included. */
  workerNameOwner: AppNameOwner | null;
  /** The Gateway's name (manifest/gatewayNames.ts): null or absent for the default Gateway. */
  gatewayName?: string | null;
  /** The existing app's previous ids, retired ones included (see {@link AppNamesInput}). */
  previousAppIds?: readonly string[];
  /**
   * The organization's previous-id row for this app id: set when the id
   * was another app's before it was renamed. A new app can't take it (the
   * renamed app's Worker is still named after it).
   */
  previousIdOwner?: PreviousIdRow | null;
}

export interface RegistrationPlan {
  /**
   * `new`: insert `app`. `revived`: a deleted app's own organization deploys
   * it again; update its tombstone to `app`. Both start `pending`. `existing`: update `app`'s name and description; nothing else
   * changes until the new code is uploaded ({@link markDeployedUpdate}).
   */
  kind: "new" | "revived" | "existing";
  /** The whole row as it is to be written. */
  app: AppRow;
  resources: AppResources;
  /** The manifest of the code deployed before, to compare against. */
  previousManifest: Manifest | null;
  /** The Worker version the last deploy uploaded; null before the first. */
  versionId: string | null;
}

/**
 * Whether a newly registered app is available to everyone: a manifest with
 * `access: "everyone"`. Otherwise only the organization's owners and admins
 * open it, until an admin grants others. Redeploys never change it; admins
 * do, in the Gateway. A shared app is nobody's to grant: every member of
 * every organization opens it.
 */
function initialEveryone(scope: AppScope, manifest: Manifest): boolean {
  return scope !== "shared" && manifest.access === "everyone";
}

/**
 * Register an app, or a redeploy of one: check the rules against the rows
 * the caller read, and return what to write in one batch. A new app (or a
 * deleted one coming back) starts `pending` with the names the rules assign
 * it; a redeploy keeps its names, status and live manifest. A shared app is
 * the install organization's only, and an app's scope never changes: an
 * unset scope keeps the row's, and the same id asked for as the other scope
 * is refused, tombstones included (delete it and register another id).
 */
export function planRegistration(input: RegistrationInput): RegistrationPlan {
  const { existingApp } = input;
  // A row's scope the rules don't know is refused below, as a mismatch.
  const scope: AppScope =
    input.scope ?? (existingApp?.scope === "shared" ? "shared" : "org");
  if (
    existingApp &&
    (existingApp.organizationId !== input.organizationId ||
      existingApp.appSlug !== input.appSlug)
  ) {
    throw new Error("existingApp is another organization's or app's row.");
  }
  if (scope === "shared" && !input.isInstallOrganization) {
    throw new RegistrationError({
      status: 403,
      code: "SHARED_APP_NOT_PLATFORM",
      message: `Only the platform organization registers shared apps; "${input.appSlug}" can't be shared from another organization.`,
    });
  }
  if (existingApp && existingApp.scope !== scope) {
    throw new RegistrationError({
      status: 409,
      code: "APP_SCOPE_MISMATCH",
      message:
        existingApp.scope === "shared"
          ? `App "${input.appSlug}" is a shared app, not this organization's own. Deploy it without asking for another scope, or give the organization's own app an id of its own.`
          : `App "${input.appSlug}" is this organization's own app, not a shared one. Shared apps need an app id of their own.`,
    });
  }
  const tier: Tier = input.tier ?? "service_binding";
  if (tier === "dispatch" && scope === "shared") {
    // First-party apps are ours, in our account: never customer code.
    throw new RegistrationError({
      status: 400,
      code: "APP_TIER_MISMATCH",
      message: `A shared app is reached over a service binding; "${input.appSlug}" can't be deployed through the hosted deploy API.`,
    });
  }
  if (existingApp && existingApp.tier !== tier) {
    throw new RegistrationError({
      status: 409,
      code: "APP_TIER_MISMATCH",
      message:
        existingApp.tier === PROVIDER_APP_TIER
          ? `"${input.appSlug}" is the Gateway's MCP app of that name${existingApp.status === DELETED_APP_STATUS ? " (turned off)" : ""}; give this app an id of its own.`
          : existingApp.tier === "dispatch"
            ? `App "${input.appSlug}" is deployed through the hosted deploy API; deploy it the same way, or give this app an id of its own.`
            : `App "${input.appSlug}" is reached over a service binding, not deployed through the hosted deploy API; give the third-party app an id of its own.`,
    });
  }
  if (
    input.previousIdOwner &&
    input.previousIdOwner.appRowId !== existingApp?.id
  ) {
    throw new RegistrationError({
      status: 409,
      code: "APP_ID_RENAMED",
      message: `"${input.appSlug}" is a previous id of another app on this gateway (it was renamed), and stays that app's: its Worker is still named after it. Choose another id, or list "${input.appSlug}" under previousIds in the renamed app's everyapp.config.ts.`,
    });
  }
  // Reserved and malformed ids first, as appNames would refuse them.
  const names = appNames(input);
  const manifest = validateRegistryManifest(input.manifest, input.appSlug, {
    tier,
    scope,
  });
  const { workerName, hostname } = names;

  for (const [owner, column, name] of [
    [input.hostnameOwner, "hostname", hostname],
    [input.workerNameOwner, "workerName", workerName],
  ] as const) {
    if (owner && owner[column] !== name) {
      throw new Error(`The ${column} owner passed holds another ${column}.`);
    }
  }
  const ownedByAnother = (owner: AppNameOwner | null) =>
    owner !== null &&
    (owner.organizationId !== input.organizationId ||
      owner.appSlug !== input.appSlug);
  if (ownedByAnother(input.hostnameOwner)) {
    throw new RegistrationError({
      status: 409,
      code: "HOSTNAME_TAKEN",
      message: `The hostname "${hostname}" is already registered to another app on this gateway.`,
    });
  }
  if (ownedByAnother(input.workerNameOwner)) {
    throw new RegistrationError({
      status: 409,
      code: "WORKER_NAME_TAKEN",
      message: `The worker name "${workerName}" is already registered to another app on this gateway. Choose a different app id.`,
    });
  }

  const resources = resourcesFor(workerName, manifest);
  assertDistinctResources(resources);

  const common = {
    organizationId: input.organizationId,
    name: input.name,
    description: input.description,
    hostname,
    workerName,
  };
  const previous = {
    previousManifest: parseStoredManifest(existingApp?.manifest ?? null),
    versionId: existingApp?.versionId ?? null,
    resources,
  };

  if (existingApp && existingApp.status !== DELETED_APP_STATUS) {
    return {
      kind: "existing",
      app: { ...existingApp, ...common },
      ...previous,
    };
  }

  const appRowId = existingApp?.id ?? crypto.randomUUID();
  const started = {
    ...common,
    manifest: JSON.stringify(manifest),
    status: "pending",
    everyone: initialEveryone(scope, manifest),
  };
  return existingApp
    ? {
        kind: "revived",
        app: { ...existingApp, ...started },
        ...previous,
      }
    : {
        kind: "new",
        app: {
          id: appRowId,
          appSlug: input.appSlug,
          tier,
          scope,
          versionId: null,
          deployedAt: null,
          deployedByActor: null,
          ...started,
        },
        ...previous,
      };
}

/** The published release an install deployed, as far as it is known. */
export interface InstalledRelease {
  /** `https://github.com/<owner>/<repo>`; null for a file, or an address that isn't a GitHub release's. */
  repoUrl: string | null;
  /** The repository's release tag; null with no repository, or when GitHub didn't name it. */
  tag: string | null;
  /** The `sha256` in its release.json, which every installer checks its files against; not the archive's own digest. */
  sha256: string;
}

/** The columns {@link markDeployedUpdate} writes. */
export interface DeployedUpdate {
  manifest: string;
  versionId: string;
  /** Epoch milliseconds. */
  deployedAt: number;
  deployedByActor: string;
  status: string;
  releaseRepoUrl: string | null;
  releaseTag: string | null;
  releaseSha256: string | null;
  /** `versionId` again, when it came from a release: see `apps.release_version_id`. */
  releaseVersionId: string | null;
}

/**
 * A dispatch app may have no hostname: the hosted gateway names it on the
 * third-party domain only once one is set. It is uploaded and verified all
 * the same, and unreachable until then.
 */
type DeployableApp = Pick<
  AppRow,
  "appSlug" | "status" | "hostname" | "workerName"
> & { tier?: string; scope?: string };

function assertLiveApp(app: DeployableApp): void {
  if (app.status === DELETED_APP_STATUS) {
    throw new RegistrationError({
      status: 404,
      code: "APP_NOT_FOUND",
      message: `No app "${app.appSlug}" is registered for this organization.`,
    });
  }
  if (!app.workerName || (!app.hostname && app.tier !== "dispatch")) {
    throw new RegistrationError({
      status: 409,
      code: "APP_NOT_REGISTERED",
      message: `App "${app.appSlug}" has no Worker or hostname yet; deploy it again.`,
    });
  }
}

/**
 * The app's new Worker version is uploaded: record it with the manifest it
 * was built from (its route policy goes live now) and who deployed it (the
 * Cloudflare login's email, or `api-token:<account id>`). A new app moves on
 * to `binding`, for the gateway to activate; any other status stays. The
 * `release` it was installed from is recorded with it, and cleared by a
 * deploy that names none: the code is no longer that release's.
 */
export function markDeployedUpdate(
  app: DeployableApp,
  {
    versionId,
    manifest,
    actor,
    release = null,
    now = Date.now(),
  }: {
    versionId: string;
    manifest: unknown;
    actor: string;
    release?: InstalledRelease | null;
    now?: number;
  },
): DeployedUpdate {
  assertLiveApp(app);
  return {
    manifest: JSON.stringify(
      validateRegistryManifest(manifest, app.appSlug, app),
    ),
    versionId,
    deployedAt: now,
    deployedByActor: actor,
    status: app.status === "pending" ? "binding" : app.status,
    releaseRepoUrl: release?.repoUrl ?? null,
    releaseTag: release?.tag ?? null,
    releaseSha256: release?.sha256 ?? null,
    releaseVersionId: release ? versionId : null,
  };
}

/**
 * The columns that make an app a tombstone: unrouted and unlisted, its
 * names still reserved to its organization, no longer available to
 * everyone, and its email configuration (`email_senders`, `email_inbound`)
 * and recorded secret names gone, so a revived app starts without them. Null for an app that already
 * is one, so a resumed delete writes nothing. With it go, in the same
 * batch: everyone's `user_app_access` to it, the `user_access_tokens`
 * bound to it (revoked), its `app_tools` and `app_tool_catalogs` rows, its
 * `mcp_connection_apps` rows, and every organization's `org_app_settings`
 * row on it (a monthly cap), so a revived app starts uncapped.
 */
export function deleteUpdate(app: Pick<AppRow, "status">): {
  status: typeof DELETED_APP_STATUS;
  everyone: false;
  emailSenders: null;
  emailInbound: null;
  secretNames: null;
} | null {
  if (app.status === DELETED_APP_STATUS) return null;
  return {
    status: DELETED_APP_STATUS,
    everyone: false,
    emailSenders: null,
    emailInbound: null,
    secretNames: null,
  };
}

/**
 * An `app_previous_ids` row: an id (and its hostname) a registered app had
 * before a rename. The id stays the app's for good: its Worker, and every
 * resource named after it, still carry it. The hostname is served (page
 * loads redirect to the app's hostname now, once that answers) until the
 * row is retired, which a deploy does when the id leaves the manifest's
 * `previousIds`.
 */
export interface PreviousIdRow {
  organizationId: string;
  /** The previous id. */
  appSlug: string;
  appRowId: string;
  /** The hostname the app had under that id (unique across the gateway). */
  hostname: string;
  /** Epoch milliseconds. */
  renamedAt: number;
  /**
   * Epoch milliseconds: when the app's new hostname first answered, from
   * which page loads here redirect there. Null until then: the previous
   * hostname serves the app in full.
   */
  movedAt: number | null;
  /** Epoch milliseconds; null while the hostname is served. */
  retiredAt: number | null;
}

export interface RenameInput {
  /** The registered app the rename moves: the row of one of the manifest's `previousIds`. */
  app: AppRow;
  /** The id it moves to: the manifest's `id`. */
  toSlug: string;
  /** The manifest the deploy builds from: its `id` must be `toSlug`. */
  manifest: unknown;
  isInstallOrganization: boolean;
  appBaseDomain: string;
  orgKey: string;
  gatewayName?: string | null;
  /** The app's previous-id rows, retired ones included. */
  previousIds: readonly PreviousIdRow[];
  /** The organization's `apps` row for `toSlug`, tombstones included. */
  toSlugApp: Pick<AppRow, "appSlug" | "status"> | null;
  /** The organization's previous-id row for `toSlug`, any app's. */
  toSlugPreviousId: PreviousIdRow | null;
  /** The `apps` row holding the new hostname, tombstones included. */
  hostnameOwner: AppNameOwner | null;
  /** The previous-id row holding the new hostname, any app's. */
  hostnamePreviousOwner: PreviousIdRow | null;
  now?: number;
}

export interface RenamePlan {
  /** The row as it is to be written: its id and hostname the new ones, all else kept. */
  app: AppRow;
  /** What the app was: its id and hostname, now a previous id. */
  from: { appSlug: string; hostname: string };
  /** The previous-id row to insert for {@link from}. */
  previousId: PreviousIdRow;
  /**
   * The app's own previous-id rows the new id or hostname takes back (an
   * app renamed back to an id it had): deleted in the same batch.
   */
  reclaimed: PreviousIdRow[];
  /** The resources its bindings use: the same as before, named after its Worker. */
  resources: AppResources;
}

/**
 * Rename a registered app (docs/design/2026-11-app-rename.md): give it the
 * id `toSlug` and the hostname the naming rules give that id, and record
 * its old id and hostname as a previous id. Its row keeps its primary key,
 * so everything the gateway holds for it (who opens it, tokens, OAuth
 * connections, tools, caps, usage, events) stays with it, and its Worker
 * name, so its resources and secrets do. The new id must be free in the
 * organization (no app, tombstones included, and no other app's previous
 * id); renaming back to one of the app's own previous ids takes that id
 * back. Only an app reached over a service binding is renamed here: a
 * dispatch app's Worker must carry its id (getAppFetcher.ts).
 */
export function planRename(input: RenameInput): RenamePlan {
  const { app, toSlug } = input;
  if (app.status === DELETED_APP_STATUS) {
    throw new RegistrationError({
      status: 404,
      code: "APP_NOT_FOUND",
      message: `No app "${app.appSlug}" is registered for this organization.`,
    });
  }
  if (!app.workerName || !app.hostname) {
    throw new RegistrationError({
      status: 409,
      code: "APP_NOT_REGISTERED",
      message: `App "${app.appSlug}" has no Worker or hostname yet; deploy it under its id first, then rename it.`,
    });
  }
  if (app.tier !== "service_binding") {
    throw new RegistrationError({
      status: 409,
      code: "RENAME_UNSUPPORTED",
      message: `App "${app.appSlug}" is ${app.tier === "dispatch" ? "deployed through the hosted deploy API" : `a ${app.tier} app`}, which can't be renamed: its Worker must carry its id.`,
    });
  }
  if (input.toSlugApp) {
    throw new RegistrationError({
      status: 409,
      code: "RENAME_TARGET_EXISTS",
      message:
        input.toSlugApp.status === DELETED_APP_STATUS
          ? `"${toSlug}" was an app on this gateway that was deleted, and its id stays reserved; rename "${app.appSlug}" to another id.`
          : `"${toSlug}" is already an app on this gateway, so "${app.appSlug}" can't be renamed to it. Two apps can't be merged: rename to another id, or delete one of them first.`,
    });
  }
  if (input.toSlugPreviousId && input.toSlugPreviousId.appRowId !== app.id) {
    throw new RegistrationError({
      status: 409,
      code: "RENAME_TARGET_EXISTS",
      message: `"${toSlug}" is a previous id of another app on this gateway, and stays that app's; rename "${app.appSlug}" to another id.`,
    });
  }
  const previousAppIds = [
    app.appSlug,
    ...input.previousIds.map((row) => row.appSlug),
  ];
  // Reserved and malformed ids first, as in planRegistration.
  const names = appNames({
    appSlug: toSlug,
    orgKey: input.orgKey,
    isInstallOrganization: input.isInstallOrganization,
    appBaseDomain: input.appBaseDomain,
    // The Worker stays; the hostname is the new id's.
    existingApp: { workerName: app.workerName, hostname: null },
    gatewayName: input.gatewayName,
    previousAppIds,
  });
  const manifest = validateRegistryManifest(input.manifest, toSlug, app);
  const { hostname } = names;
  for (const [owner, column] of [
    [input.hostnameOwner, "hostname"],
    [input.hostnamePreviousOwner, "hostname"],
  ] as const) {
    if (owner && owner[column] !== hostname) {
      throw new Error("The hostname owner passed holds another hostname.");
    }
  }
  const ownHostname =
    input.hostnamePreviousOwner?.appRowId === app.id ||
    (input.hostnameOwner?.organizationId === app.organizationId &&
      input.hostnameOwner.appSlug === app.appSlug);
  if ((input.hostnameOwner || input.hostnamePreviousOwner) && !ownHostname) {
    throw new RegistrationError({
      status: 409,
      code: "HOSTNAME_TAKEN",
      message: `The hostname "${hostname}" is already registered to another app on this gateway, so "${app.appSlug}" can't be renamed to "${toSlug}".`,
    });
  }
  if (hostname === app.hostname) {
    // Only the id would change: the old hostname would be its own alias.
    throw new RegistrationError({
      status: 409,
      code: "RENAME_UNSUPPORTED",
      message: `"${app.appSlug}" is served at ${hostname} already, which the rename would keep; nothing to move.`,
    });
  }

  const now = input.now ?? Date.now();
  return {
    app: { ...app, appSlug: toSlug, hostname },
    from: { appSlug: app.appSlug, hostname: app.hostname },
    previousId: {
      organizationId: app.organizationId,
      appSlug: app.appSlug,
      appRowId: app.id,
      hostname: app.hostname,
      renamedAt: now,
      movedAt: null,
      retiredAt: null,
    },
    reclaimed: input.previousIds.filter(
      (row) => row.appSlug === toSlug || row.hostname === hostname,
    ),
    resources: resourcesFor(app.workerName, manifest),
  };
}

/** What a deploy changes on an app's previous ids: see {@link previousIdChanges}. */
export interface PreviousIdChanges {
  /** Served now, no longer listed: their hostnames stop being served. */
  retire: string[];
  /** Retired, listed again: their hostnames are served again. */
  restore: string[];
  /** Listed, but none of this app's previous ids. */
  unknown: string[];
}

/**
 * An app's previous ids against the manifest's `previousIds`: a served one
 * the manifest dropped is retired (its hostname answers no more), a retired
 * one it lists again is served again, and one it lists that the app never
 * had is unknown, which the deploy refuses rather than guess at.
 */
export function previousIdChanges(
  rows: readonly PreviousIdRow[],
  listed: readonly string[] | undefined,
): PreviousIdChanges {
  const wanted = new Set(listed ?? []);
  const known = new Set(rows.map((row) => row.appSlug));
  return {
    retire: rows
      .filter((row) => row.retiredAt === null && !wanted.has(row.appSlug))
      .map((row) => row.appSlug),
    restore: rows
      .filter((row) => row.retiredAt !== null && wanted.has(row.appSlug))
      .map((row) => row.appSlug),
    unknown: [...wanted].filter((slug) => !known.has(slug)),
  };
}
