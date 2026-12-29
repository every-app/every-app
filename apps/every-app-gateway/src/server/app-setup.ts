/**
 * Whether an app has what it needs set, as the gateway sees it: its
 * manifest's providers, capabilities and secrets (the settings model,
 * `@every-app/sdk/internal` appSettings) against this Worker's own env
 * (the Gateway settings) and the secret names the CLI recorded on the
 * app's row (`apps.secret_names`). The app lists (`getMyApps`, Admin →
 * Apps) show it as "Needs setup" with the one command that opens it; the
 * perimeter refuses to open an app that isn't ready; the gateway's `/mcp`
 * leaves its tools out.
 *
 * Nothing here calls out. Email counts as configured by the gateway's own
 * rule (a sender that parses and a provider that is selectable), not by
 * its setting names alone. A dispatch-tier app isn't evaluated: its
 * providers and capabilities ride the platform's settings, which the
 * platform checks at deploy, not here.
 */
import { env } from "cloudflare:workers";
import {
  appSettings,
  appSetupOf,
  BUILTIN_PROVIDERS,
  CATALOG,
  evaluateAppSettings,
  featureEntries,
  manifestScopes,
  oauthProviderSetUp,
  providerIds,
  type AppSetting,
  type AppSettingsReport,
  type AppSetup,
  type OAuthClientCapability,
  type ProviderRegistry,
  PROVIDER_APP_TIER,
  remoteMcpOf,
  resolveAiDefault,
} from "@every-app/sdk/internal";

import { SETUP_CLI } from "@/server/setup-cli";

export { SETUP_CLI };

export interface AppSetupInput {
  /** The row's id, the version it runs and its recorded secret names: the cache key. */
  rowId: string;
  versionId: string | null;
  /** Parsed, or null when never recorded. */
  secretNames: string[] | null;
  appId: string;
  tier: string;
  /** The stored manifest: parsed, or its JSON. */
  manifest: unknown;
  /**
   * The organization whose Composio switch decides whether an OAuth
   * provider with no client is set up (docs/design/2026-11-composio.md):
   * the reader's, else the app's own. Absent, Composio counts as off.
   */
  organizationId?: string;
  /**
   * Whether whoever reads this can run the command: the app is their
   * organization's (a shared app seen from another organization is the
   * platform's to fix).
   */
  canFix: boolean;
}

export interface AppSetupDeps {
  /** The Gateway's settings by name (its env). */
  settings: Readonly<Record<string, unknown>>;
  /** The gateway's own email rule, read only for an app that lists email. */
  emailConfigured: () => Promise<boolean>;
  /**
   * Where a provider id is found: the catalog and this gateway's
   * registered providers (server/providers), whose unbound rows' settings
   * read as unset however the env holds them.
   */
  providers: () => Promise<ProviderRegistry>;
  /**
   * Whether the Gateway holds a usable client for an OAuth provider the
   * manifest lists: the Worker env's (while bound) or the one pasted under
   * Manage workspace → Providers (server/oauth/client.ts, the SDK's
   * `oauthClientSource`). The client comes either way, so the setting
   * names alone can't say.
   */
  oauthClientReady?: (
    providerId: string,
    capability: OAuthClientCapability,
    registry: ProviderRegistry,
  ) => Promise<boolean>;
  /** Whether the organization turned Composio on. Absent, it counts as off. */
  composioOn?: (organizationId: string) => Promise<boolean>;
}

/**
 * Whether each OAuth provider's client is held, per isolate for 30 s (as
 * the registry is): the gate reads it on every request to an app that lists
 * one, and a pasted client is a D1 read and an unseal.
 */
const CLIENT_HELD_TTL_MS = 30_000;
const clientsHeld = new Map<string, { ready: boolean; at: number }>();
/** Whether each organization turned Composio on, held the same way. */
const composioSwitches = new Map<string, { ready: boolean; at: number }>();

/** What `held` says, while it is under 30 s old. */
function heldReady(
  held: { ready: boolean; at: number } | undefined,
): boolean | undefined {
  return held && held.at > Date.now() - CLIENT_HELD_TTL_MS
    ? held.ready
    : undefined;
}

function clientHeldKey(providerId: string, registry: ProviderRegistry): string {
  return `${providerId}\0${registry.bound(providerId)}`;
}

async function readClientHeld(
  providerId: string,
  capability: OAuthClientCapability,
  registry: ProviderRegistry,
): Promise<boolean> {
  const { resolveOAuthClient } = await import("@/server/oauth/client");
  const client = await resolveOAuthClient({
    id: providerId,
    capability,
    env: env as never,
    lookup: registry,
  });
  const ready = client !== null;
  clientsHeld.set(clientHeldKey(providerId, registry), {
    ready,
    at: Date.now(),
  });
  return ready;
}

