/**
 * Uploading a prebuilt Build Output with `cf deploy --prebuilt`.
 *
 * Always with `--no-provision`: cf otherwise creates a missing D1
 * database, KV namespace, R2 bucket or queue a binding names (seen live
 * for a queue, 2026-10-24), which no deploy would record as the app's.
 * Everything an app binds is provisioned and recorded before the upload
 * (lib/app/resources.ts), and the Gateway's resources always exist; with
 * the flag, a binding to something missing is refused before the upload.
 *
 * Secrets travel only in `--secrets-file` (a private temp file), so they ship
 * in the same Worker version as the code. cf's output stays in memory (a
 * failure carries its message) unless --verbose attaches cf to a person's
 * terminal: then cf shows it and asks its own questions (a Worker last
 * changed in the dashboard or through the API, a DNS record or Custom
 * Domain held by something else). Piped, cf takes over hostnames without
 * asking (../domains/preflight.ts warns first), and aborts before uploading
 * over a Worker changed outside everyapp: at a terminal, it then runs again
 * attached to ask. Unattended runs can't answer: cf aborts, and this says
 * what to do. cf counts any upload through Cloudflare's API as such a
 * change, the Gateway's own included (`recordedVersionIds`). cf 1.0 asks
 * the same way before it replaces a traffic split (a gradual rollout made
 * outside everyapp) with the new version at 100%: at a terminal it runs
 * again attached to ask, and unattended it stops before uploading.
 *
 * An upload the network drops (`fetch failed`, a reset connection, cf's
 * "Envelope Error") is tried again, twice, after 2 s and 5 s; uploading
 * the same Build Output again is harmless. Still dropped, it is
 * UPLOAD_NETWORK_FAILED, retryable, naming the command to run again (for
 * the Gateway, `update` brings it in step too). A brand-new Worker whose
 * follow-up step (`subdomain`, `schedules`, `deployments`) briefly answers
 * 10007 while Cloudflare propagates the script is retried the same way.
 */
import { ActionRequiredError, errorMessage, EveryAppError } from "@/lib/errors";
import { isInterrupted, onInterrupt } from "@/lib/interrupt";
import { gatewayNameOf } from "@every-app/perimeter/manifest";
import { CLI, thisCommand } from "@/lib/output/command";
import { during, type EventSink } from "@/lib/output/events";
import { confirmAtTerminal, confirmOrCancel, type Confirm } from "@/lib/output/prompt";
import { roughly } from "@/lib/output/time";
import { CfError, isCfError, isNetworkDrop, isTrafficSplitRefusal, isWorkerNotFound } from "./errors";
import type { CfRunner } from "./runner";
import { uploadProgress } from "./uploadProgress";
import { DeploymentTrigger, getWorkerDeployment, type WorkerDeployment } from "./workers";

const DEPLOY_TIMEOUT_MS = 900_000;
/** The waits before each new try of an upload the network dropped or a new Worker settling. */
const NETWORK_RETRY_DELAYS_MS = [2_000, 5_000];
/** The waits before asking Cloudflare again for a deployment it just uploaded. */
const DEPLOYMENT_SETTLE_DELAYS_MS = [1_000, 2_000];

