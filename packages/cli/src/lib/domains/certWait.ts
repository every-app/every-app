/**
 * Waiting until a new Gateway's addresses answer over HTTPS: its own host,
 * and the wildcard its apps share (lib/domains/wildcard.ts), asked through
 * a name no app has. At a zone's root both are covered by the zone's
 * Universal certificate, which is there already unless the zone is new to
 * Cloudflare. Below the root the Gateway's Custom Domain gets a certificate
 * of its own, which lists `*.<host>` too and usually takes a minute or two,
 * almost always under five; until then HTTPS fails. Waiting is only for the
 * person at the other end: the URL is said once it works.
 *
 * The probes resolve each hostname at its zone's nameservers, which serve a
 * record as soon as it exists: the first one goes out at once. A new Gateway waits for certificates.
 * An upgrade verifies the staged route before removing app domains.
 */
import { setTimeout } from "node:timers/promises";
import { EveryAppError } from "@/lib/errors";
import { CLI, thisCommand } from "@/lib/output/command";
import type { EventSink } from "@/lib/output/events";
import { elapsed } from "@/lib/output/time";
import { probeHttps, type HttpsAnswer, type NoAnswerKind } from "./https";
import { appWildcardName, wildcardProbeHost } from "./wildcard";

export const APP_ROUTE_CHECK_PATH = "/.well-known/everyapp-gateway";
const DEFAULT_MAX_WAIT_MS = 600_000;
const DEFAULT_POLL_MS = 3_000;
const DEFAULT_PROGRESS_EVERY_MS = 15_000;

