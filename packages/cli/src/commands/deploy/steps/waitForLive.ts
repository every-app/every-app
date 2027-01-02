/**
 * The live wait, the last step of a deploy: until the app's registry row in
 * D1 says `active`. The gateway makes a `binding` app active itself, on the
 * first request that reaches it over the service binding the deploy just
 * added; this step sends that request (`GET https://<hostname>/`) and reads
 * D1 after each one. The request is the trigger, D1 is the truth: no HTTP
 * status says an app is live by itself.
 *
 * The hostname needs nothing of its own: the Gateway's wildcard record and
 * certificate answer it at once. Until the gateway version with the binding
 * serves (seconds), the gateway answers 503; the wait goes on.
 *
 * Behind Cloudflare Access the request never reaches the gateway: Access
 * answers first, with a redirect to its login. That still confirms DNS, TLS
 * and Access routing for the hostname, while both the app Worker and the
 * Gateway's new binding have already been uploaded and verified. Instead of
 * waiting on the Gateway's per-minute cron (which Cloudflare can take up to
 * 15 minutes to start on a new Gateway), this step pauses briefly when the
 * Gateway was just rebound so Cloudflare isolates roll out, then marks the
 * `binding` row `active` in D1 directly. Any browser hitting a stale isolate
 * in the meantime gets an auto-refreshing 503 page.
 */
import { DELETED_APP_STATUS } from "@every-app/perimeter/registry";
import type { D1Database } from "@/lib/cf/d1";
import { probeHttps } from "@/lib/domains/https";
import { EveryAppError } from "@/lib/errors";
import { activateApp, readAppById, type Deployer } from "@/lib/gateway/registry";
import { CLI } from "@/lib/output/command";
import type { EventSink } from "@/lib/output/events";
import { elapsed } from "@/lib/output/time";

const STEP = "app.live";
const DEFAULT_MAX_WAIT_MS = 600_000;
const DEFAULT_INTERVAL_MS = 3_000;
const DEFAULT_ACCESS_SETTLE_MS = 5_000;
const PROGRESS_EVERY_MS = 15_000;

/** How the wait reaches the app, sleeps, and how long it waits (tests). */
export interface LiveWaitSeams {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  maxWaitMs?: number;
  intervalMs?: number;
  settleMs?: number;
  now?: () => number;
}

/** The command that waits, for its messages: what it leaves in place, and what to run again. */
export enum LiveWaitVerb {
  Deploy = "deploy",
}

const LEFT: Readonly<Record<LiveWaitVerb, string>> = {
  [LiveWaitVerb.Deploy]: "uploaded and bound",
};

/**
 * `live`: the registry says active. `disabled`: an admin switched it off.
 */
type LiveOutcome = "live" | "disabled";

export async function waitForLive({
  db,
  appRowId,
  appId,
  hostname,
  rebound = true,
  deployer,
  out,
  verb,
  fetch: fetchImpl,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  maxWaitMs = DEFAULT_MAX_WAIT_MS,
  intervalMs = DEFAULT_INTERVAL_MS,
  settleMs = DEFAULT_ACCESS_SETTLE_MS,
  now = Date.now,
}: {
  db: D1Database;
  appRowId: string;
  appId: string;
  hostname: string;
  /** Whether this run just redeployed the Gateway to add the binding (default: true). */
  rebound?: boolean;
  deployer?: Deployer;
  out: EventSink;
  verb: LiveWaitVerb;
} & LiveWaitSeams): Promise<{ outcome: LiveOutcome; /** The wait showed: it took a while. */ waited?: true }> {
  const url = `https://${hostname}/`;
  const started = now();
  /** Why the last request got no answer; null once one did. */
  let unanswered: string | null = "no request was sent";
  let lastProgress: number | null = null;
  let waited: true | undefined;
  const live = () => ({ outcome: "live" as const, waited });
  const warnDisabled = () => {
    out.emit({
      type: "warning",
      code: "APP_DISABLED",
      step: STEP,
      message: `${appId} is switched off in Settings → Installed apps\nIt's ${LEFT[verb]}; the Gateway serves it once an admin turns it on.`,
    });
  };

  for (;;) {
    const status = await appStatus(db, appRowId, appId);
    if (status === "active") return live();
    if (status === "disabled") {
      warnDisabled();
      return { outcome: "disabled" };
    }

    const answer = await probeHttps(url, fetchImpl);
    unanswered = answer.answered ? null : answer.reason;
    if (answer.answered) {
      if (answer.access) {
        const settle = rebound ? settleMs : 0;
        if (settle > 0) {
          waited = true;
          out.emit({
            type: "progress",
            step: STEP,
            message: `Waiting for ${appId} to go live`,
            data: { hostname, waitedMs: now() - started, answered: true, access: true },
          });
          await sleep(settle);
        }
        const activated = await activateApp(db, appRowId, { deployer, now: now() });
        if (activated === "active") return live();
        if (activated === "disabled") {
          warnDisabled();
          return { outcome: "disabled" };
        }
        if (activated === null) throw appDeletedError(appId);
        throw new EveryAppError(
          "APP_NOT_LIVE",
          `${appId} couldn't be marked live (status is ${activated})\n${appId} stays ${LEFT[verb]}.`,
          { retryable: true, rerun: `${CLI} status`, rerunNote: `then ${verb} again` },
        );
      } else if ((await appStatus(db, appRowId, appId)) === "active") {
        // The request reached the gateway, which activates a bound app on it.
        return live();
      }
    }

    const waitedMs = now() - started;
    if (waitedMs >= maxWaitMs) {
      throw new EveryAppError(
        "APP_NOT_LIVE",
        unanswered
          ? `${appId} isn't live after ${elapsed(waitedMs)}: ${url} doesn't answer (${unanswered})\n${appId} stays ${LEFT[verb]}.`
          : `${appId} isn't live after ${elapsed(waitedMs)}: the Gateway can't reach its Worker yet\n${appId} stays ${LEFT[verb]}.`,
        { retryable: true, rerun: `${CLI} status`, rerunNote: `then ${verb} again` },
      );
    }
    if (lastProgress === null || now() - lastProgress >= PROGRESS_EVERY_MS) {
      waited = true;
      out.emit({
        type: "progress",
        step: STEP,
        message: `Waiting for ${appId} to go live`,
        data: { hostname, waitedMs, answered: unanswered === null },
      });
      lastProgress = now();
    }
    await sleep(intervalMs);
  }
}

function appDeletedError(appId: string): EveryAppError {
  return new EveryAppError(
    "APP_NOT_FOUND",
    `${appId} was deleted during this run\nSomeone removed it from the Gateway while this run waited for it to go live.`,
    { retryable: true, rerunNote: "to put it back" },
  );
}

async function appStatus(
  db: D1Database,
  appRowId: string,
  appId: string,
): Promise<string> {
  const app = await readAppById(db, appRowId);
  if (!app || app.status === DELETED_APP_STATUS) {
    throw appDeletedError(appId);
  }
  return app.status;
}
