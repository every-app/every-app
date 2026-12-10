/**
 * Cloudflare's Build Output, as both installation runtimes read it: the
 * CLI, which deploys it with `cf deploy --prebuilt`, and the Gateway, which
 * uploads a release's through the REST API.
 *
 * Two versions are about. cf 1.0 writes and deploys v1
 * (`.cloudflare/output/v1`); the cf betas wrote v0, which cf 1.0 refuses.
 * Releases published before cf 1.0 (every Gateway release up to 0.4.x, and
 * the app releases Gateways install) are v0, and an app pinning a cf beta
 * still builds v0. The two differ only in a few fields, so v0 is read by
 * upgrading it to v1 ({@link upgradeRootConfig}, {@link upgradeWorkerConfig}).
 */
import { BuildOutputWorkerConfigSchema } from "@cloudflare/config";
import { InstallationError } from "./error";
export const BUILD_OUTPUT_PATCH_PLACEHOLDER = "__EVERYAPP_PATCH__";

/** Where the Build Output's version directories are, from the root it was built in. */
export const BUILD_OUTPUT_ROOT = ".cloudflare/output";
/** The Build Output versions read here, newest first. */
export const BUILD_OUTPUT_VERSIONS = ["v1", "v0"] as const;
export type BuildOutputVersion = (typeof BUILD_OUTPUT_VERSIONS)[number];
/** What cf 1.0 writes and deploys. */
export const CURRENT_BUILD_OUTPUT_VERSION: BuildOutputVersion = "v1";

export function isBuildOutputVersion(
  value: unknown,
): value is BuildOutputVersion {
  return (BUILD_OUTPUT_VERSIONS as readonly unknown[]).includes(value);
}

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * A v0 root `config.json` as v1 has it: the account settings (`accountId`,
 * `complianceRegion`) move under `settings`. A v1 one is returned as it is.
 */
export function upgradeRootConfig(config: unknown): Json {
  if (!isObject(config)) return {};
  const { accountId, complianceRegion, ...rest } = config;
  const settings = {
    ...(isObject(rest["settings"]) ? rest["settings"] : {}),
    ...(accountId === undefined ? {} : { accountId }),
    ...(complianceRegion === undefined ? {} : { complianceRegion }),
  };
  return Object.keys(settings).length > 0 ? { ...rest, settings } : rest;
}

/**
 * A v0 `worker.config.json` as v1 has it (`@cloudflare/config` 0.24 → 1.0):
 * `firstPartyWorker` moves under `experimental`, a tail consumer with
 * `streaming: true` becomes one of `experimental.streamingTailConsumers`, and
 * a queue consumer's `maxConcurrency: null` (scale with the backlog) is left
 * out, which says the same. Everything else v0 had, v1 reads the same way.
 */
export function upgradeWorkerConfig(config: unknown): Json {
  if (!isObject(config)) return {};
  const { firstPartyWorker, tailConsumers, triggers, ...rest } = config;
  const experimental: Json = isObject(rest["experimental"])
    ? { ...rest["experimental"] }
    : {};
  const upgraded: Json = { ...rest };
  if (firstPartyWorker !== undefined)
    experimental["firstPartyWorker"] = firstPartyWorker;
  if (Array.isArray(tailConsumers)) {
    const streaming = tailConsumers.filter(
      (consumer) => isObject(consumer) && consumer["streaming"] === true,
    );
    const plain = tailConsumers
      .filter((consumer) => !streaming.includes(consumer))
      .map((consumer) => {
        if (!isObject(consumer)) return consumer;
        const { streaming: _streaming, ...kept } = consumer;
        return kept;
      });
    if (plain.length > 0) upgraded["tailConsumers"] = plain;
    if (streaming.length > 0) {
      experimental["streamingTailConsumers"] = [
        ...(Array.isArray(experimental["streamingTailConsumers"])
          ? experimental["streamingTailConsumers"]
          : []),
        ...streaming.map((consumer) => ({
          worker: (consumer as Json)["worker"],
        })),
      ];
    }
  } else if (tailConsumers !== undefined) {
    upgraded["tailConsumers"] = tailConsumers;
  }
  if (Array.isArray(triggers)) {
    upgraded["triggers"] = triggers.map((trigger) => {
      if (!isObject(trigger) || trigger["maxConcurrency"] !== null)
        return trigger;
      const { maxConcurrency: _maxConcurrency, ...kept } = trigger;
      return kept;
    });
  } else if (triggers !== undefined) {
    upgraded["triggers"] = triggers;
  }
  if (Object.keys(experimental).length > 0)
    upgraded["experimental"] = experimental;
  return upgraded;
}

/**
 * The same Cloudflare Build Output schema in both installation runtimes:
 * cf 1.0's (v1). A v0 config is checked as it upgrades to v1, which is
 * what cf 1.0 deploys of it.
 */
export function validateWorkerBuildOutput(
  config: unknown,
  {
    requireDomain = false,
    version = CURRENT_BUILD_OUTPUT_VERSION,
  }: { requireDomain?: boolean; version?: BuildOutputVersion } = {},
): void {
  const parsed = BuildOutputWorkerConfigSchema.safeParse(
    version === "v0" ? upgradeWorkerConfig(config) : config,
  );
  if (!parsed.success)
    throw new InstallationError(
      "INVALID_BUILD_OUTPUT",
      `The patched Worker config isn't valid Build Output: ${parsed.error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`).join("; ")}`,
    );
  if (JSON.stringify(config).includes(BUILD_OUTPUT_PATCH_PLACEHOLDER))
    throw new InstallationError(
      "INVALID_BUILD_OUTPUT",
      "The Worker config still has a deploy-time placeholder.",
    );
  if (requireDomain && !parsed.data.domains?.length)
    throw new InstallationError(
      "INVALID_BUILD_OUTPUT",
      "The gateway has no domain to deploy to.",
    );
}
