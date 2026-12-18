import { describe, expect, it } from "vitest";
import { FakeCloudflare } from "@/test/fakeCloudflare";
import {
  appWildcardName,
  appWildcardRoute,
  ensureAppWildcard,
  isAppWildcardRecord,
  wildcardProbeHost,
} from "./wildcard";

const ZONE = { id: "zone-1", name: "example.com" };
const BASE = "apps.example.com";
const WILDCARD = "*.apps.example.com";
const AUTH_ERROR = { exitCode: 1, stderr: "┌ Error\n│ Authentication error [code: 10000]\n└\n" };

/** A zone holding `records`, and one run of `ensureAppWildcard` in it. */
function zoneWith(records: Array<{ name: string; type: string; content: string; proxied?: boolean }> = []) {
  const cloudflare = new FakeCloudflare();
  cloudflare.dnsRecords.push(...records.map((record) => ({ zoneId: ZONE.id, ...record })));
  const ensure = (options: Partial<Parameters<typeof ensureAppWildcard>[0]> = {}) =>
    ensureAppWildcard({
      cf: cloudflare.cf,
      zone: ZONE,
      base: BASE,
      ...options,
    });
  const created = () => cloudflare.cf.calls.filter((call) => call.args.slice(0, 3).join(" ") === "dns records create");
  const wildcards = () => cloudflare.dnsRecords.filter((record) => record.name === WILDCARD);
  return { cloudflare, ensure, created, wildcards };
}

describe("the apps' wildcard names", () => {
  it("are the record, its route and a name no app has, below the base", () => {
    expect(appWildcardName(BASE)).toBe("*.apps.example.com");
    expect(appWildcardRoute(BASE)).toBe("*.apps.example.com/*");
    expect(wildcardProbeHost(BASE)).toBe("everyapp-check.apps.example.com");
  });

  it("know the record by Cloudflare's placeholder, proxied", () => {
    const record = { id: "r", name: WILDCARD, type: "AAAA", content: "100::" };
    expect(isAppWildcardRecord({ ...record, proxied: true })).toBe(true);
    expect(isAppWildcardRecord({ ...record, type: "aaaa" })).toBe(true);
    expect(isAppWildcardRecord({ ...record, proxied: false })).toBe(false);
    expect(isAppWildcardRecord({ ...record, content: "2001:db8::1", proxied: true })).toBe(false);
    expect(isAppWildcardRecord({ ...record, type: "A", content: "192.0.2.1", proxied: true })).toBe(false);
  });
});

