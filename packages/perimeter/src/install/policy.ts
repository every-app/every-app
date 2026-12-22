/** The self-hosted Worker policy, shared by CLI and Gateway app installs. */
import {
  analyticsDatasetFor,
  artifactsNamespaceFor,
  GATEWAY_WORKER_NAME,
  RESOURCE_SEPARATOR,
  type Resources,
} from "@every-app/perimeter/manifest";
import {
  BUILD_SENTINEL,
  resourceSentinel,
} from "@every-app/sdk/cloudflare/sentinel";
import type { InstallTarget } from "./config";
import { InstallationError } from "./error";
type Binding = Record<string, unknown> & { type?: string };
type Export = Record<string, unknown> & { type?: string; state?: string };

/**
 * The binding types an app may use. Everything else is refused until the
 * model covers it: most reach account-wide resources by id or name (a
 * dispatch namespace, private network, rate-limit counters, …), or
 * account-wide capabilities the gateway is meant to broker (email). Buckets
 * and Workflows are allowed only under the app's own names (buckets only as
 * the manifest's `resources.r2`, when it declares any), and Hyperdrive
 * configs, queues and Vectorize indexes only as the ones the deploy
 * provisioned. Workers AI is account-wide inference billed to the account,
 * outside the Gateway's budgets, caps and usage tap (its `workers-ai`
 * provider is the brokered path), and the deploy provisions nothing to check
 * it against: so only under a binding name the manifest declares in
 * `resources.ai`, never one cloudflare.config.ts adds on its own. Browser
 * Rendering is the same: account-wide browser time billed to the account, so
 * only under a name `resources.browser` declares. Images the same, under
 * `resources.images`: transformations bill the account. `send-email`
 * (Cloudflare's own email sending, beside the Gateway's email capability,
 * sending past its budgets and sender list) likewise, and only with the
 * addresses `resources.sendEmail` declares for it. A Secrets Store secret
 * holds a credential in the account's store: only the store and secret the
 * deploy provisioned for a binding `resources.secretsStore` declares, under
 * that binding's name. An Analytics Engine dataset only under a binding
 * `resources.analyticsEngine` declares, and only the dataset it declares
 * (named after the Worker unless it names one, and never one named like
 * another app's): a dataset's name is account-wide. An Artifacts binding
 * only under a binding `resources.artifacts` declares, and only to the
 * namespace named after the Worker (`<worker>--<binding>`): a namespace's
 * name is account-wide, and its repos are whichever app binds it.
 */
const ALLOWED_BINDINGS = new Set([
  "text",
  "json",
  "secret",
  "version-metadata",
  "assets",
  "d1",
  "kv",
  "r2",
  "durable-object",
  "workflow",
  "worker",
  "hyperdrive",
  "queue",
  "vectorize",
  "ai",
  "browser",
  "images",
  "send-email",
  "secrets-store-secret",
  "analytics-engine-dataset",
  "artifacts",
  "pipeline",
]);

/**
 * Account-wide names an app owns: exactly its Worker's name, or it with the
 * resource separator. `every-acme-notes-archive` is app `notes-archive`'s
 * Worker, not one of app `notes`'s resources.
 */
/**
 * The service binding every app Worker has: the gateway's AppGateway. It
 * names the Gateway the app deploys to (`gatewayWorker`, which the install
 * wrote in), or the default Gateway's Worker, the build's placeholder
 * (a release bundle, before any install); never another Gateway's.
 */
function isGatewayBinding(
  name: string,
  binding: Binding,
  gatewayWorker?: string,
): boolean {
  const worker = binding["worker"];
  return (
    name === "EVERY_APP_GATEWAY" &&
    (worker === GATEWAY_WORKER_NAME ||
      (gatewayWorker !== undefined && worker === gatewayWorker)) &&
    binding["exportName"] === "AppGateway"
  );
}

function isOwnResourceName(resource: string, workerName: string): boolean {
  return (
    resource === workerName ||
    resource.startsWith(`${workerName}${RESOURCE_SEPARATOR}`)
  );
}

export interface BuiltWorkerConfig extends Record<string, unknown> {
  name?: string;
  workersDev?: boolean;
  previewUrls?: boolean;
  domains?: string[];
  triggers?: Array<Record<string, unknown> & { type?: string }>;
  env?: Record<string, Binding>;
  exports?: Record<string, Export>;
  manifest?: {
    type: string;
    mainModule: string;
    modules?: Record<string, { type: string }>;
  };
}

