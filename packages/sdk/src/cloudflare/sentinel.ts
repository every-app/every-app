/**
 * What a production build of an Every App app is made of in place of the
 * install's own values. The build is tenant-neutral: whoever builds an
 * app gets the same Build Output, with these placeholders wherever an
 * install's Worker name, organization, gateway, identity key or resource
 * ids belong. The installer rewrites them (`everyapp deploy` for an own
 * Gateway, the hosted gateway's deployer for a hosted one) and refuses an
 * output in which any survives.
 *
 * A leaf module with no imports, so the gateway Worker can read the same
 * values (`@every-app/sdk/cloudflare/sentinel`) without loading the
 * Node-only Worker builder.
 */

export const BUILD_SENTINEL = Object.freeze({
  // Holds the resource separator, so no registry Worker is ever named so
  // and a string rewrite of it can't hit anything else.
  workerName: "every-hosted--sentinel",
  organizationId: "everyapp-hosted-deploy-sentinel",
  /**
   * The Cloudflare account the app is installed in (an AI Gateway's URL
   * holds it). Starts with the Worker name's placeholder, so an install
   * rewrites it before that one.
   */
  accountId: "every-hosted--sentinel-account",
  /** The gateway's URL, and so the identity issuer. */
  gatewayUrl: "https://every-hosted--sentinel.invalid",
  publicKey:
    "-----BEGIN PUBLIC KEY-----\nEVERYAPPHOSTEDDEPLOYSENTINEL\n-----END PUBLIC KEY-----\n",
});

/** Runtime-independent resource names used by both release installers. */
export function helperWorkerName(appWorker: string, helper: string): string {
  const name = `${appWorker}--${helper}`;
  if (name.length > 63)
    throw new Error(
      `Helper Worker ${name} is longer than Cloudflare's 63 characters; shorten its name in everyapp.config.ts.`,
    );
  return name;
}

export function workflowNameFor(workerName: string, binding: string): string {
  return `${workerName}--${binding.toLowerCase().replaceAll("_", "-")}`;
}

/**
 * A manifest binding's placeholder: a D1 database's name and id, a
 * queue's or Vectorize index's name, a KV namespace's, Hyperdrive
 * config's or AI Gateway's id, a Secrets Store secret's store id and name.
 * The installer rewrites each by its binding name; the value only has to
 * be recognizable.
 */
export function resourceSentinel(binding: string): string {
  return `${BUILD_SENTINEL.workerName}--${binding}`;
}

/** R2 bucket names are lowercase: https://developers.cloudflare.com/r2/buckets/create-buckets/ */
export function r2Sentinel(binding: string): string {
  return bucketNameFor(BUILD_SENTINEL.workerName, binding);
}

export function bucketNameFor(workerName: string, binding: string): string {
  return binding === "R2" ? workerName : workflowNameFor(workerName, binding);
}

type R2Entry = string | { readonly name: string; readonly catalog?: object };

export function r2BindingsOf(r2: readonly R2Entry[] | undefined): string[] {
  return (r2 ?? []).map((entry) =>
    typeof entry === "string" ? entry : entry.name,
  );
}

export function catalogBucketsOf(r2: readonly R2Entry[] | undefined): string[] {
  return (r2 ?? []).flatMap((entry) =>
    typeof entry !== "string" && entry.catalog !== undefined
      ? [entry.name]
      : [],
  );
}

export function pipelineNamesFor(
  workerName: string,
  binding: string,
): { stream: string; sink: string; pipeline: string } {
  const base = `${workerName}__${binding}`.toLowerCase().replaceAll("-", "_");
  return {
    stream: base,
    sink: `${base}__sink`,
    pipeline: `${base}__pipeline`,
  };
}

export function catalogBindingFor(bucketBinding: string): string {
  return `${bucketBinding.toUpperCase()}_CATALOG`;
}

export type R2CatalogValue = {
  accountId: string;
  bucket: string;
  warehouse: string;
  catalogUri: string;
  sqlUrl: string;
};

/** The fields of the manifest a build's placeholders are made for. */
interface SentinelManifest {
  resources?: {
    d1?: readonly string[];
    kv?: readonly string[];
    r2?: readonly R2Entry[];
    pipelines?: readonly { readonly name: string }[];
    hyperdrive?: readonly { readonly name: string }[];
    queues?: readonly { readonly name: string }[];
    vectorize?: readonly { readonly name: string }[];
    aiGateway?: readonly { readonly name: string }[];
    secretsStore?: readonly { readonly name: string }[];
  };
}

/** Where an AI Gateway takes requests: `https://gateway.ai.cloudflare.com/v1/<account>/<id>`. */
export function aiGatewayUrl(accountId: string, id: string): string {
  return `https://gateway.ai.cloudflare.com/v1/${accountId}/${id}`;
}

