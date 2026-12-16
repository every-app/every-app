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
 * there).
 */
import { isCfError } from "@/lib/cf/errors";
import type { CfRunner } from "@/lib/cf/runner";
import { EveryAppError } from "@/lib/errors";
import { thisCommand } from "@/lib/output/command";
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

interface WildcardOptions {
  cf: CfRunner;
  zone: Zone;
  base: string;
  /** The Gateway's own Custom Domains, including its apps before migration. */
  ownHosts?: readonly string[];
}

function conflict(message: string, fix: string): EveryAppError {
  return new EveryAppError("DNS_NAME_TAKEN", message, {
    fix, rerun: thisCommand(), rerunNote: "after clearing the conflict",
  });
}

/** Read-only. Returns whether the shared record is already in place. */
export async function checkAppWildcard(options: WildcardOptions, rebind = false): Promise<boolean> {
  const { cf, zone, base } = options;
  const name = appWildcardName(base);
  let missing = false;
  try {
    const at = await dnsRecordsAt(cf, zone.id, name);
    const present = at.some(isAppWildcardRecord);
    missing = !present;
    const answering = at.filter((record) => !isAppWildcardRecord(record) && ANSWERING_TYPES.has(record.type.toUpperCase()));
    if (answering.length > 0) {
      throw conflict(
        `${name} already points somewhere else (${answering.map(describeRecord).join(", ")})\nThe Gateway answers every app through that one name.`,
        `choose a free Gateway address or move the existing service before retrying`,
      );
    }
    // Binding an app on an already migrated Gateway doesn't change the route.
    if (present && rebind) return true;
    const own = new Set((options.ownHosts ?? []).map((host) => host.toLowerCase()));
    const all = await listDnsRecords(cf, zone.id, base);
    if (all.length >= ZONE_RECORDS_READ) {
      throw new EveryAppError("DNS_UNREADABLE", `Can't check every subdomain below ${base}. The DNS listing reached ${ZONE_RECORDS_READ} records.`, {
        fix: "use a dedicated Gateway hostname with fewer records below it", rerun: thisCommand(), data: { missing },
      });
    }
    // Even TXT and MX records can hide the wildcard after a Custom Domain goes.
    const shadow = all.find((record) =>
      record.name.toLowerCase() !== base && own.has(record.name.toLowerCase()) && !isAppWildcardRecord(record),
    );
    if (shadow) {
      throw conflict(
        `${shadow.name} also has a ${shadow.type} record that would hide the shared address`,
        `move the extra record in ${zone.name} before updating. Keep the app's Custom Domain in place`,
      );
    }
    const names = [...new Set(all.filter((record) => record.proxied)
      .map((record) => record.name.toLowerCase())
      .filter((host) => host.endsWith(`.${base}`) && host !== name && !own.has(host)))].sort();
    if (names.length) {
      throw conflict(
        `Only Gateway apps can use proxied subdomains of ${base}\nAlready in use: ${names.join(", ")}`,
        `move ${names.length === 1 ? "that service" : "those services"} outside ${name}, then remove the old DNS ${names.length === 1 ? "record" : "records"} and retry`,
      );
    }
    return present;
  } catch (error) {
    if (!isCfError(error, "auth")) throw error;
    throw dnsPermissionError(zone, name, missing);
  }
}

function dnsPermissionError(zone: Zone, name: string, missing: boolean): EveryAppError {
  return new EveryAppError(
    "DNS_UNREADABLE",
    `Can't read or change ${zone.name}'s DNS records with this Cloudflare login\nThe Gateway needs one record there, ${name}, for its apps.`,
    { fix: "give the API token Zone → DNS → Edit", rerun: thisCommand(), data: { missing } },
  );
}

/** Repeat the check under the deployment lease before publishing the route. */
export async function ensureAppWildcard(options: WildcardOptions & { rebind?: boolean }): Promise<{ created: boolean }> {
  if (await checkAppWildcard(options, options.rebind)) return { created: false };
  const name = appWildcardName(options.base);
  try {
    await createDnsRecord(options.cf, options.zone.id, {
      ...PLACEHOLDER,
      name,
      proxied: true,
      comment: "EveryApp: every app of the Gateway here",
    });
    return { created: true };
  } catch (error) {
    if (!isCfError(error, "auth")) throw error;
    throw dnsPermissionError(options.zone, name, true);
  }
}