export type PolicyInputs = Pick<
  InstallTarget,
  | "workerName"
  | "resources"
  | "deletedDurableObjects"
  | "helperWorkers"
  | "declared"
  | "gatewayWorker"
>;

/** The address fields of a `send-email` binding, as cf's config names them. */
const SEND_EMAIL_FIELDS = [
  "allowedSenderAddresses",
  "destinationAddress",
  "allowedDestinationAddresses",
] as const;

/** One address field as a problem shows it: absent as `none`, a list as its sorted distinct addresses in brackets. */
function addressField(value: unknown): string {
  if (value === undefined) return "none";
  if (Array.isArray(value)) {
    return `[${[...new Set(value.map(String))].sort().join(", ")}]`;
  }
  return String(value);
}

/**
 * One address field, comparable: a list as its sorted distinct entries
 * (the order and repeats change nothing Cloudflare checks), kept apart
 * from a single address and from absence.
 */
function addressKey(value: unknown): string {
  if (Array.isArray(value)) {
    const entries = [...new Set(value.map((entry) => JSON.stringify(entry)))];
    return `list:${entries.sort().join(",")}`;
  }
  return `one:${JSON.stringify(value ?? null)}`;
}

/**
 * Why a built `send-email` binding isn't one the manifest declares, or
 * null. The upload validates nothing (an unverified sender or destination
 * uploads, and Cloudflare refuses it only at send time), so the lists are
 * judged against the manifest, which is the operator's declaration.
 */
function sendEmailProblem(
  name: string,
  binding: Binding,
  declared: Pick<Resources, "sendEmail"> | undefined,
): string | null {
  const entries = declared?.sendEmail ?? [];
  const entry = entries.find((candidate) => candidate.name === name);
  if (!entry) {
    const names = entries.map((candidate) => candidate.name);
    return `${name} is a send-email binding that everyapp.config.ts doesn't declare in resources.sendEmail${names.length ? ` (it declares ${names.join(", ")})` : ""}`;
  }
  const differ = SEND_EMAIL_FIELDS.filter(
    (field) => addressKey(binding[field]) !== addressKey(entry[field]),
  ).map(
    (field) =>
      `${field} is ${addressField(binding[field])}, not ${addressField(entry[field])}`,
  );
  return differ.length
    ? `${name} isn't the send-email binding resources.sendEmail declares: ${differ.join("; ")}`
    : null;
}

/** Everything wrong with the app's built Worker, as sentences; empty when it's fine. */
export function appPolicyProblems(
  config: BuiltWorkerConfig,
  inputs: PolicyInputs,
): string[] {
  const { workerName, helperWorkers = [] } = inputs;
  const problems: string[] = [];
  if (config.name !== workerName) {
    problems.push(`its name is "${config.name}", not "${workerName}"`);
  }
  problems.push(
    ...workerConfigProblems(config),
    ...queueTriggerProblems(config, inputs),
  );

  const env = config.env ?? {};
  for (const name of [
    "EVERYAPP_IDENTITY_PUBLIC_KEYS",
    "EVERYAPP_IDENTITY_ISSUER",
  ]) {
    if (env[name]?.type !== "text") problems.push(`${name} isn't built in`);
  }
  // The gateway mints this Worker's identities for its name and nothing else.
  const audience = env["EVERYAPP_AUDIENCE"];
  if (audience?.type !== "text" || audience["value"] !== workerName) {
    problems.push(
      `EVERYAPP_AUDIENCE isn't the Worker's name ("${workerName}")`,
    );
  }
  problems.push(
    ...bindingProblems(
      env,
      inputs,
      (name, binding) =>
        isGatewayBinding(name, binding, inputs.gatewayWorker) ||
        helperWorkers.includes(String(binding["worker"])),
    ),
    ...exportProblems(
      config.exports ?? {},
      inputs.deletedDurableObjects ?? [],
      workerName,
    ),
  );
  return problems;
}

/**
 * Everything wrong with one of the app's built helper Workers: it is
 * private like the app, named after it, and reaches only the gateway (with
 * the app's identity) and the app's own resources.
 */
export function helperPolicyProblems(
  config: BuiltWorkerConfig,
  helperName: string,
  inputs: PolicyInputs,
): string[] {
  const problems: string[] = [];
  if (config.name !== helperName) {
    problems.push(`its name is "${config.name}", not "${helperName}"`);
  }
  problems.push(
    ...workerConfigProblems(config),
    ...queueTriggerProblems(config, inputs),
    ...bindingProblems(config.env ?? {}, inputs, (name, binding) =>
      isGatewayBinding(name, binding, inputs.gatewayWorker),
    ),
    // No tombstones on a helper yet: its classes stay while it does.
    ...exportProblems(config.exports ?? {}, [], inputs.workerName),
  );
  return problems;
}