async function readComposioOn(organizationId: string): Promise<boolean> {
  const { OrgSettingsRepository } = await import(
    "@/server/repositories/OrgSettingsRepository"
  );
  const on = await OrgSettingsRepository.isComposioOn(organizationId);
  composioSwitches.set(organizationId, { ready: on, at: Date.now() });
  return on;
}

const emailConfigured = async () =>
  (await import("@/server/email/sendEmail")).isEmailConfigured();

const defaultDeps: AppSetupDeps = {
  settings: env as unknown as Readonly<Record<string, unknown>>,
  emailConfigured,
  providers: async () =>
    (await import("@/server/providers")).gatewayProviders(),
  oauthClientReady: async (providerId, capability, registry) =>
    heldReady(clientsHeld.get(clientHeldKey(providerId, registry))) ??
    readClientHeld(providerId, capability, registry),
  composioOn: async (organizationId) =>
    heldReady(composioSwitches.get(organizationId)) ??
    readComposioOn(organizationId),
};

/**
 * For the app lists and Manage workspace → Providers: the registry, the
 * clients held and the Composio switch as they stand now, each read once
 * for the request that makes these, past this isolate's 30 s and into it.
 * A change made on another isolate (a provider added, a client set or
 * removed, Composio switched) shows on the list that follows it, where the
 * gate's per-request reads catch up within the 30 s.
 */
export function currentAppSetupDeps(): AppSetupDeps {
  let registry: Promise<ProviderRegistry> | undefined;
  const held = new Map<string, Promise<boolean>>();
  const switches = new Map<string, Promise<boolean>>();
  return {
    settings: defaultDeps.settings,
    emailConfigured,
    providers: () =>
      (registry ??= import("@/server/providers").then((providers) =>
        providers.readGatewayProviders(),
      )),
    oauthClientReady: (providerId, capability, lookup) => {
      const key = clientHeldKey(providerId, lookup);
      let ready = held.get(key);
      if (!ready) {
        ready = readClientHeld(providerId, capability, lookup);
        held.set(key, ready);
      }
      return ready;
    },
    composioOn: (organizationId) => {
      let on = switches.get(organizationId);
      if (!on) {
        on = readComposioOn(organizationId);
        switches.set(organizationId, on);
      }
      return on;
    },
  };
}

/** A change to an organization's Composio switch is read at once in this isolate. */
export function forgetComposioSwitch(organizationId: string): void {
  composioSwitches.delete(organizationId);
}

const REPORTS_MAX_ENTRIES = 500;
/** Per isolate, by row, version and recorded names: env changes mean a new version and fresh isolates. */
const reports = new Map<string, AppSettingsReport>();

export function resetAppSetupCacheForTests(): void {
  reports.clear();
  clientsHeld.clear();
  composioSwitches.clear();
}

function cacheKey(input: AppSetupInput): string {
  const names =
    input.secretNames === null
      ? "?"
      : JSON.stringify([...input.secretNames].sort());
  return `${input.rowId}\0${input.versionId ?? ""}\0${names}`;
}

function remember(key: string, report: AppSettingsReport): void {
  reports.delete(key);
  reports.set(key, report);
  if (reports.size > REPORTS_MAX_ENTRIES) {
    const oldest = reports.keys().next().value;
    if (oldest !== undefined) reports.delete(oldest);
  }
}

/**
 * What of the registry the report depends on: the registered providers
 * the manifest names, each with whether it is bound. A manifest naming no
 * registered provider keys as before.
 */
function registryKey(
  registry: ProviderRegistry,
  settings: readonly AppSetting[],
): string {
  return settings
    .filter(
      (setting) =>
        setting.holder === "gateway" && registry.sourceOf(setting.id) === "row",
    )
    .map((setting) => `${setting.id}=${registry.bound(setting.id) ? 1 : 0}`)
    .join(",");
}

/** Whether the manifest lists a provider or capability id the catalog doesn't have. */
function namesOutsideCatalog(manifest: Record<string, unknown>): boolean {
  const ids = [
    ...providerIds(manifest as Parameters<typeof providerIds>[0]),
    ...Object.keys(
      (manifest["capabilities"] as Record<string, unknown> | undefined) ?? {},
    ),
  ];
  return ids.some((id) => !CATALOG.get(id));
}

/** A stored manifest as an object: parsed from its JSON, or null when it is neither. */
export function parsedManifest(
  manifest: unknown,
): Record<string, unknown> | null {
  if (typeof manifest === "string") {
    try {
      return parsedManifest(JSON.parse(manifest));
    } catch {
      return null;
    }
  }
  return manifest && typeof manifest === "object"
    ? (manifest as Record<string, unknown>)
    : null;
}

function isSetOn(
  deps: AppSetupDeps,
  secretNames: string[] | null,
  unbound: ReadonlySet<string>,
): (holder: AppSetting["holder"], name: string) => boolean | null {
  return (holder, name) => {
    if (holder === "app") {
      return secretNames === null ? null : secretNames.includes(name);
    }
    // A registered provider's setting counts only while its key was set
    // for the hosts the provider has now (providers.value-bound-to-hosts).
    if (unbound.has(name)) return false;
    const value = deps.settings[name];
    return typeof value === "string" ? value.trim().length > 0 : Boolean(value);
  };
}