interface CfDeployOptions {
  cf: CfRunner;
  /** The directory holding the Build Output (`.cloudflare/output/<version>`). */
  cwd: string;
  workerName: string;
  accountId: string;
  message: string;
  secrets?: Record<string, string>;
  /** A person at the terminal can answer cf's questions. */
  interactive: boolean;
  /** With `interactive`, run cf attached to the terminal: it shows its output and asks its own questions. */
  attach: boolean;
  dryRun?: boolean;
  /** Deploy with the CLI's own cf: `cwd` is a gateway release, not an app. */
  cliCf?: boolean;
  /**
   * The versions everyapp recorded uploading of this Worker. When the one
   * serving is among them, cf is told to replace it (`--force`): the
   * Gateway uploads itself through Cloudflare's API when it installs an
   * app from the browser, and cf refuses a Worker last uploaded that way.
   * Only the Gateway's upload passes this: an app deploys with its own cf,
   * which may be older than the flag (1.0.0-beta.29).
   */
  recordedVersionIds?: ReadonlyArray<string | null>;
  /**
   * Upload this Worker of the Build Output (an app's helper Worker) rather
   * than its default one; it is `workerName` too.
   */
  buildOutputWorker?: string;
  /**
   * Records the version uploaded, as soon as it is known, so the next
   * unattended deploy knows it was everyapp's (assertReplaceable): also on
   * the way out of a run interrupted once cf got that far, or one cf failed
   * after its upload. `finished` is whether cf ran to its end: it publishes
   * the Worker's routes and Custom Domains after the version goes live, and
   * stops part-way when it can't publish one (a move from another Worker
   * declined, the zone's limit, an API error, Ctrl+C), so until it finishes
   * only the version is known to be live.
   */
  onUploaded?: (versionId: string, finished: boolean) => Promise<void>;
  /**
   * Where to say that an upload cf failed after couldn't be recorded
   * (warning UPLOAD_UNRECORDED, under `step`): the failure that is thrown
   * is cf's, and the next run finds a version the row doesn't name.
   */
  out?: EventSink;
  step?: string;
  /** How to wait before trying a dropped upload again (tests don't). */
  sleep?: (ms: number) => Promise<void>;
}

interface CfDeployResult {
  /** The version now serving; null after a dry run. */
  versionId: string | null;
  /** cf's own output (empty when it ran attached to the terminal). */
  output: string;
}

export async function cfDeploy(options: CfDeployOptions): Promise<CfDeployResult> {
  const secrets =
    options.secrets && Object.keys(options.secrets).length > 0
      ? options.secrets
      : undefined;
  const before = options.dryRun
    ? null
    : await getWorkerDeployment(options.cf, options.workerName);
  // Whether cf exited cleanly, its routes and Custom Domains published too.
  let finished = false;
  // Ctrl+C, or a cancelled CI job, while cf uploads: cf is stopped, and
  // with it this run, but what cf got live by then is still recorded.
  const forget =
    options.onUploaded && !options.dryRun
      ? onInterrupt({
          async: () => recordNewVersion(options, before, finished, []),
        })
      : undefined;
  try {
    return await deployAndRecord(options, secrets, before, () => {
      finished = true;
    });
  } catch (error) {
    // cf can fail after its upload went live (publishing a Custom Domain,
    // a new Worker's 10007 propagation lag, or the record itself): the
    // version that went live is recorded all the same.
    if (forget && !isInterrupted()) {
      const settleDelays =
        before === null && isWorkerNotFound(error)
          ? DEPLOYMENT_SETTLE_DELAYS_MS
          : [];
      await recordNewVersion(options, before, finished, settleDelays).catch((recordError: unknown) => {
        // Said, not swallowed: a live row that still names no version after
        // this is otherwise a mystery to the next run (which treats the
        // Worker as its own stopped upload when it holds the row's host).
        options.out?.emit({
          type: "warning",
          code: "UPLOAD_UNRECORDED",
          step: options.step,
          message: `The version cf uploaded of ${options.workerName} couldn't be recorded\n${errorMessage(recordError)}`,
          data: { workerName: options.workerName, error: errorMessage(recordError) },
        });
      });
    }
    throw error;
  } finally {
    // Once interrupted, recording is the interrupt's to do (its cf calls
    // run; any this run starts now is stopped).
    if (!isInterrupted()) forget?.();
  }
}

async function waitForNewDeployment(
  options: CfDeployOptions,
  before: { versionId: string | null } | null,
  delays: readonly number[],
): Promise<WorkerDeployment | null> {
  const sleep =
    options.sleep ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let latest = await getWorkerDeployment(options.cf, options.workerName);
  if (latest?.versionId && latest.versionId !== before?.versionId) return latest;
  for (const delay of delays) {
    if (isInterrupted()) break;
    await sleep(delay);
    latest = await getWorkerDeployment(options.cf, options.workerName);
    if (latest?.versionId && latest.versionId !== before?.versionId) return latest;
  }
  return latest;
}