/** Restrictions shared by the app and every helper Worker. */
function workerConfigProblems(config: BuiltWorkerConfig): string[] {
  const problems: string[] = [];
  // cf can read local files or replace the bindings checked below through this field.
  if (Object.hasOwn(config, "unsafe")) problems.push("it sets unsafe");
  if (config.workersDev !== false) problems.push("workersDev isn't false");
  if (config.previewUrls !== false) problems.push("previewUrls isn't false");
  if (config.domains?.length) {
    problems.push("it declares domains (apps are served through the gateway)");
  }
  // Only cron schedules and the app's own queues' consumers
  // (queueTriggerProblems): routes would serve the app around the gateway,
  // and an email trigger could claim the account's Email Routing addresses.
  for (const trigger of config.triggers ?? []) {
    if (trigger.type === "scheduled" || trigger.type === "queue") continue;
    problems.push(
      trigger.type === "fetch"
        ? "it declares routes (apps are served through the gateway)"
        : `it declares a trigger of type "${String(trigger.type)}" (apps may only declare cron schedules and consumers of their own queues)`,
    );
  }
  if (config.env?.["EVERYAPP_DEV"]) {
    problems.push("EVERYAPP_DEV is set, which only `everyapp dev` may do");
  }
  return problems;
}

/**
 * A queue consumer may take only the app's own queues, the ones the deploy
 * provisioned: one named otherwise could take another app's messages by
 * name. Its dead-letter queue too, since Cloudflare creates a dead-letter
 * queue that doesn't exist, which no deploy would record.
 */
function queueTriggerProblems(
  config: BuiltWorkerConfig,
  { resources }: PolicyInputs,
): string[] {
  const queues = Object.values(resources.queues ?? {}).map(
    (queue) => queue.name,
  );
  const own = queues.length
    ? `which isn't one of the app's queues in resources.queues (${queues.join(", ")})`
    : "but an app consumes only its own queues, declared in resources.queues";
  const problems: string[] = [];
  for (const trigger of config.triggers ?? []) {
    if (trigger.type !== "queue") continue;
    const name = String(trigger["name"] ?? "");
    if (!queues.includes(name)) {
      problems.push(`it consumes queue "${name}", ${own}`);
    }
    const deadLetterQueue = trigger["deadLetterQueue"];
    if (
      deadLetterQueue !== undefined &&
      !queues.includes(String(deadLetterQueue))
    ) {
      problems.push(
        `its consumer of queue "${name}" sends failed messages to "${String(deadLetterQueue)}", ${own}`,
      );
    }
  }
  return problems;
}

