/**
 * One address for all of a Gateway's apps: a proxied wildcard DNS record,
 * `*.<app base domain>`, and a wildcard route on the Gateway Worker
 * (lib/gateway/patchBuildOutput.ts). A new app then needs no DNS record and
 * no certificate of its own: its name resolves the moment it is registered,
 * and the certificate is one that is already there. At a zone's root that
 * is the zone's Universal certificate (the root and `*.<root>`); below it,
 * the certificate Cloudflare issues the Gateway's own Custom Domain, which
 * lists the hostname and `*.<hostname>` (seen live on 2026-12-11:
 * `demo.everyapp.dev`'s lists `*.demo.everyapp.dev`).
 *
 * The record is everyapp's to create, once, and the teardown's to delete.
 * Before creating it, this refuses what the wildcard would take over: a
 * record of someone else's at `*.<base>`, and any proxied name below the
 * base that isn't the Gateway's (the route answers every proxied name
 * there, whatever its record says). `--force-dns` takes those names over;
 * it never replaces another wildcard record.
 */
import { isCfError } from "@/lib/cf/errors";
import type { CfRunner } from "@/lib/cf/runner";
import { EveryAppError } from "@/lib/errors";
import { thisCommand, thisCommandWithout } from "@/lib/output/command";
import type { EventSink } from "@/lib/output/events";
import { createDnsRecord, describeRecord, dnsRecordsAt, listDnsRecords, ZONE_RECORDS_READ } from "./records";
import type { Zone } from "./zones";

/** Cloudflare's placeholder for a name only a Worker answers. */
const PLACEHOLDER = { type: "AAAA", content: "100::" } as const;

const ANSWERING_TYPES = new Set(["A", "AAAA", "CNAME", "NS"]);

/** The wildcard record's name: `*.apps.example.com`. */
export function appWildcardName(base: string): string {
  return `*.${base}`;
}

/** The route that sends every name below the base to the Gateway Worker. */
export function appWildcardRoute(base: string): string {
  return `*.${base}/*`;
}

/** A name no app has, to ask whether the wildcard answers over HTTPS. */
export function wildcardProbeHost(base: string): string {
  return `everyapp-check.${base}`;
}

type DnsRecord = Awaited<ReturnType<typeof dnsRecordsAt>>[number];

export function isAppWildcardRecord(record: DnsRecord): boolean {
  return (
    record.type.toUpperCase() === PLACEHOLDER.type &&
    record.content === PLACEHOLDER.content &&
    record.proxied !== false
  );
}

/** Why the wildcard can't be set up, as a person reads it, with what to do. */
interface WildcardBlock {
  message: string;
  fix: string;
  /** Whether `--force-dns` gets past it. */
  forceable: boolean;
}

interface EnsureWildcardOptions {
  cf: CfRunner;
  zone: Zone;
  /** The app base domain. */
  base: string;
  /** Names below the base that are the Gateway's own (its apps' old Custom Domains). */
  ownHosts?: readonly string[];
  /** Check other names even when a previous attempt created DNS. */
  checkConflicts?: boolean;
  /** Take over proxied names below the base (--force-dns). */
  forceDns?: boolean;
  out: EventSink;
  step: string;
}

/**
 * Make sure the base's wildcard record exists. `created` when this call
 * made it; `blocked` when something in the zone is in the way (nothing was
 * changed).
 */