async function recordNewVersion(
  options: CfDeployOptions,
  before: { versionId: string | null } | null,
  finished: boolean,
  settleDelays: readonly number[],
): Promise<void> {
  const after = await waitForNewDeployment(options, before, settleDelays);
  if (after?.versionId && after.versionId !== before?.versionId) {
    await options.onUploaded?.(after.versionId, finished);
  }
}

async function deployAndRecord(
  options: CfDeployOptions,
  secrets: Record<string, string> | undefined,
  before: { versionId: string | null } | null,
  onFinished: () => void,
): Promise<CfDeployResult> {
  const attached = options.interactive && options.attach && !options.dryRun;
  const serving = before?.versionId;
  const ownVersion = serving
    ? (options.recordedVersionIds?.includes(serving) ?? false)
    : false;
  const deploy = async (mode: "interactive" | "text") => {
    const progress = mode === "text" && options.cliCf && options.out ? uploadProgress(options.out) : null;
    const upload = options.cf.run({
      onOutput: progress?.onOutput,
      plane: "project",
      cwd: options.cwd,
      cliCf: options.cliCf,
      mode,
      timeoutMs: DEPLOY_TIMEOUT_MS,
      ...(secrets ? { files: { "secrets.json": secrets } } : {}),
      args: (files) => [
        "deploy",
        "--prebuilt",
        "--no-provision",
        "--mode",
        "production",
        "--message",
        options.message,
        ...(options.buildOutputWorker
          ? ["--worker", options.buildOutputWorker]
          : []),
        ...(secrets ? ["--secrets-file", files["secrets.json"]!] : []),
        ...(options.dryRun ? ["--dry-run"] : []),
        ...(ownVersion ? ["--force"] : []),
      ],
    });
    try {
      const result = await upload;
      progress?.clear();
      return result;
    } catch (error) {
      progress?.clear("fail");
      throw error;
    }
  };
  const once = () =>
    deploy(attached ? "interactive" : "text").catch((error: unknown) => {
      // Piped, cf can't ask before replacing a Worker changed outside
      // everyapp, or its traffic split, and stops before uploading: a
      // person is asked attached.
      if (options.interactive && isCfError(error, "strict_conflict")) {
        return deploy("interactive");
      }
      throw error;
    });
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let output: string;
  for (let attempt = 0; ; attempt += 1) {
    try {
      // cf prints a deploy's steps on stderr (1.0); the cf an app
      // pins may be an older one that prints them on stdout.
      const ran = await once();
      output = `${ran.stdout}${ran.stderr}`;
      break;
    } catch (error) {
      const networkDrop = isNetworkDrop(error);
      // Right after uploading a brand-new Worker, cf's immediate post-upload
      // calls (workers.dev subdomain sync, schedules, triggers) can answer
      // 10007 before Cloudflare propagates the new script. Retrying lets those
      // steps finish cleanly.
      const settling = before === null && isWorkerNotFound(error);
      if ((!networkDrop && !settling) || isInterrupted()) {
        throw explainDeployFailure(error, options);
      }
      const delay = NETWORK_RETRY_DELAYS_MS[attempt];
      if (delay === undefined) {
        throw networkDrop
          ? uploadNetworkFailed(error, options, attempt + 1)
          : explainDeployFailure(error, options);
      }
      if (networkDrop) {
        options.out?.emit({
          type: "progress",
          step: options.step ?? "deploy",
          message: `Retrying upload in ${delay / 1000}s`,
          data: { workerName: options.workerName, attempt: attempt + 2, retryInMs: delay },
        });
      }
      try {
        await sleep(delay);
      } finally {
        if (networkDrop) options.out?.emit({ type: "step", step: "upload.retry", status: "ok" });
      }
    }
  }
  onFinished();
  if (options.dryRun) return { versionId: null, output };

  // An attached run printed to the terminal; ask Cloudflare what went live.
  // cf exits 0 without uploading when a person declines one of its prompts
  // (or it gives up on a conflict), so the same version means nothing went.
  const verify = async () => {
    const deployment = await waitForNewDeployment(options, before, DEPLOYMENT_SETTLE_DELAYS_MS);
    if (!deployment?.versionId || deployment.versionId === before?.versionId) {
      throw new EveryAppError(
        "DEPLOY_NOT_UPLOADED",
        `cf finished without uploading a new version of ${options.workerName}\nWas one of its questions answered no? The version that was serving still is.`,
        { rerun: thisCommand(), rerunNote: "to deploy again" },
      );
    }
    return deployment.versionId;
  };
  const versionId = options.out
    ? await during(options.out, "upload.verify", "Checking the new version", verify)
    : await verify();
  await options.onUploaded?.(versionId, true);
  return { versionId, output };
}