/** Problems with a Worker's bindings; `mayBindWorker` decides service bindings. */
function bindingProblems(
  env: Record<string, Binding>,
  { workerName, resources, helperWorkers = [], declared }: PolicyInputs,
  mayBindWorker: (name: string, binding: Binding) => boolean,
): string[] {
  const problems: string[] = [];
  const appWorkers = new Set([workerName, ...helperWorkers]);
  const d1Ids = new Set(Object.values(resources.d1 ?? {}).map((d1) => d1.id));
  const kvIds = new Set(Object.values(resources.kv ?? {}).map((kv) => kv.id));
  const hyperdriveIds = new Set(
    Object.values(resources.hyperdrive ?? {}).map((config) => config.id),
  );
  const queueNames = new Set(
    Object.values(resources.queues ?? {}).map((queue) => queue.name),
  );
  const vectorizeIndexes = new Set(
    Object.values(resources.vectorize ?? {}).map((index) => index.name),
  );
  const pipelines = resources.pipelines ?? {};
  // The manifest's buckets, when it declares any; otherwise any bucket
  // named after the app's Worker (one bound by hand in cloudflare.config.ts).
  const buckets = Object.values(resources.r2 ?? {}).map(
    (bucket) => bucket.name,
  );
  // Workers AI only under the names resources.ai declares.
  const aiBindings = declared?.ai ?? [];
  // Browser Rendering only under the names resources.browser declares.
  const browserBindings = declared?.browser ?? [];
  // Images only under the names resources.images declares.
  const imagesBindings = declared?.images ?? [];
  // Secrets Store secrets only as the deploy provisioned them, by binding.
  const storeSecrets = resources.secretsStore ?? {};
  // Analytics Engine only as resources.analyticsEngine declares it.
  const datasets = declared?.analyticsEngine ?? [];
  // Artifacts only as resources.artifacts declares it, in its own namespace.
  const artifacts = (declared?.artifacts ?? []).map((entry) => entry.name);
  for (const [name, binding] of Object.entries(env)) {
    if (!ALLOWED_BINDINGS.has(String(binding.type))) {
      problems.push(
        `${name} is a ${String(binding.type)} binding, which EveryApp apps can't use`,
      );
      continue;
    }
    switch (binding.type) {
      case "worker":
        if (!mayBindWorker(name, binding)) {
          problems.push(
            `${name} binds Worker "${String(binding["worker"])}"; apps may only bind the gateway's AppGateway and, from the app's own Worker, its helper Workers`,
          );
        }
        break;
      case "durable-object":
        if (!appWorkers.has(String(binding["worker"]))) {
          problems.push(
            `${name} binds another Worker's Durable Object ("${String(binding["worker"])}")`,
          );
        }
        break;
      case "d1":
        if (!d1Ids.has(String(binding["id"]))) {
          problems.push(`${name} isn't a D1 database the deploy provisioned`);
        }
        break;
      case "kv":
        if (!kvIds.has(String(binding["id"]))) {
          problems.push(`${name} isn't a KV namespace the deploy provisioned`);
        }
        break;
      // A config holds a database's credentials: only the app's own.
      case "hyperdrive":
        if (!hyperdriveIds.has(String(binding["id"]))) {
          problems.push(
            `${name} isn't a Hyperdrive config the deploy provisioned`,
          );
        }
        break;
      // A queue holds messages: only the app's own, as the deploy provisioned.
      case "queue":
        if (!queueNames.has(String(binding["name"]))) {
          problems.push(
            `${name} is queue "${String(binding["name"])}", which isn't a queue the deploy provisioned (declare it in resources.queues)`,
          );
        }
        break;
      case "pipeline": {
        const pipeline = Object.hasOwn(pipelines, name)
          ? pipelines[name]
          : undefined;
        if (!pipeline || binding["streamId"] !== pipeline.streamId) {
          problems.push(
            `${name} is Pipelines stream "${String(binding["streamId"])}", which isn't the one the deploy provisioned for a binding in resources.pipelines`,
          );
        }
        break;
      }
      // An index holds the vectors of whoever wrote them: only the app's own.
      case "vectorize":
        if (!vectorizeIndexes.has(String(binding["name"]))) {
          problems.push(
            `${name} is Vectorize index "${String(binding["name"])}", which isn't one the deploy provisioned`,
          );
        }
        break;
      case "ai":
        if (!aiBindings.includes(name)) {
          problems.push(
            aiBindings.length > 0
              ? `${name} is a Workers AI binding, which isn't one of the app's in resources.ai (${aiBindings.join(", ")})`
              : `${name} is a Workers AI binding, which everyapp.config.ts doesn't declare; list it in resources.ai`,
          );
        }
        break;
      case "browser":
        if (!browserBindings.includes(name)) {
          problems.push(
            browserBindings.length > 0
              ? `${name} is a Browser Rendering binding, which isn't one of the app's in resources.browser (${browserBindings.join(", ")})`
              : `${name} is a Browser Rendering binding, which everyapp.config.ts doesn't declare; list it in resources.browser`,
          );
        }
        break;
      case "images":
        if (!imagesBindings.includes(name)) {
          problems.push(
            imagesBindings.length > 0
              ? `${name} is an Images binding, which isn't one of the app's in resources.images (${imagesBindings.join(", ")})`
              : `${name} is an Images binding, which everyapp.config.ts doesn't declare; list it in resources.images`,
          );
        }
        break;
      case "secrets-store-secret": {
        const secret = Object.hasOwn(storeSecrets, name)
          ? storeSecrets[name]
          : undefined;
        if (
          !secret ||
          binding["storeId"] !== secret.storeId ||
          binding["secretName"] !== secret.secretName
        ) {
          problems.push(
            `${name} is Secrets Store secret "${String(binding["secretName"])}" in store "${String(binding["storeId"])}", which isn't the one the deploy provisioned for a binding in resources.secretsStore`,
          );
        }
        break;
      }
      case "analytics-engine-dataset": {
        const entry = datasets.find((dataset) => dataset.name === name);
        if (!entry) {
          problems.push(
            datasets.length > 0
              ? `${name} is an Analytics Engine binding, which isn't one of the app's in resources.analyticsEngine (${datasets.map((dataset) => dataset.name).join(", ")})`
              : `${name} is an Analytics Engine binding, which everyapp.config.ts doesn't declare; list it in resources.analyticsEngine`,
          );
          break;
        }
        const expected = entry.dataset ?? analyticsDatasetFor(workerName, name);
        const dataset = String(binding["name"] ?? "");
        if (dataset !== expected) {
          problems.push(
            `${name} writes to dataset "${dataset}", not "${expected}", which resources.analyticsEngine declares`,
          );
        } else if (
          dataset.startsWith("every-") &&
          !isOwnResourceName(dataset, workerName)
        ) {
          // Every app's default dataset is `every-…`: a named one may not
          // take another app's.
          problems.push(
            `${name} writes to dataset "${dataset}", which is named like another app's; a dataset resources.analyticsEngine names starts with "every-" only as ${workerName}${RESOURCE_SEPARATOR}<name>`,
          );
        }
        break;
      }
      // A namespace holds the repos of whoever binds it: only the app's own.
      case "artifacts": {
        if (!artifacts.includes(name)) {
          problems.push(
            artifacts.length > 0
              ? `${name} is an Artifacts binding, which isn't one of the app's in resources.artifacts (${artifacts.join(", ")})`
              : `${name} is an Artifacts binding, which everyapp.config.ts doesn't declare; list it in resources.artifacts`,
          );
          break;
        }
        const expected = artifactsNamespaceFor(workerName, name);
        const namespace = String(binding["namespace"] ?? "");
        if (namespace !== expected) {
          problems.push(
            `${name} is Artifacts namespace "${namespace}"; an app's namespace is named after its Worker (${expected})`,
          );
        }
        break;
      }
      case "r2": {
        const bucket = String(binding["name"] ?? "");
        const olderPlaceholder =
          workerName === BUILD_SENTINEL.workerName &&
          Object.hasOwn(resources.r2 ?? {}, name) &&
          bucket === resourceSentinel(name);
        if (buckets.length > 0) {
          if (!buckets.includes(bucket) && !olderPlaceholder) {
            problems.push(
              `${name} is bucket "${bucket}", which isn't one of the app's buckets in resources.r2 (${buckets.join(", ")})`,
            );
          }
        } else if (!isOwnResourceName(bucket, workerName)) {
          problems.push(
            `${name} is bucket "${bucket}"; an app's buckets are named after its Worker (${workerName} or ${workerName}${RESOURCE_SEPARATOR}<name>)`,
          );
        }
        break;
      }
      // Cloudflare's own email sending: only as the manifest declares it.
      case "send-email": {
        const problem = sendEmailProblem(name, binding, declared);
        if (problem) problems.push(problem);
        break;
      }
      case "workflow": {
        // Workflow names are account-wide and name their instances, so an
        // app reaches only Workflows its own Workers define, named after it.
        const workflow = String(binding["name"] ?? "");
        if (
          !appWorkers.has(String(binding["worker"])) ||
          !isOwnResourceName(workflow, workerName)
        ) {
          problems.push(
            `${name} binds Workflow "${workflow}" of Worker "${String(binding["worker"])}"; an app binds only its own Workflows, named after its Worker (${workerName}${RESOURCE_SEPARATOR}<name>)`,
          );
        }
        break;
      }
    }
  }
  return problems;
}

