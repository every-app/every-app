/**
 * Typed errors for `cf` child processes.
 *
 * cf reports failures on stderr as a box and exits 1:
 *
 *   ┌ Error
 *   │ Expected a D1 database ID, but received <database>="DB". Database names and
 *   │ binding names are not accepted.
 *   └
 *
 * Cloudflare API failures come in an `APIError` box that starts with the
 * code, `[10200] workflows.api.error.workflow.not_found`, or end in
 * `[code: N]`. The kinds below are what callers branch on; the matching
 * strings come from cf's own output and source, and the plan and subdomain
 * ones are unverified until a live account run.
 */
import { diagnosticRedactor } from "@/lib/output/diagnostics";
import { outputTail } from "@/lib/output/text";
type CfErrorKind =
  | "auth"
  | "not_found"
  | "already_exists"
  | "aborted"
  | "strict_conflict"
  | "subdomain_missing"
  | "free_plan"
  | "email_unverified"
  | "r2_not_enabled"
  | "access_not_enabled"
  | "d1_id_rejected"
  | "queue_consumer_worker"
  | "queue_in_use"
  | "unknown";

interface ParsedCfError {
  message: string;
  apiCodes: number[];
  kind: CfErrorKind;
}

export class CfError extends Error {
  readonly kind: CfErrorKind;
  readonly apiCodes: number[];
  readonly exitCode: number | null;
  /** The status Cloudflare answered with, or null when the output names none. */
  readonly httpStatus: number | null;
  readonly networkDrop: boolean;
  readonly trafficSplitRefusal: boolean;
  readonly queueHandlerMissing: boolean;
  readonly stderr: string;
  readonly stdout: string;

  constructor(
    parsed: ParsedCfError,
    details: { exitCode: number | null; stderr: string; stdout?: string },
    redact = diagnosticRedactor(process.env),
  ) {
    // Classify the original output, but only retain safe diagnostics. Other
    // commands quote these in warnings, build tails and structured error data.
    super(redact(parsed.message));
    this.name = "CfError";
    this.kind = parsed.kind;
    this.apiCodes = parsed.apiCodes;
    this.exitCode = details.exitCode;
    const status = /\b(\d{3})\b[^\d\n]*· HTTP \//.exec(details.stderr)?.[1];
    this.httpStatus = status ? Number(status) : null;
    this.networkDrop = parsed.kind === "unknown" && NETWORK_DROP.test(parsed.message);
    this.trafficSplitRefusal = parsed.kind === "strict_conflict" &&
      TRAFFIC_SPLIT.test(`${details.stdout ?? ""}\n${details.stderr}`);
    this.queueHandlerMissing = /Queue handler is missing/i.test(parsed.message);
    this.stderr = redact(details.stderr);
    this.stdout = redact(details.stdout ?? "");
  }
}

/** `error` is cf's, of `kind` (`not_found`, `already_exists`…). */
export function isCfError(error: unknown, kind: CfErrorKind): error is CfError {
  return error instanceof CfError && error.kind === kind;
}

/**
 * Cloudflare refused because the account hasn't enabled the service at all
 * (R2 through the dashboard, Zero Trust through its onboarding): there is
 * nothing of that service's in the account, which isn't a failed read.
 */
export function isServiceNotEnabled(error: unknown): error is CfError {
  return isCfError(error, "r2_not_enabled") || isCfError(error, "access_not_enabled");
}

/** A cf call that ran past its time limit; its process group was killed. */
export class CfTimeoutError extends Error {
  constructor(command: string, timeoutMs: number, lastStderrLine?: string) {
    super(
      `\`${command}\` did not finish within ${Math.round(timeoutMs / 1000)}s` +
        (lastStderrLine ? ` (last output: ${lastStderrLine})` : ""),
    );
    this.name = "CfTimeoutError";
  }
}

/** A cf call that succeeded but printed something other than the expected JSON. */
export class CfOutputError extends Error {
  constructor(command: string, problem: string) {
    super(`Unexpected output from \`${command}\`: ${problem}`);
    this.name = "CfOutputError";
  }
}

