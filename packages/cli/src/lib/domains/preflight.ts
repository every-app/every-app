/**
 * Checks before a hostname becomes the Gateway's.
 *
 * A noninteractive upload can silently replace a DNS record or move a
 * Custom Domain from another Worker. Check both before first publishing a
 * hostname. A previous setup may have stopped after attaching this Gateway's
 * own Custom Domain, so allow that setup to resume.
 *
 * An app has no address of its own: the Gateway's wildcard record answers
 * its name (./wildcard.ts). The one thing that can be in its way is a
 * record at that very name, which the wildcard then doesn't answer
 * (`checkAppHost`).
 */
import { belongsToGateway, gatewayNameOf, type GatewayNames } from "@every-app/perimeter/manifest";
import { isCfError } from "@/lib/cf/errors";
import type { CfRunner } from "@/lib/cf/runner";
import { listWorkers, WORKER_LIST_LIMIT } from "@/lib/cf/workers";
import { EveryAppError } from "@/lib/errors";
import { thisCommand } from "@/lib/output/command";
import type { EventSink } from "@/lib/output/events";
import type { InstallRecord } from "@/lib/gateway/install";
import { isOneLabelBelow } from "./hostnames";
import { describeRecord, dnsRecordsAt, wildcardOver } from "./records";
import type { Zone } from "./zones";

/** Records a Custom Domain replaces, or (NS: a delegation) can't live next to. */
const CONFLICTING_TYPES = new Set(["A", "AAAA", "CNAME", "NS"]);

interface DomainPreflightOptions {
  cf: CfRunner;
  names: GatewayNames;
  out: EventSink;
  step: string;
  zone: Zone;
  /** The hostnames to check: ones the gateway doesn't publish yet. */
  domains: readonly string[];
}

/** Read ownership even when a Custom Domain has no visible DNS record. */
async function domainOwners(cf: CfRunner): Promise<Map<string, string>> {
  const owners = new Map<string, string>();
  try {
    const workers = await listWorkers(cf);
    if (workers.length >= WORKER_LIST_LIMIT) {
      throw new EveryAppError("DNS_UNREADABLE", `Can't verify the Gateway address. The Worker listing reached ${WORKER_LIST_LIMIT} entries.`, {
        fix: "use a Cloudflare account with fewer Workers",
      });
    }
    for (const worker of workers) {
      for (const domain of worker.references?.domains ?? []) {
        owners.set(domain.hostname.toLowerCase(), worker.name);
      }
    }
  } catch (error) {
    if (!isCfError(error, "auth")) throw error;
    throw new EveryAppError("DNS_UNREADABLE", "Can't check which Worker owns the Gateway address", {
      fix: "use a Cloudflare login that can list the account's Workers",
      rerun: thisCommand(),
    });
  }
  return owners;
}

/** The records at `host` in the zone, through the Cloudflare API. */
async function recordsAt(
  { cf, zone }: DomainPreflightOptions,
  host: string,
) {
  try {
    return await dnsRecordsAt(cf, zone.id, host);
  } catch (error) {
    if (!isCfError(error, "auth")) throw error;
    throw new EveryAppError(
      "DNS_UNREADABLE",
      `Can't read ${zone.name}'s DNS records with this Cloudflare login\nSo it can't tell whether publishing ${host} would replace one.`,
      {
        fix: "give the API token Zone → DNS → Read",
        rerun: thisCommand(),
      },
    );
  }
}

export async function preflightDomains(options: DomainPreflightOptions): Promise<string[]> {
  const added = [...new Set(options.domains)];
  if (added.length === 0) return [];
  const { cf, out, step, zone, names } = options;
  const owners = await domainOwners(cf);
  const conflicts: Array<{ host: string; records: string }> = [];
  const answering = (records: Array<{ type: string }>) =>
    records.filter((r) => CONFLICTING_TYPES.has(r.type.toUpperCase()));
  // Several requested hosts may share a parent.
  const wildcards = new Map<string, ReturnType<typeof recordsAt>>();
  for (const host of added) {
    const records = await recordsAt(options, host);
    const conflicting = answering(records);
    const owner = owners.get(host);
    if (owner === names.worker) {
      out.emit({
        type: "progress",
        step,
        message: `${host} is already this Gateway's Custom Domain (an earlier run published it, then stopped)`,
        data: { host },
      });
      continue;
    }
    if (owner) {
      const otherGateway = !belongsToGateway(names, owner) &&
        (gatewayNameOf(owner) !== null || owner.startsWith("every-"));
      throw new EveryAppError(
        otherGateway ? "HOST_OWNED_BY_OTHER_GATEWAY" : "DNS_RECORD_CONFLICT",
        `${host} is already served by ${owner}`,
        { fix: "choose a free Gateway address", data: { hosts: [host] } },
      );
    }
    if (conflicting.length > 0) {
      conflicts.push({ host, records: conflicting.map(describeRecord).join(", ") });
    }
    // A name with no records of its own is answered by the wildcard over
    // it (the zone's apex has none over it in the zone).
    if (records.length === 0 && host !== zone.name) {
      const name = wildcardOver(host);
      if (!wildcards.has(name)) wildcards.set(name, recordsAt(options, name));
      const covering = answering(await wildcards.get(name)!);
      if (covering.length > 0) {
        conflicts.push({ host, records: `${covering.map(describeRecord).join(", ")}, through ${name}` });
      }
    }
  }
  if (conflicts.length === 0) return added;
  const one = conflicts.length === 1;
  const which = one
    ? `${conflicts[0]!.host} already points somewhere else`
    : `${conflicts.length} hostnames already point somewhere else`;
  const records = one
    ? `Its DNS record: ${conflicts[0]!.records}.`
    : `${conflicts.map((c) => `${c.host} (${c.records})`).join("; ")}.`;
  throw new EveryAppError(
    "DNS_RECORD_CONFLICT",
    `${which}\n${records}`,
    { fix: "choose a free Gateway address outside any existing wildcard" },
  );
}

/**
 * An app's hostname against the Gateway's: one not one label below the base
 * is never served (`outsideBase`); one the Gateway doesn't serve yet must
 * have no DNS record of its own, since the wildcard answers only names
 * without any (DNS_NAME_TAKEN).
 */
export async function checkAppHost({
  cf,
  install,
  hostname,
  known,
}: {
  cf: CfRunner;
  install: Pick<InstallRecord, "appBaseDomain" | "liveDomains" | "zoneId" | "zoneName">;
  hostname: string;
  /** The Gateway already serves an app at this hostname: nothing to check. */
  known: boolean;
}): Promise<{ outsideBase: boolean; unchecked?: true }> {
  const outsideBase = !isOneLabelBelow(hostname, install.appBaseDomain);
  if (outsideBase || known || install.liveDomains.includes(hostname)) return { outsideBase };
  let records;
  try {
    records = await dnsRecordsAt(cf, install.zoneId, hostname);
  } catch (error) {
    // A normal app deploy has no DNS permission requirement. Distinguish
    // an unchecked name from a verified one so the caller can say so.
    if (isCfError(error, "auth")) return { outsideBase, unchecked: true };
    throw error;
  }
  if (records.length > 0) {
    throw new EveryAppError(
      "DNS_NAME_TAKEN",
      `${hostname} has a DNS record of its own (${records.map(describeRecord).join(", ")})\nSo the Gateway's address for its apps, *.${install.appBaseDomain}, doesn't answer that name.`,
      { fix: `delete the record in Cloudflare (${install.zoneName} → DNS), or give the app another id` },
    );
  }
  return { outsideBase };
}