/**
 * cf won't replace a Worker that was last changed in the dashboard or
 * through the API (its strict mode) without a person confirming: unattended
 * it aborts at the upload, and at a terminal it asks then. Both come after
 * the database is migrated, and cf can't be asked beforehand. So, before
 * migrating, this asks whether the version serving is one everyapp recorded
 * deploying. If not, an unattended run stops, and a person is asked now,
 * while nothing has changed, in the command's own words (`change`); No
 * cancels the run.
 */
export async function assertReplaceable({
  cf,
  workerName,
  shownAs,
  recordedVersionIds,
  interactive,
  confirm = confirmAtTerminal,
  change,
}: {
  cf: CfRunner;
  workerName: string;
  /** The Worker as a person knows it: "analytics", "the Gateway". */
  shownAs: string;
  /** The versions everyapp recorded uploading (registry, install row, own record). */
  recordedVersionIds: ReadonlyArray<string | null | undefined>;
  interactive: boolean;
  confirm?: Confirm;
  /**
   * What this run would do to it: the question ("Set GITHUB_TOKEN on it
   * anyway?") and what saying yes does ("Setting GITHUB_TOKEN creates a new
   * version from it.").
   */
  change: { question: string; effect?: string };
}): Promise<void> {
  const serving = await getWorkerDeployment(cf, workerName);
  if (!serving) return;
  if (serving.versionId && recordedVersionIds.includes(serving.versionId)) return;
  if (!interactive) {
    throw new ActionRequiredError(
      "rerun_interactive",
      `${withCapitalThe(shownAs)} was changed outside everyapp; confirm in a terminal\nIts live version wasn't deployed by everyapp, and Cloudflare won't replace it unattended. Nothing changed.`,
      undefined,
      // `needsTerminal`: an agent hands the rerun to a person instead of
      // looping on it, so the rerun is built without `--json`.
      {
        rerun: thisCommand([], { terminal: true }),
        rerunNote: "in a terminal",
        data: { workerName, versionId: serving.versionId, needsTerminal: true },
      },
    );
  }
  await confirmOrCancel(confirm, change.question, {
    context: [
      `${withCapitalThe(shownAs)}'s live version changed: ${whoChanged(serving)}.`,
      ...(change.effect ? [change.effect] : []),
    ],
  });
}

/** What made a version, as Cloudflare names it (`source`), ending a sentence. */
const MADE_WITH: Record<string, string> = {
  dash: "in the dashboard",
  api: "through the API",
  wrangler: "with Wrangler",
  cf_cli: "with cf",
  terraform: "with Terraform",
};

/**
 * Who made the live version, how and when, as far as Cloudflare says:
 * "ben@example.com changed a secret with cf, 6h ago".
 */
export function whoChanged(serving: WorkerDeployment, now = Date.now()): string {
  const did =
    serving.triggeredBy === DeploymentTrigger.Secret
      ? "changed a secret"
      : serving.triggeredBy === DeploymentTrigger.Rollback
        ? "rolled it back"
        : serving.message
          ? `deployed “${serving.message}”`
          : "deployed it";
  const how = serving.source ? MADE_WITH[serving.source] : undefined;
  const when = serving.deployedAt === null ? null : `${roughly(now - serving.deployedAt)} ago`;
  return [`${serving.author ?? "someone"} ${did}${how ? ` ${how}` : ""}`, when].filter(Boolean).join(", ");
}