/**
 * What an AI Gateway binding holds (a `json` binding): the gateway's id,
 * its account, and its URL, under which each provider has a path
 * (`<url>/openai`, `<url>/anthropic`, `<url>/workers-ai`, `<url>/compat`).
 * In development `accountId` and `url` are empty: there is no gateway, so
 * an app calls the provider directly.
 */
export type AiGatewayValue = { id: string; accountId: string; url: string };

/** Everything install-specific a Worker is built from, by binding. */
export interface EveryAppDeployTarget {
  /** The Worker name the gateway registry assigned to this app. */
  workerName: string;
  /** The organization that owns the app; scopes the AppGateway binding. */
  organizationId: string;
  /** The Cloudflare account the app is installed in. */
  accountId: string;
  /** The gateway's URL, which is also the identity tokens' issuer. */
  gatewayUrl: string;
  /** SPKI PEM public keys (current + next) that verify identity tokens. */
  identityPublicKeys: string[];
  /** Provisioned resources keyed by manifest binding name. */
  resources: {
    d1?: Record<string, { name: string; id: string }>;
    kv?: Record<string, { id: string }>;
    hyperdrive?: Record<string, { id: string }>;
    /** R2 buckets by binding, under the names the registry assigned. */
    r2?: Record<string, { name: string }>;
    /** Queues by binding: each one's name (which its bindings and triggers use) and id. */
    queues?: Record<string, { name: string; id: string }>;
    /** Vectorize indexes by binding, under the names the deploy provisioned. */
    vectorize?: Record<string, { name: string }>;
    /** AI Gateways by binding: each binding's whole value. */
    aiGateway?: Record<string, AiGatewayValue>;
    /**
     * Secrets Store secrets by binding: the account's store and the
     * secret the deploy made in it.
     */
    secretsStore?: Record<string, { storeId: string; secretName: string }>;
    pipelines?: Record<string, { stream: string; streamId: string }>;
    catalogs?: Record<string, R2CatalogValue>;
  };
}

/** The target every production build is made for: placeholders throughout. */
export function sentinelDeployTarget(
  manifest: SentinelManifest,
): EveryAppDeployTarget {
  const byBinding = <T>(
    bindings: readonly string[] | undefined,
    value: (sentinel: string) => T,
  ): Record<string, T> =>
    Object.fromEntries(
      (bindings ?? []).map((binding) => [
        binding,
        value(resourceSentinel(binding)),
      ]),
    );
  const { resources } = manifest;
  return {
    workerName: BUILD_SENTINEL.workerName,
    organizationId: BUILD_SENTINEL.organizationId,
    accountId: BUILD_SENTINEL.accountId,
    gatewayUrl: BUILD_SENTINEL.gatewayUrl,
    identityPublicKeys: [BUILD_SENTINEL.publicKey],
    resources: {
      d1: byBinding(resources?.d1, (id) => ({ name: id, id })),
      kv: byBinding(resources?.kv, (id) => ({ id })),
      hyperdrive: byBinding(
        resources?.hyperdrive?.map((config) => config.name),
        (id) => ({ id }),
      ),
      r2: Object.fromEntries(
        r2BindingsOf(resources?.r2).map((binding) => [
          binding,
          { name: r2Sentinel(binding) },
        ]),
      ),
      ...(resources?.pipelines?.length
        ? {
            pipelines: byBinding(
              resources.pipelines.map((pipeline) => pipeline.name),
              (stream) => ({ stream, streamId: stream }),
            ),
          }
        : {}),
      ...(catalogBucketsOf(resources?.r2).length
        ? {
            catalogs: byBinding(catalogBucketsOf(resources?.r2), (bucket) => ({
              accountId: BUILD_SENTINEL.accountId,
              bucket,
              warehouse: "",
              catalogUri: "",
              sqlUrl: "",
            })),
          }
        : {}),
      ...(resources?.queues?.length
        ? {
            queues: byBinding(
              resources.queues.map((queue) => queue.name),
              (name) => ({ name, id: name }),
            ),
          }
        : {}),
      vectorize: byBinding(
        resources?.vectorize?.map((index) => index.name),
        (name) => ({ name }),
      ),
      aiGateway: byBinding(
        resources?.aiGateway?.map((gateway) => gateway.name),
        (id) => ({
          id,
          accountId: BUILD_SENTINEL.accountId,
          url: aiGatewayUrl(BUILD_SENTINEL.accountId, id),
        }),
      ),
      secretsStore: byBinding(
        resources?.secretsStore?.map((secret) => secret.name),
        (placeholder) => ({ storeId: placeholder, secretName: placeholder }),
      ),
    },
  };
}