/**
 * The app's settings report: null when the manifest declares nothing to
 * set (or can't be read), or the app is on the dispatch tier.
 */
export async function appSettingsReport(
  input: AppSetupInput,
  deps: AppSetupDeps = defaultDeps,
): Promise<AppSettingsReport | null> {
  if (input.tier === "dispatch") return null;
  const manifest = parsedManifest(input.manifest);
  if (!manifest) return null;
  // The registered rows are read only for a manifest that names an id the
  // catalog doesn't have (one D1 read, cached 30 s per isolate), before
  // the report cache, since a provider added, replaced or bound since
  // changes what the manifest needs. Every other app costs nothing here.
  const registry = namesOutsideCatalog(manifest)
    ? await deps.providers()
    : BUILTIN_PROVIDERS;
  const settings = appSettings(manifest, registry);
  if (settings.length === 0) return null;
  // A remote MCP app's row keeps its id across a remove and an add
  // (revived), and its version is null: its registration's revision keys
  // the cache instead.
  const remote = remoteMcpOf(manifest);
  // An OAuth provider's client comes from the env or from D1, so whether
  // it is held is read before the cache and keys it. Without one, the
  // provider is still set up when Composio is on for the organization and
  // has a service for every scope the app lists (the SDK's
  // `oauthProviderSetUp`).
  const oauthReady = new Map<string, boolean>();
  if (deps.oauthClientReady) {
    for (const setting of settings) {
      if (setting.kind !== "capability" || oauthReady.has(setting.id)) continue;
      const capability = registry.get(setting.id);
      if (capability?.mode !== "oauth_client") continue;
      const clientHeld = await deps.oauthClientReady(
        setting.id,
        capability,
        registry,
      );
      oauthReady.set(
        setting.id,
        oauthProviderSetUp({
          providerId: setting.id,
          rules: capability.flow,
          declared: manifestScopes(manifest, setting.id),
          clientHeld,
          // Never for a remote MCP app: its server is reached with a
          // token the Gateway holds, so its provider needs a client.
          composioOn:
            !clientHeld &&
            !remote &&
            input.organizationId !== undefined &&
            deps.composioOn
              ? await deps.composioOn(input.organizationId)
              : false,
        }),
      );
    }
  }
  let nativeAiReady: true | undefined;
  if (
    deps.settings.AI &&
    settings.some((setting) => setting.kind === "ai-default")
  ) {
    const { aiDefaultChoiceFor, gatewaySettingIsSet } = await import(
      "./ai-default"
    );
    const resolution = resolveAiDefault({
      choice: input.organizationId
        ? await aiDefaultChoiceFor(input.organizationId)
        : null,
      isSet: (name) => gatewaySettingIsSet(name, deps.settings),
      lookup: registry,
      nativeWorkersAi: true,
    });
    if (resolution.provider === "workers-ai") nativeAiReady = true;
  }
  const held = [...oauthReady].map(([id, ready]) => `${id}=${ready}`).join(",");
  const key = `${cacheKey(input)}\0${remote?.rev ?? ""}\0${registryKey(registry, settings)}\0${held}\0${nativeAiReady ?? ""}`;
  const cached = reports.get(key);
  if (cached) return cached;
  const listsEmail = settings.some(
    (setting) => setting.kind === "capability" && setting.id === "email",
  );
  const emailConfigured = listsEmail ? await deps.emailConfigured() : undefined;
  const report = evaluateAppSettings(
    settings,
    isSetOn(deps, input.secretNames, registry.unboundSettings()),
    {
      readiness: (setting) =>
        setting.kind === "ai-default" && nativeAiReady
          ? nativeAiReady
          : setting.kind === "capability" && setting.id === "email"
            ? emailConfigured
            : setting.kind === "capability"
              ? oauthReady.get(setting.id)
              : undefined,
      features: featureEntries(manifest),
    },
  );
  remember(key, report);
  return report;
}

/**
 * The app's setup as the app lists carry it (`setup`): null when there is
 * nothing to set. The command is left out for a reader who can't run it.
 */
export async function appSetupFor(
  input: AppSetupInput,
  deps: AppSetupDeps = defaultDeps,
): Promise<AppSetup | null> {
  const report = await appSettingsReport(input, deps);
  if (!report) return null;
  return appSetupOf(report, {
    cli: SETUP_CLI,
    appId: input.appId,
    withCommand: input.canFix,
    // A provider app has no Worker and no directory: its key is set by name.
    provider: input.tier === PROVIDER_APP_TIER,
  });
}

/** Whether the app opens: ready, or nothing to check. */
export async function appIsReady(
  input: AppSetupInput,
  deps: AppSetupDeps = defaultDeps,
): Promise<boolean> {
  const report = await appSettingsReport(input, deps);
  return report?.ready ?? true;
}