/** Where an account subscribes to Workers Paid. */
export function workersPlansUrl(accountId: string): string {
  return `https://dash.cloudflare.com/${accountId}/workers/plans`;
}

/** "the Gateway" starts a sentence as "The Gateway"; an app id stays as it is. */
const withCapitalThe = (text: string) => text.replace(/^the /, "The ");

/** The network dropped every try of an upload: run the command again, nothing is lost. */
function uploadNetworkFailed(error: unknown, { workerName }: CfDeployOptions, tries: number): EveryAppError {
  const cause = errorMessage(error).split("\n")[0] ?? "";
  const gateway = gatewayNameOf(workerName) !== null;
  return new EveryAppError(
    "UPLOAD_NETWORK_FAILED",
    `The network dropped while uploading ${gateway ? "the Gateway" : workerName} (${tries} tries)\n${cause}. Whatever this command already did is kept, and running it again carries on from there.`,
    {
      retryable: true,
      rerun: thisCommand(),
      rerunNote: gateway
        ? `once you're back online; or ${CLI} update brings the Gateway in step`
        : "once you're back online",
      data: { workerName, tries, cause },
    },
  );
}

function explainDeployFailure(
  error: unknown,
  { workerName, accountId }: CfDeployOptions,
): unknown {
  if (!(error instanceof CfError)) return error;
  if (isTrafficSplitRefusal(error)) {
    return new ActionRequiredError(
      "rerun_interactive",
      `${workerName} is split between versions; confirm in a terminal\nIts traffic is shared between versions (a gradual rollout made outside everyapp), and cf won't send all of it to the new one unattended. Nothing was uploaded.`,
      undefined,
      {
        rerun: thisCommand([], { terminal: true }),
        rerunNote: "in a terminal, and confirm cf's prompt",
        data: { needsTerminal: true },
      },
    );
  }
  if (error.kind === "strict_conflict") {
    return new ActionRequiredError(
      "rerun_interactive",
      `${workerName} was changed outside everyapp; confirm in a terminal\nIt was last changed in the Cloudflare dashboard or through the API, so cf won't overwrite it unattended.`,
      undefined,
      {
        rerun: thisCommand([], { terminal: true }),
        rerunNote: "in a terminal, and confirm cf's prompt",
        data: { needsTerminal: true },
      },
    );
  }
  if (error.kind === "subdomain_missing") {
    return new ActionRequiredError(
      "register_workers_subdomain",
      "Choose a workers.dev subdomain for this Cloudflare account\nCloudflare needs one before an account's first Worker. Apps never use it.",
      error.message.match(/https:\/\/dash\.cloudflare\.com\/\S+/)?.[0] ??
        `https://dash.cloudflare.com/${accountId}/workers/onboarding`,
    );
  }
  // The version went live, then Cloudflare refused its queue consumers:
  // the bundle exports no queue() handler (code 11001, seen live).
  if (/Queue handler is missing/i.test(error.message)) {
    return new EveryAppError(
      "QUEUE_HANDLER_MISSING",
      `${workerName}'s new version is live without its queue consumers\nIts bundle exports no queue() handler, which Cloudflare needs before it delivers a message.`,
      {
        fix: "export async queue(batch, env) from the Worker's entry beside everyApp()'s fetch, then deploy again",
        rerun: thisCommand(),
        data: { workerName, cloudflare: error.message },
      },
    );
  }
  if (error.kind === "free_plan") {
    return new ActionRequiredError(
      "upgrade_workers_paid",
      "Subscribe this account to Workers Paid\nCloudflare refused the upload on the Free plan. EveryApp needs Workers Paid ($5 a month, then usage).",
      workersPlansUrl(accountId),
      { data: { workerName, cloudflare: error.message } },
    );
  }
  return error;
}