/**
 * cf's strict-mode abort at the upload (a Worker changed in the dashboard or
 * through the API, run without a terminal, and no `--force`). cf prints it
 * on stdout with no box on stderr and exits 1, so it is looked for in both.
 */
const STRICT_CONFLICT = /Aborting the upload operation because of conflicts/;

/**
 * cf 1.0's refusal, before uploading, to replace a Worker's traffic split
 * (a gradual rollout across versions, made outside everyapp) with the new
 * version at 100% without a person's yes or `--force`: unattended it warns,
 * prints "Deploy cancelled. The active traffic split is unchanged." and
 * exits 1. The same kind as the strict-mode abort, a change made outside
 * everyapp that a person confirms; {@link isTrafficSplitRefusal} tells it apart.
 */
const TRAFFIC_SPLIT = /replace the active traffic split|The active traffic split is unchanged/;

/** A `strict_conflict` that is cf refusing to replace a traffic split. */
export function isTrafficSplitRefusal(error: CfError): boolean {
  return error.trafficSplitRefusal;
}

const KIND_RULES: Array<
  [CfErrorKind, (text: string, codes: number[]) => boolean]
> = [
  ["d1_id_rejected", (text) => /Expected a D1 database ID/.test(text)],
  [
    "subdomain_missing",
    (text) => /workers\.dev subdomain|\/workers\/onboarding/.test(text),
  ],
  ["email_unverified", (_text, codes) => codes.includes(10034)],
  ["r2_not_enabled", (_text, codes) => codes.includes(10042)],
  // An account that never opened Zero Trust: `[9999] access.api.error.not_enabled`,
  // 403, on every Access endpoint (seen live on a fresh account, 2026-10-24).
  ["access_not_enabled", (text) => /access\.api\.error\.not_enabled/.test(text)],
  // A Worker that consumes a queue can't be deleted, even with its
  // references, until its consumer is (cf adds "Check your API token
  // permissions" to it, which it isn't: seen live 2026-10-24).
  ["queue_consumer_worker", (_text, codes) => codes.includes(10064)],
  // A queue a Worker still binds can't be deleted.
  ["queue_in_use", (_text, codes) => codes.includes(11005)],
  ["free_plan", (text) => /Workers Paid|paid plan/i.test(text)],
  [
    "auth",
    // 10000: authentication error (also a token without the permission);
    // 9109: not allowed to access the resource.
    (text, codes) =>
      codes.includes(10000) ||
      codes.includes(9109) ||
      /No authentication token found|Not logged in|cf auth login/.test(text),
  ],
  [
    "already_exists",
    // D1 (7502), KV (10014) and Queues (11009, "is already taken") refuse
    // a second resource with the same name; Vectorize says `[3002]
    // vectorize.index.duplicate_name` (409), matched by its slug: its codes
    // are small numbers another API could reuse.
    (text, codes) =>
      codes.includes(7502) ||
      codes.includes(10014) ||
      codes.includes(11009) ||
      /\bvectorize\.index\.duplicate_name\b/.test(text) ||
      /\balready exists\b/i.test(text),
  ],
  [
    "not_found",
    // 10007: Worker, 10009: KV key, 7404: D1 database, 10200: Workflow,
    // 11000: queue. Vectorize: `[3000] vectorize.index.not_found` (404), and
    // for a while after a delete `[3005] vectorize.index.deleted` (410),
    // which is gone all the same: a create of the name succeeds at once
    // (seen live 2026-10-24).
    (text, codes) =>
      codes.includes(10007) ||
      codes.includes(10009) ||
      codes.includes(7404) ||
      codes.includes(10200) ||
      codes.includes(11000) ||
      /\bvectorize\.index\.(not_found|deleted)\b/.test(text) ||
      /\bnot found\b|does not exist/i.test(text),
  ],
];

/**
 * cf asks before anything destructive (`d1 delete`, `kv namespaces delete`,
 * `workers delete`, `d1 time-travel restore`) unless it gets `--force`.
 * Without a terminal it answers no for us, prints `Aborted.` and exits 0,
 * as if it had done the thing; that is a failure.
 */