/**
 * Durable Object exports may create, rename or keep classes. Deleting one
 * deletes its data, so only the classes the deploy dropped with
 * --allow-delete-durable-object-data may be; moving one's data to another
 * Worker, or taking another Worker's, never. None may be backed by a
 * container, which the deploy doesn't build, own or bill to an app.
 * Workflows must be named after the app's Worker.
 */
function exportProblems(
  exports: Record<string, Export>,
  deletedDurableObjects: readonly string[],
  workerName: string,
): string[] {
  const problems: string[] = [];
  for (const [name, entry] of Object.entries(exports)) {
    if (entry.type === "worker") continue;
    if (entry.type === "workflow") {
      const workflow = String(entry["name"] ?? "");
      if (!isOwnResourceName(workflow, workerName)) {
        problems.push(
          `Workflow ${name} is named "${workflow}"; an app's Workflows are named after its Worker (${workerName}${RESOURCE_SEPARATOR}<name>)`,
        );
      }
      continue;
    }
    if (entry.type !== "durable-object") {
      problems.push(
        `export ${name} is a ${String(entry.type)}, which EveryApp apps can't declare`,
      );
      continue;
    }
    if (entry["container"] !== undefined) {
      problems.push(
        `Durable Object class ${name} is backed by a container, which EveryApp apps can't run`,
      );
    }
    switch (entry.state ?? "created") {
      case "created":
      case "renamed":
        break;
      case "deleted":
        if (!deletedDurableObjects.includes(name)) {
          problems.push(
            `Durable Object class ${name} is marked deleted, which deletes its data; remove it from everyapp.config.ts and deploy with --allow-delete-durable-object-data instead`,
          );
        }
        break;
      case "transferred":
        problems.push(
          `Durable Object class ${name} would move its data to Worker "${String(entry["transferredTo"])}"`,
        );
        break;
      case "expecting-transfer":
        problems.push(
          `Durable Object class ${name} would take the data of Worker "${String(entry["transferFrom"])}"'s class`,
        );
        break;
      default:
        problems.push(
          `Durable Object class ${name} has state "${entry.state}", which everyapp doesn't deploy`,
        );
    }
  }
  return problems;
}

