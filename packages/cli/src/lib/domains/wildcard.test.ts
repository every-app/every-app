import { describe, expect, it } from "vitest";
import { createNdjsonSink } from "@/lib/output/events";
import { FakeCloudflare } from "@/test/fakeCloudflare";
import {
  appWildcardName,
  appWildcardRoute,
  ensureAppWildcard,
  isAppWildcardRecord,
  wildcardBlockedError,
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
  const events: any[] = [];
  const ensure = (options: Partial<Parameters<typeof ensureAppWildcard>[0]> = {}) =>
    ensureAppWildcard({
      cf: cloudflare.cf,
      zone: ZONE,
      base: BASE,
      out: createNdjsonSink((line) => events.push(JSON.parse(line))),
      step: "gateway.wildcard",
      ...options,
    });
  const created = () => cloudflare.cf.calls.filter((call) => call.args.slice(0, 3).join(" ") === "dns records create");
  const wildcards = () => cloudflare.dnsRecords.filter((record) => record.name === WILDCARD);
  return { cloudflare, events, ensure, created, wildcards };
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
    const { cloudflare, events, ensure, created } = zoneWith();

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
    expect(events).toEqual([]);
  });

  it("stops, unless --force-dns, when the zone has more records than it reads", async () => {
    const many = Array.from({ length: 5000 }, (_, index) => ({
      name: `host-${index}.example.com`,
      type: "TXT",
      content: "x",
    }));
    const big = zoneWith(many);
    await expect(big.ensure()).resolves.toMatchObject({
      blocked: { forceable: true, message: expect.stringContaining("more DNS records than everyapp reads") },
    });
    expect(big.created()).toEqual([]);

    await expect(big.ensure({ forceDns: true })).resolves.toEqual({ created: true });

    const host = `todo.${BASE}`;
    const hidden = zoneWith([...many, { name: host, type: "TXT", content: "must stay" }]);
    await expect(hidden.ensure({ forceDns: true, ownHosts: [host] })).resolves.toMatchObject({
      blocked: { forceable: false, message: expect.stringContaining(host) },
    });
  });

  it("does nothing when the record exists", async () => {
    const { cloudflare, events, ensure, created } = zoneWith([
      { name: WILDCARD, type: "AAAA", content: "100::", proxied: true },
      // Read no further: a proxied name below the base is not looked for.
      { name: "blog.apps.example.com", type: "CNAME", content: "site.example.net", proxied: true },
    ]);

    await expect(ensure()).resolves.toEqual({ created: false });

    expect(created()).toEqual([]);
    expect(cloudflare.dnsRecords).toHaveLength(2);
    expect(cloudflare.cf.calls.map((call) => call.args)).toEqual([
      ["dns", "records", "list", "-z", "zone-1", "--name-exact", "*.apps.example.com", "--per-page", "100"],
    ]);
    expect(events).toEqual([]);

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
  ])("is blocked, --force-dns or not, by another %s record (%s) at the wildcard", async (type, content, proxied) => {
    const { events, ensure, created, wildcards } = zoneWith([{ name: WILDCARD, type, content, proxied }]);

    for (const forceDns of [false, true]) {
      await expect(ensure({ forceDns }), `forceDns ${forceDns}`).resolves.toEqual({
        blocked: {
          message: `*.apps.example.com already points somewhere else (${type} ${content})\nThe Gateway answers every app through that one name.`,
          fix: "delete the record in Cloudflare (example.com → DNS), or install the Gateway on another name",
          forceable: false,
        },
      });
    }
    expect(created()).toEqual([]);
    expect(wildcards()).toEqual([expect.objectContaining({ type, content })]);
    expect(events).toEqual([]);
  });

  it("leaves a mail or TXT record at the wildcard next to its own", async () => {
    const { ensure, wildcards } = zoneWith([
      { name: WILDCARD, type: "TXT", content: "v=spf1 -all" },
      { name: WILDCARD, type: "MX", content: "mx.example.net" },
    ]);

    await expect(ensure()).resolves.toEqual({ created: true });
    expect(wildcards().map((record) => record.type)).toEqual(["TXT", "MX", "AAAA"]);
  });

  it("is blocked by a proxied name below the base that isn't the Gateway's, until --force-dns", async () => {
    const { events, ensure, created } = zoneWith([
      { name: "blog.apps.example.com", type: "CNAME", content: "site.example.net", proxied: true },
    ]);

    await expect(ensure()).resolves.toEqual({
      blocked: {
        message:
          "blog.apps.example.com is proxied to something else\nThe Gateway answers every proxied name below apps.example.com, so it would take it over.",
        fix: "move it off apps.example.com, or give the Gateway a domain of its own",
        forceable: true,
      },
    });
    expect(created()).toEqual([]);
    expect(events).toEqual([]);
  });

  it("names every proxied name in the way, once each, in order", async () => {
    const { ensure, created } = zoneWith([
      { name: "shop.apps.example.com", type: "A", content: "192.0.2.1", proxied: true },
      { name: "Blog.apps.example.com", type: "A", content: "192.0.2.1", proxied: true },
      { name: "blog.apps.example.com", type: "AAAA", content: "2001:db8::1", proxied: true },
      { name: "deep.er.apps.example.com", type: "CNAME", content: "site.example.net", proxied: true },
    ]);

    await expect(ensure()).resolves.toEqual({
      blocked: {
        message:
          "3 names below apps.example.com are proxied to something else: blog.apps.example.com, deep.er.apps.example.com, shop.apps.example.com\nThe Gateway answers every proxied name below apps.example.com, so it would take them over.",
        fix: "move them off apps.example.com, or give the Gateway a domain of its own",
        forceable: true,
      },
    });
    expect(created()).toEqual([]);
  });

  it("isn't blocked by the Gateway's own names, DNS-only names, or names outside the base", async () => {
    const { events, ensure, wildcards } = zoneWith([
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
    expect(events).toEqual([]);

    // The same name, not said to be the Gateway's, is in the way.
    const unowned = zoneWith([{ name: "todo.apps.example.com", type: "AAAA", content: "100::", proxied: true }]);
    await expect(unowned.ensure()).resolves.toMatchObject({ blocked: { forceable: true } });
    await expect(unowned.ensure({ ownHosts: ["chef.apps.example.com"] })).resolves.toMatchObject({
      blocked: { forceable: true },
    });
  });

  it("refuses a surviving record on an existing app even when the wildcard already exists", async () => {
    const host = `todo.${BASE}`;
    const { ensure } = zoneWith([
      { name: WILDCARD, type: "AAAA", content: "100::", proxied: true },
      { name: host, type: "AAAA", content: "100::", proxied: true },
      { name: host, type: "TXT", content: "must stay" },
    ]);
    await expect(ensure({ ownHosts: [host], checkConflicts: true, forceDns: true })).resolves.toMatchObject({
      blocked: { forceable: false, message: expect.stringContaining("TXT") },
    });
  });

  it("with --force-dns, warns which names the Gateway takes over and creates the record", async () => {
    const one = zoneWith([
      { name: "blog.apps.example.com", type: "CNAME", content: "site.example.net", proxied: true },
    ]);
    await expect(one.ensure({ forceDns: true })).resolves.toEqual({ created: true });
    expect(one.events).toEqual([
      expect.objectContaining({
        type: "warning",
        code: "DNS_RECORD_REPLACED",
        step: "gateway.wildcard",
        message:
          "The Gateway now answers blog.apps.example.com\nIt is proxied below apps.example.com, where the Gateway answers every name.",
        data: { hosts: ["blog.apps.example.com"] },
      }),
    ]);
    expect(one.wildcards()).toEqual([
      expect.objectContaining({ type: "AAAA", content: "100::", proxied: true }),
    ]);
    // The name's own record stays: everyapp deletes nothing here.
    expect(one.cloudflare.dnsRecords.map((record) => record.name)).toContain("blog.apps.example.com");

    const two = zoneWith([
      { name: "shop.apps.example.com", type: "A", content: "192.0.2.1", proxied: true },
      { name: "blog.apps.example.com", type: "A", content: "192.0.2.1", proxied: true },
    ]);
    await expect(two.ensure({ forceDns: true })).resolves.toEqual({ created: true });
    expect(two.events).toEqual([
      expect.objectContaining({
        code: "DNS_RECORD_REPLACED",
        message:
          "The Gateway now answers blog.apps.example.com, shop.apps.example.com\nThey are proxied below apps.example.com, where the Gateway answers every name.",
        data: { hosts: ["blog.apps.example.com", "shop.apps.example.com"] },
      }),
    ]);

    // Nothing to take over: nothing to warn about.
    const clear = zoneWith();
    await expect(clear.ensure({ forceDns: true })).resolves.toEqual({ created: true });
    expect(clear.events).toEqual([]);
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
    // No --force-dns to offer: it reads nothing either.
    const error = await noWrite.ensure().catch((caught: unknown) => caught);
    expect((error as { rerun?: string }).rerun).not.toContain("--force-dns");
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

describe("wildcardBlockedError", () => {
  it("has the block's words, as DNS_RECORD_CONFLICT (with --force-dns) only when that gets past it", () => {
    const block = { message: "blog.apps.example.com is proxied to something else", fix: "move it off apps.example.com" };

    const forceable = wildcardBlockedError({ ...block, forceable: true });
    expect(forceable).toMatchObject({
      code: "DNS_RECORD_CONFLICT",
      message: block.message,
      fix: block.fix,
      rerun: expect.stringMatching(/ --force-dns$/),
    });

    const stuck = wildcardBlockedError({ ...block, forceable: false });
    expect(stuck).toMatchObject({ code: "DNS_NAME_TAKEN", message: block.message, fix: block.fix });
    expect(stuck.rerunNote).toContain("after clearing");
  });

  it("offers no --force-dns for a block it can't get past", () => {
    const stuck = wildcardBlockedError({ message: "x", fix: "y", forceable: false });
    expect(stuck.rerun ?? "").not.toContain("--force-dns");
  });
});
