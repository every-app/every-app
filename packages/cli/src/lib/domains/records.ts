/**
 * DNS records in a Cloudflare zone, read through the Cloudflare API
 * (`cf dns records list`): those at a name, and the wildcard that answers
 * a name with no records of its own; creating one (the apps' wildcard,
 * ./wildcard.ts); and deleting one (the teardown).
 */
import { listAll, runCfJson, type CfRunner } from "@/lib/cf/runner";
import { DnsRecordListOutput } from "@/lib/cf/schemas";

/** The records at exactly `name` in the zone (a wildcard's name too: `*.example.com`). */
export function dnsRecordsAt(cf: CfRunner, zoneId: string, name: string) {
  return runCfJson(
    cf,
    {
      plane: "account",
      args: [
        "dns",
        "records",
        "list",
        "-z",
        zoneId,
        "--name-exact",
        name,
        "--per-page",
        "100",
      ],
    },
    DnsRecordListOutput,
  );
}

/** The most records `listDnsRecords` reads; a result this long may be cut short. */
export const ZONE_RECORDS_READ = 5000;

/** Only records below this Gateway count towards the listing limit. */
export function listDnsRecords(cf: CfRunner, zoneId: string, base: string) {
  return listAll(cf, ["dns", "records", "list", "-z", zoneId, "--name-endswith", `.${base}`], DnsRecordListOutput, {
    perPage: 100,
    maxPages: ZONE_RECORDS_READ / 100,
  });
}

/** Create one record (`cf dns records create`). */
export async function createDnsRecord(
  cf: CfRunner,
  zoneId: string,
  record: { type: string; name: string; content: string; proxied: boolean; comment?: string },
): Promise<void> {
  await cf.run({
    plane: "account",
    mode: "json",
    args: ["dns", "records", "create", "-z", zoneId, "--body", JSON.stringify({ ttl: 1, ...record })],
  });
}

/**
 * Delete one record (`cf dns records delete`, `--force` answering cf's
 * confirmation). Only the teardown does: the Gateway's Custom Domain's own
 * record goes with its Worker.
 */
export async function deleteDnsRecord(cf: CfRunner, zoneId: string, recordId: string): Promise<void> {
  await cf.run({
    plane: "account",
    mode: "json",
    args: ["dns", "records", "delete", recordId, "-z", zoneId, "--force"],
  });
}

/**
 * The wildcard that answers `host` while it has no records of its own:
 * `*.apps.example.com` for `todo.apps.example.com`.
 */
export function wildcardOver(host: string): string {
  return `*.${host.slice(host.indexOf(".") + 1)}`;
}

/** A record as a person reads it: `CNAME legacy.example.net`. */
export function describeRecord(record: {
  type: string;
  content?: string | null;
}): string {
  return `${record.type}${record.content ? ` ${record.content}` : ""}`;
}