/** The Build Output's directory for the app's own Worker. */
export const DEFAULT_WORKER = "default";

const NO_DEFAULT_WORKER =
  "The app's Build Output has no default Worker. Build it from everyAppWorker() in cloudflare.config.ts.";

/**
 * Every problem with a Build Output's Workers (by directory, `default` the
 * app's own) against the policy: the app's Worker, each helper Worker the
 * manifest declares (`inputs.helperWorkers`), a Worker it doesn't declare,
 * and a declared one the build lacks. Release packing (the tenant-neutral
 * output), the Gateway's release review and every install check the same.
 */
export function buildOutputProblems(
  workers: ReadonlyMap<string, BuiltWorkerConfig>,
  inputs: PolicyInputs,
): string[] {
  const app = workers.get(DEFAULT_WORKER);
  if (!app) return [NO_DEFAULT_WORKER];
  const helperWorkers = inputs.helperWorkers ?? [];
  const problems = appPolicyProblems(app, inputs);
  for (const [directory, config] of workers) {
    if (directory === DEFAULT_WORKER) continue;
    const name = String(config.name);
    if (!helperWorkers.includes(name)) {
      problems.push(
        `the build has a Worker "${name}" that everyapp.config.ts doesn't declare in workers`,
      );
      continue;
    }
    problems.push(
      ...helperPolicyProblems(config, name, inputs).map(
        (problem) => `${name}: ${problem}`,
      ),
    );
  }
  for (const helper of helperWorkers) {
    if (![...workers.values()].some((config) => config.name === helper)) {
      problems.push(
        `the build has no Worker ${helper}, which everyapp.config.ts declares; add it to the Vite plugin's auxiliaryWorkers with everyAppAuxiliaryWorker()`,
      );
    }
  }
  return problems;
}

/** {@link buildOutputProblems}, refused as APP_POLICY with every problem. */
export function checkBuildOutput(
  workers: ReadonlyMap<string, BuiltWorkerConfig>,
  inputs: PolicyInputs,
): void {
  const problems = buildOutputProblems(workers, inputs);
  if (problems[0] === NO_DEFAULT_WORKER)
    throw new InstallationError("APP_POLICY", NO_DEFAULT_WORKER);
  if (problems.length > 0)
    throw new InstallationError(
      "APP_POLICY",
      `The built Worker can't be deployed as an EveryApp app:\n  - ${problems.join("\n  - ")}\nBuild it from everyAppWorker() in cloudflare.config.ts.`,
    );
}

/** The names of the R2 buckets a built Worker's bindings name. */
export function boundR2Buckets(config: BuiltWorkerConfig): string[] {
  return Object.values(config.env ?? {})
    .filter(
      (binding) =>
        binding?.type === "r2" && typeof binding["name"] === "string",
    )
    .map((binding) => binding["name"] as string);
}

/**
 * The Workflows a Worker defines, which its deploy creates or updates: its
 * workflow exports, and any workflow binding to itself.
 */
export function definedWorkflows(
  config: BuiltWorkerConfig,
  workerName: string,
): string[] {
  const names = [
    ...Object.values(config.exports ?? {})
      .filter((entry) => entry.type === "workflow")
      .map((entry) => String(entry["name"])),
    ...Object.values(config.env ?? {})
      .filter(
        (binding) =>
          binding.type === "workflow" && binding["worker"] === workerName,
      )
      .map((binding) => String(binding["name"])),
  ];
  return [...new Set(names)];
}