export function abortedCfError(command: string, stderr: string): CfError | null {
  if (!/^Aborted\.$/m.test(stderr)) return null;
  return new CfError(
    {
      message: `\`${command}\` asked for a confirmation no one could give, and did nothing (it printed "Aborted.").`,
      apiCodes: [],
      kind: "aborted",
    },
    { exitCode: 0, stderr: "" },
  );
}

/**
 * Pull the message, API codes and kind out of what cf printed: the error
 * box on stderr, or else the last lines of its output.
 */
export function parseCfOutput(stderr: string, stdout = ""): ParsedCfError {
  const message = boxedMessage(stderr) ?? lastLines(stdout, stderr);
  const apiCodes = [...message.matchAll(/\[(?:code: )?(\d{4,})\]/g)].map(
    (match) => Number(match[1]),
  );
  const printed = `${stdout}\n${stderr}`;
  const kind =
    STRICT_CONFLICT.test(printed) || TRAFFIC_SPLIT.test(printed)
      ? "strict_conflict"
      : (KIND_RULES.find(([, matches]) => matches(message, apiCodes))?.[0] ??
        "unknown");
  return { message, apiCodes, kind };
}

function boxedMessage(stderr: string): string | undefined {
  const lines = stderr.split(/\r?\n/);
  const start = lines.findIndex((line) => /^┌\s*(API)?Error/.test(line.trim()));
  if (start < 0) return undefined;
  const body: string[] = [];
  for (const line of lines.slice(start + 1)) {
    const trimmed = line.trim();
    if (trimmed.startsWith("└")) break;
    body.push(trimmed.replace(/^│ ?/, ""));
  }
  const message = joinWrapped(body);
  return message.length > 0 ? message : undefined;
}

/**
 * cf wraps the box text at the terminal width. Rejoin wrapped lines into
 * paragraphs, keeping blank lines and indented list items as breaks.
 */
function joinWrapped(lines: string[]): string {
  const paragraphs: string[] = [];
  let current = "";
  for (const line of lines) {
    if (line.trim().length === 0) {
      if (current) paragraphs.push(current);
      paragraphs.push("");
      current = "";
    } else if (/^\s/.test(line) || /^\d+\./.test(line.trim())) {
      if (current) paragraphs.push(current);
      current = line.trimEnd();
    } else {
      current = current ? `${current} ${line.trim()}` : line.trim();
    }
  }
  if (current) paragraphs.push(current);
  return paragraphs
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Without a box, what cf printed last: a build's error, say. */
function lastLines(...outputs: string[]): string {
  return outputTail(...outputs).join("\n") || "cf failed without an error message";
}

const NETWORK_DROP = /fetch failed|Envelope Error|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|socket hang up|network/i;

/**
 * Whether a failure is the network's (a Wi-Fi drop, a laptop that slept, a
 * reset connection), worth asking again, rather than an answer from
 * Cloudflare. cf reports Node's `fetch failed` as an unknown error
 * ("fetch failed Envelope Error").
 */
export function isNetworkDrop(error: unknown): boolean {
  if (error instanceof CfError) return error.networkDrop;
  return error instanceof TypeError && NETWORK_DROP.test(error.message);
}

/**
 * Whether Cloudflare answered with a refusal (a 4xx), so the call changed
 * nothing. A 5xx, a timeout or a dropped connection doesn't say.
 */
export function isRefusal(error: unknown): boolean {
  if (!(error instanceof CfError) || error.httpStatus === null) return false;
  return error.httpStatus >= 400 && error.httpStatus < 500 && error.httpStatus !== 408;
}

/**
 * Whether Cloudflare answered 10007 ("This Worker does not exist on your
 * account"). Right after a brand-new Worker is uploaded, Cloudflare's
 * follow-up endpoints (subdomain, schedules, deployments) can briefly answer
 * 10007 while the new script propagates; narrower than `not_found` so a
 * missing D1 database, KV namespace, Workflow or queue is never retried.
 */
export function isWorkerNotFound(error: unknown): boolean {
  return error instanceof CfError && error.apiCodes.includes(10007);
}