export async function ensureAppWildcard(
  options: EnsureWildcardOptions,
): Promise<{ created: boolean; blocked?: undefined } | { blocked: WildcardBlock }> {
  const { cf, zone, base, out, step } = options;
  const name = appWildcardName(base);
  let missing = false;
  try {
    const at = await dnsRecordsAt(cf, zone.id, name);
    const present = at.some(isAppWildcardRecord);
    missing = !present;
    const answering = at.filter((record) => !isAppWildcardRecord(record) && ANSWERING_TYPES.has(record.type.toUpperCase()));
    if (answering.length > 0) {
      return {
        blocked: {
          message: `${name} already points somewhere else (${answering.map(describeRecord).join(", ")})\nThe Gateway answers every app through that one name.`,
          fix: `delete the record in Cloudflare (${zone.name} → DNS), or install the Gateway on another name`,
          forceable: false,
        },
      };
    }
    if (present && !options.checkConflicts) return { created: false };
    const own = new Set((options.ownHosts ?? []).map((host) => host.toLowerCase()));
    const all = await listDnsRecords(cf, zone.id);
    // The listing stops at ZONE_RECORDS_READ: past it, a name the Gateway
    // would take over could go unseen, so only --force-dns goes on.
    if (all.length >= ZONE_RECORDS_READ && !options.forceDns) {
      return {
        blocked: {
          message: `${zone.name} has more DNS records than everyapp reads (${ZONE_RECORDS_READ})\nThe Gateway answers every proxied name below ${base}, and it can't tell whether one is in use.`,
          fix: `check that nothing else is proxied below ${base}, or give the Gateway a domain of its own`,
          forceable: true,
        },
      };
    }
    // An exact record left behind after its Custom Domain goes shadows
    // the wildcard. Even TXT and MX records can break a working app.
    if (all.length >= ZONE_RECORDS_READ) {
      // --force-dns can consent to taking over other names, but cannot
      // waive the check that removing an app domain would break its URL.
      for (const host of own) {
        if (host !== base) all.push(...(await dnsRecordsAt(cf, zone.id, host)));
      }
    }
    const shadow = all.find((record) =>
      record.name.toLowerCase() !== base && own.has(record.name.toLowerCase()) && !isAppWildcardRecord(record),
    );
    if (shadow) {
      return {
        blocked: {
          message: `${shadow.name} also has a ${shadow.type} record that would hide the shared address`,
          fix: `move the extra record in ${zone.name} before updating. Keep the app's Custom Domain in place`,
          forceable: false,
        },
      };
    }
    const taken = all.filter((record) => {
      const host = record.name.toLowerCase();
      return (
        host.endsWith(`.${base}`) &&
        host !== name &&
        record.proxied === true &&
        !own.has(host)
      );
    });
    const names = [...new Set(taken.map((record) => record.name.toLowerCase()))].sort();
    if (names.length > 0 && !options.forceDns) {
      return {
        blocked: {
          message: `${names.length === 1 ? `${names[0]} is` : `${names.length} names below ${base} are`} proxied to something else${names.length === 1 ? "" : `: ${names.join(", ")}`}\nThe Gateway answers every proxied name below ${base}, so it would take ${names.length === 1 ? "it" : "them"} over.`,
          fix: `move ${names.length === 1 ? "it" : "them"} off ${base}, or give the Gateway a domain of its own`,
          forceable: true,
        },
      };
    }
    if (names.length > 0) {
      out.emit({
        type: "warning",
        code: "DNS_RECORD_REPLACED",
        step,
        message: `The Gateway now answers ${names.join(", ")}\n${names.length === 1 ? "It is" : "They are"} proxied below ${base}, where the Gateway answers every name.`,
        data: { hosts: names },
      });
    }
    if (present) return { created: false };
    await createDnsRecord(cf, zone.id, {
      ...PLACEHOLDER,
      name,
      proxied: true,
      comment: "EveryApp: every app of the Gateway here",
    });
    return { created: true };
  } catch (error) {
    if (!isCfError(error, "auth")) throw error;
    throw new EveryAppError(
      "DNS_UNREADABLE",
      `Can't read or change ${zone.name}'s DNS records with this Cloudflare login\nThe Gateway needs one record there, ${name}, for its apps.`,
      { fix: "give the API token Zone → DNS → Edit", rerun: thisCommandWithout("--force-dns"), authorize: false, data: { missing } },
    );
  }
}

/**
 * The error a blocked wildcard is when the run can't go on without it:
 * DNS_RECORD_CONFLICT where --force-dns gets past it (the rerun says so),
 * DNS_NAME_TAKEN where only the person can clear the way.
 */
export function wildcardBlockedError(block: WildcardBlock): EveryAppError {
  return new EveryAppError(
    block.forceable ? "DNS_RECORD_CONFLICT" : "DNS_NAME_TAKEN",
    block.message,
    { fix: block.fix, ...(!block.forceable ? { rerun: thisCommandWithout("--force-dns"), rerunNote: "after clearing the conflict" } : {}) },
  );
}