interface CertificateWaitOptions {
  hosts: readonly string[];
  /** The app base domain whose wildcard address must answer too. */
  wildcard?: string;
  out: EventSink;
  step: string;
  maxWaitMs?: number;
  pollMs?: number;
  progressEveryMs?: number;
  /** One HTTPS request to the URL; any answer means it works (tests replace it). */
  probe?: (url: string) => Promise<HttpsAnswer>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

interface CertificateWaitResult {
  /** As a person reads them: a hostname, or the wildcard (`*.apps.example.com`). */
  ready: string[];
  pending: string[];
}

/** What the hostnames are waiting for, from each one's last probe. */
function waitingFor(kinds: Map<string, NoAnswerKind>): string {
  const of = (kind: NoAnswerKind) =>
    [...kinds].filter(([, k]) => k === kind).map(([host]) => host);
  const parts: string[] = [];
  const tls = of("tls");
  if (tls.length > 0) {
    parts.push(`Waiting for ${tls.length === 1 ? "a certificate" : "certificates"}: ${tls.join(", ")}`);
  }
  const dns = of("dns");
  if (dns.length > 0) {
    parts.push(
      `Waiting for DNS: ${dns.join(", ")} ${dns.length === 1 ? "has" : "have"} no record at the zone's nameservers yet`,
    );
  }
  const other = of("other");
  if (other.length > 0) {
    parts.push(`Waiting for ${other.join(", ")} to answer`);
  }
  return parts.join("; ");
}

/**
 * Poll every address until HTTPS to it works, for up to ten minutes,
 * saying what it waits for and how long it has been every 15 seconds.
 * Addresses still waiting then get a CERT_PENDING warning; nothing fails.
 */
export async function waitForCertificates({
  hosts,
  wildcard,
  out,
  step,
  maxWaitMs = DEFAULT_MAX_WAIT_MS,
  pollMs = DEFAULT_POLL_MS,
  progressEveryMs = DEFAULT_PROGRESS_EVERY_MS,
  probe,
  sleep = setTimeout,
  now = Date.now,
}: CertificateWaitOptions): Promise<CertificateWaitResult> {
  const started = now();
  const ready: string[] = [];
  const probeHost = wildcard ? wildcardProbeHost(wildcard) : null;
  /** A probed hostname as a person reads it. */
  const shown = (host: string) => (host === probeHost ? appWildcardName(wildcard!) : host);
  let pending = [...new Set([...hosts, ...(probeHost ? [probeHost] : [])])];
  let lastProgress: number | null = null;
  const request = probe ?? ((url: string) => probeHttps(url));

  while (pending.length > 0) {
    const answers = await Promise.all(
      pending.map((host) => request(`https://${host}/`)),
    );
    const waiting = new Map<string, NoAnswerKind>();
    for (const [index, host] of pending.entries()) {
      const answer = answers[index]!;
      if (!answer.answered) {
        waiting.set(host, answer.kind);
        continue;
      }
      ready.push(shown(host));
      out.emit({
        type: "progress",
        step,
        message: `${shown(host)} answers over HTTPS.`,
        data: { host: shown(host) },
      });
    }
    pending = [...waiting.keys()];
    if (pending.length === 0) break;
    const named = new Map([...waiting].map(([host, kind]) => [shown(host), kind]));

    const waited = now() - started;
    if (waited >= maxWaitMs) {
      const names = [...named.keys()];
      // Cloudflare's certificate for the Gateway's host has always listed
      // the wildcard below it; if one ever doesn't, a certificate that does
      // is Cloudflare's paid add-on.
      const paid =
        probeHost && waiting.get(probeHost) === "tls" && names.length === 1
          ? ` If only ${names[0]} never gets one, order an advanced certificate for it in Cloudflare (SSL/TLS → Edge Certificates; a paid add-on, https://www.cloudflare.com/plans/).`
          : "";
      out.emit({
        type: "warning",
        code: "CERT_PENDING",
        step,
        message: `${names.join(", ")} ${names.length === 1 ? "doesn't" : "don't"} answer over HTTPS after ${elapsed(waited)}\nThe certificate usually comes within five minutes; the Gateway serves ${names.length === 1 ? "it" : "them"} as soon as it does. If it never comes, check the zone's CAA records allow Cloudflare's certificate authorities.${paid}`,
        data: { hosts: names, rerun: `${CLI} status`, rerunNote: "to check later" },
      });
      pending = names;
      break;
    }
    if (lastProgress === null || now() - lastProgress >= progressEveryMs) {
      out.emit({
        type: "progress",
        step,
        message: `${waitingFor(named)} (usually under five minutes)...`,
        data: { hosts: [...named.keys()], waitedMs: waited, waitingFor: Object.fromEntries(named) },
      });
      lastProgress = now();
    }
    await sleep(pollMs);
  }
  return { ready, pending: pending.map(shown) };
}

/**
 * A certificate, an Access login, or another Worker can all answer HTTPS.
 * Require the staged version on an unused name, with the old domains still
 * attached. A retry always tests again, even if DNS was created last time.
 */
export async function verifyAppRoute(
  base: string,
  probeHost: string,
  version: string,
  out: EventSink,
  { probe = probeHttps, sleep = setTimeout, maxWaitMs = DEFAULT_MAX_WAIT_MS, now = Date.now, accessPending = false }:
    Pick<CertificateWaitOptions, "probe" | "sleep" | "maxWaitMs" | "now"> & { accessPending?: boolean } = {},
): Promise<void> {
  const name = appWildcardName(base);
  const url = `https://${probeHost}${APP_ROUTE_CHECK_PATH}`;
  const started = now();
  let nextProgress = 0;
  for (;;) {
    const answer = await probe(url);
    if (answer.answered && answer.status === 204 && answer.gatewayVersion === version) return;
    const waited = now() - started;
    const { problem, fix } = routeProblem(answer, name, url);
    if (waited >= maxWaitMs || (!accessPending && answer.answered && answer.access)) {
      throw new EveryAppError(
        "APP_ROUTE_UNVERIFIED",
        `Couldn't verify ${name} over HTTPS after ${elapsed(waited)} because ${problem}\nThe update stopped before changing any more app addresses.`,
        { fix, rerun: thisCommand(), rerunNote: "after fixing the shared address", data: { url } },
      );
    }
    if (waited >= nextProgress) {
      const message = answer.answered && answer.access
        ? "Retrying Access check"
        : "Retrying address check";
      out.emit({ type: "progress", step: "gateway.tls", message, data: { problem, waitedMs: waited, wildcard: name } });
      nextProgress = waited + DEFAULT_PROGRESS_EVERY_MS;
    }
    await sleep(Math.min(DEFAULT_POLL_MS, maxWaitMs - waited));
  }
}

function routeProblem(answer: HttpsAnswer, name: string, url: string): { problem: string; fix: string } {
  if (answer.answered) {
    if (answer.access) {
      return {
        problem: "Access requires sign-in",
        fix: `check that the Gateway manages the Access application for ${name} and that its rules have propagated, then retry\n${url}`,
      };
    }
    return {
      problem: `HTTP ${answer.status} did not identify this Gateway`,
      fix: `check that the Worker route ${name}/* points to this Gateway and the release supports the shared address check`,
    };
  }
  switch (answer.kind) {
    case "dns":
      return {
        problem: "DNS did not resolve",
        fix: `check that ${name} has a proxied AAAA record pointing to 100:: and wait for DNS to update`,
      };
    case "tls":
      return {
        problem: "the certificate was not accepted",
        fix: `check Edge Certificates for an active certificate covering ${name} and check the zone's CAA records`,
      };
    case "other":
      return { problem: "no HTTPS response", fix: `check connectivity and the Worker route for ${name}/*` };
  }
}