describe("ensureAppWildcard", () => {
  it("creates the record when the zone has none", async () => {
    const { cloudflare, ensure, created } = zoneWith();

    await expect(ensure()).resolves.toEqual({ created: true });

    expect(cloudflare.dnsRecords).toEqual([
      expect.objectContaining({
        zoneId: "zone-1",
        name: "*.apps.example.com",
        type: "AAAA",
        content: "100::",
        proxied: true,
      }),
    ]);
    expect(created()).toHaveLength(1);
  });

  it("refuses a potentially incomplete listing without offering a takeover", async () => {
    const big = zoneWith(Array.from({ length: 5000 }, (_, index) => ({
      name: `host-${index}.${BASE}`, type: "TXT", content: "x",
    })));
    await expect(big.ensure()).rejects.toMatchObject({ code: "DNS_UNREADABLE", authorize: false });
    expect(big.created()).toEqual([]);
    // A different subtree in the same zone has no conflict.
    await expect(big.ensure({ base: "other.example.com" })).resolves.toEqual({ created: true });
  });

  it("does not repeat the full DNS check on a routine app rebind", async () => {
    const { cloudflare, ensure, created } = zoneWith([
      { name: WILDCARD, type: "AAAA", content: "100::", proxied: true },
      // Read no further: a proxied name below the base is not looked for.
      { name: "blog.apps.example.com", type: "CNAME", content: "site.example.net", proxied: true },
    ]);

    await expect(ensure({ rebind: true })).resolves.toEqual({ created: false });

    expect(created()).toEqual([]);
    expect(cloudflare.dnsRecords).toHaveLength(2);
    expect(cloudflare.cf.calls.map((call) => call.args)).toEqual([
      ["dns", "records", "list", "-z", "zone-1", "--name-exact", "*.apps.example.com", "--per-page", "100"],
    ]);

    // Once made, a second run is that no-op.
    const fresh = zoneWith();
    await fresh.ensure();
    await expect(fresh.ensure()).resolves.toEqual({ created: false });
    expect(fresh.wildcards()).toHaveLength(1);
  });

  it.each([
    ["A", "192.0.2.1", true],
    ["AAAA", "2001:db8::1", true],
    ["CNAME", "site.example.net", false],
    // Cloudflare's placeholder, but DNS-only: not the Gateway's address.
    ["AAAA", "100::", false],
  ])("is blocked by another %s record (%s) at the wildcard", async (type, content, proxied) => {
    const { ensure, created, wildcards } = zoneWith([{ name: WILDCARD, type, content, proxied }]);

    await expect(ensure()).rejects.toMatchObject({
      code: "DNS_NAME_TAKEN",
      message: `*.apps.example.com already points somewhere else (${type} ${content})\nThe Gateway answers every app through that one name.`,
      fix: "choose a free Gateway address or move the existing service before retrying",
    });
    expect(created()).toEqual([]);
    expect(wildcards()).toEqual([expect.objectContaining({ type, content })]);
  });

  it("leaves a mail or TXT record at the wildcard next to its own", async () => {
    const { ensure, wildcards } = zoneWith([
      { name: WILDCARD, type: "TXT", content: "v=spf1 -all" },
      { name: WILDCARD, type: "MX", content: "mx.example.net" },
    ]);

    await expect(ensure()).resolves.toEqual({ created: true });
    expect(wildcards().map((record) => record.type)).toEqual(["TXT", "MX", "AAAA"]);
  });

  it("reserves proxied names for Gateway apps, even if the wildcard already exists", async () => {
    const { ensure, created } = zoneWith([
      { name: WILDCARD, type: "AAAA", content: "100::", proxied: true },
      { name: "blog.apps.example.com", type: "CNAME", content: "site.example.net", proxied: true },
    ]);
    const error = await ensure().catch((caught: unknown) => caught);
    expect(error).toMatchObject({
      code: "DNS_NAME_TAKEN",
      message: expect.stringContaining("blog.apps.example.com"),
      fix: expect.stringContaining("outside *.apps.example.com"),
      authorize: false,
    });
    expect(created()).toEqual([]);
  });

  it("names every proxied name in the way, once each, in order", async () => {
    const { ensure, created } = zoneWith([
      { name: "shop.apps.example.com", type: "A", content: "192.0.2.1", proxied: true },
      { name: "Blog.apps.example.com", type: "A", content: "192.0.2.1", proxied: true },
      { name: "blog.apps.example.com", type: "AAAA", content: "2001:db8::1", proxied: true },
      { name: "deep.er.apps.example.com", type: "CNAME", content: "site.example.net", proxied: true },
    ]);

    await expect(ensure()).rejects.toMatchObject({
      code: "DNS_NAME_TAKEN",
      message: expect.stringContaining("blog.apps.example.com, deep.er.apps.example.com, shop.apps.example.com"),
    });
    expect(created()).toEqual([]);
  });

  it("isn't blocked by the Gateway's own names, DNS-only names, or names outside the base", async () => {
    const { ensure, wildcards } = zoneWith([
      // An app's old Custom Domain: the Gateway's own.
      { name: "todo.apps.example.com", type: "AAAA", content: "100::", proxied: true },
      // DNS-only: the route never sees its requests.
      { name: "mail.apps.example.com", type: "A", content: "192.0.2.1", proxied: false },
      { name: "legacy.apps.example.com", type: "CNAME", content: "site.example.net" },
      { name: "_dmarc.apps.example.com", type: "TXT", content: "v=DMARC1; p=none" },
      // The base itself (the Gateway's host), and names that aren't below it.
      { name: "apps.example.com", type: "AAAA", content: "100::", proxied: true },
      { name: "www.example.com", type: "A", content: "192.0.2.1", proxied: true },
      { name: "example.com", type: "A", content: "192.0.2.1", proxied: true },
      { name: "myapps.example.com", type: "A", content: "192.0.2.1", proxied: true },
    ]);

    await expect(ensure({ ownHosts: ["Todo.apps.example.com"] })).resolves.toEqual({ created: true });
    expect(wildcards()).toEqual([
      expect.objectContaining({ type: "AAAA", content: "100::", proxied: true }),
    ]);

    // The same name, not said to be the Gateway's, is in the way.
    const unowned = zoneWith([{ name: "todo.apps.example.com", type: "AAAA", content: "100::", proxied: true }]);
    await expect(unowned.ensure()).rejects.toMatchObject({ code: "DNS_NAME_TAKEN" });
    await expect(unowned.ensure({ ownHosts: ["chef.apps.example.com"] })).rejects.toMatchObject({
      code: "DNS_NAME_TAKEN",
    });
  });

  it("refuses a surviving record on an existing app even when the wildcard already exists", async () => {
    const host = `todo.${BASE}`;
    const { ensure } = zoneWith([
      { name: WILDCARD, type: "AAAA", content: "100::", proxied: true },
      { name: host, type: "AAAA", content: "100::", proxied: true },
      { name: host, type: "TXT", content: "must stay" },
    ]);
    await expect(ensure({ ownHosts: [host] })).rejects.toMatchObject({
      code: "DNS_NAME_TAKEN", message: expect.stringContaining("TXT"),
    });
  });

  it("says the login can't read or change the zone's DNS as DNS_UNREADABLE", async () => {
    const unreadable = {
      code: "DNS_UNREADABLE",
      message:
        "Can't read or change example.com's DNS records with this Cloudflare login\nThe Gateway needs one record there, *.apps.example.com, for its apps.",
      fix: "give the API token Zone → DNS → Edit",
      authorize: false,
    };

    // A token without DNS Read.
    const noRead = zoneWith();
    noRead.cloudflare.cf.override(["dns", "records", "list"], AUTH_ERROR);
    await expect(noRead.ensure()).rejects.toMatchObject(unreadable);
    expect(noRead.created()).toEqual([]);

    // A token with DNS Read, without DNS Edit.
    const noWrite = zoneWith();
    noWrite.cloudflare.dnsWriteRefused = () => AUTH_ERROR;
    await expect(noWrite.ensure()).rejects.toMatchObject(unreadable);
    expect(noWrite.cloudflare.dnsRecords).toEqual([]);
  });

  it("passes any other failure on as it is", async () => {
    const { cloudflare, ensure } = zoneWith();
    cloudflare.dnsWriteRefused = () => ({
      exitCode: 1,
      stderr: "┌ Error\n│ Record quota exceeded. [code: 81045]\n└\n",
    });

    const error = await ensure().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect((error as { code?: string }).code).not.toBe("DNS_UNREADABLE");
    expect((error as Error).message).toContain("Record quota exceeded");
  });
});
