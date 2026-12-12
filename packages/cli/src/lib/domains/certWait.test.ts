import { describe, expect, it } from "vitest";
import { createNdjsonSink } from "@/lib/output/events";
import { verifyAppRoute, waitForCertificates } from "./certWait";
import type { HttpsAnswer, NoAnswerKind } from "./https";

function clock() {
  let now = 0;
  return {
    now: () => now,
    sleep: async (ms: number) => {
      now += ms;
    },
  };
}

const ANSWERS: HttpsAnswer = { answered: true, status: 200, access: false };
const noAnswer = (kind: NoAnswerKind): HttpsAnswer => ({ answered: false, reason: kind, kind });

function recorder() {
  const events: any[] = [];
  return { events, out: createNdjsonSink((line) => events.push(JSON.parse(line))) };
}

const waitingLines = (events: any[]) =>
  events.filter((e) => e.type === "progress" && e.message.startsWith("Waiting"));

describe("waitForCertificates", () => {
  it("probes at once and waits for every new hostname, saying so every 15 seconds", async () => {
    const { events, out } = recorder();
    const time = clock();
    const readyAt: Record<string, number> = {
      "https://a.apps.example.com/": 40_000,
      "https://b.apps.example.com/": 70_000,
    };
    const probed: number[] = [];

    const result = await waitForCertificates({
      hosts: ["a.apps.example.com", "b.apps.example.com", "a.apps.example.com"],
      out,
      step: "app.tls",
      probe: async (url) => {
        probed.push(time.now());
        return time.now() >= readyAt[url]! ? ANSWERS : noAnswer("tls");
      },
      ...time,
    });

    expect(result).toEqual({
      ready: ["a.apps.example.com", "b.apps.example.com"],
      pending: [],
    });
    // No pause before the first probe: the zone's nameservers serve the new
    // record at once. (This replaced a 3 s pause, and progress at 3 s, 18 s, ...)
    expect(probed[0]).toBe(0);
    // At 0 s, 15 s, 30 s, then (a ready at 42 s) 45 s, 60 s.
    expect(waitingLines(events).map((e) => e.data.waitedMs)).toEqual([0, 15_000, 30_000, 45_000, 60_000]);
    expect(waitingLines(events)[0].message).toBe(
      "Waiting for certificates: a.apps.example.com, b.apps.example.com (usually under five minutes)...",
    );
    expect(waitingLines(events).at(-1).message).toBe(
      "Waiting for a certificate: b.apps.example.com (usually under five minutes)...",
    );
    expect(events.filter((e) => e.message?.endsWith("answers over HTTPS."))).toHaveLength(2);
  });

  it("says what each hostname waits for, from its last probe", async () => {
    const { events, out } = recorder();
    const kinds: Record<string, NoAnswerKind> = {
      "https://gw.example.com/": "dns",
      "https://todo.apps.example.com/": "tls",
      "https://chef.apps.example.com/": "other",
    };

    await waitForCertificates({
      hosts: ["gw.example.com", "todo.apps.example.com", "chef.apps.example.com"],
      out,
      step: "gateway.tls",
      maxWaitMs: 1,
      probe: async (url) => noAnswer(kinds[url]!),
      ...clock(),
    });

    expect(waitingLines(events)[0]).toMatchObject({
      message:
        "Waiting for a certificate: todo.apps.example.com; Waiting for DNS: gw.example.com has no record at the zone's nameservers yet; Waiting for chef.apps.example.com to answer (usually under five minutes)...",
      data: {
        waitingFor: {
          "gw.example.com": "dns",
          "todo.apps.example.com": "tls",
          "chef.apps.example.com": "other",
        },
      },
    });
  });

  it("gives up with a warning after the limit, failing nothing", async () => {
    const { events, out } = recorder();

    const result = await waitForCertificates({
      hosts: ["todo.apps.example.com"],
      out,
      step: "app.tls",
      probe: async () => noAnswer("tls"),
      ...clock(),
    });

    expect(result).toEqual({ ready: [], pending: ["todo.apps.example.com"] });
    expect(events.at(-1)).toMatchObject({
      type: "warning",
      code: "CERT_PENDING",
      message:
        "todo.apps.example.com doesn't answer over HTTPS after 10m 00s\nThe certificate usually comes within five minutes; the Gateway serves it as soon as it does. If it never comes, check the zone's CAA records allow Cloudflare's certificate authorities.",
      data: { hosts: ["todo.apps.example.com"], rerun: expect.stringMatching(/ status$/), rerunNote: "to check later" },
    });
    expect(out.exitCode).toBe(0);
  });

  it("says nothing but progress once every hostname answers", async () => {
    const { events, out } = recorder();

    await expect(
      waitForCertificates({
        hosts: ["everyapp.example.com"],
        out,
        step: "gateway.tls",
        probe: async () => ANSWERS,
        ...clock(),
      }),
    ).resolves.toEqual({ ready: ["everyapp.example.com"], pending: [] });
    expect(events).toEqual([
      expect.objectContaining({
        type: "progress",
        step: "gateway.tls",
        message: "everyapp.example.com answers over HTTPS.",
        data: { host: "everyapp.example.com" },
      }),
    ]);
  });

  it("asks the apps' wildcard through a name no app has, and calls it *.<base>", async () => {
    const { events, out } = recorder();
    const time = clock();
    const probed = new Set<string>();

    const result = await waitForCertificates({
      hosts: ["apps.example.com"],
      wildcard: "apps.example.com",
      out,
      step: "gateway.tls",
      probe: async (url) => {
        probed.add(url);
        if (url === "https://apps.example.com/") return ANSWERS;
        return time.now() >= 6_000 ? ANSWERS : noAnswer("tls");
      },
      ...time,
    });

    expect([...probed]).toEqual(["https://apps.example.com/", "https://everyapp-check.apps.example.com/"]);
    expect(result).toEqual({ ready: ["apps.example.com", "*.apps.example.com"], pending: [] });
    expect(waitingLines(events)).toEqual([
      expect.objectContaining({
        message: "Waiting for a certificate: *.apps.example.com (usually under five minutes)...",
        data: { hosts: ["*.apps.example.com"], waitedMs: 0, waitingFor: { "*.apps.example.com": "tls" } },
      }),
    ]);
    expect(events.at(-1)).toMatchObject({
      type: "progress",
      message: "*.apps.example.com answers over HTTPS.",
      data: { host: "*.apps.example.com" },
    });
    // The probe's own name is never said.
    expect(JSON.stringify(events)).not.toContain("everyapp-check");
  });

  it("names a paid certificate only when the wildcard alone has none", async () => {
    const PAID =
      " If only *.apps.example.com never gets one, order an advanced certificate for it in Cloudflare (SSL/TLS → Edge Certificates; a paid add-on, https://www.cloudflare.com/plans/).";
    const stuck = async (kinds: Record<string, NoAnswerKind>, wildcard: string | null = "apps.example.com") => {
      const { events, out } = recorder();
      const result = await waitForCertificates({
        hosts: ["apps.example.com"],
        wildcard: wildcard ?? undefined,
        out,
        step: "gateway.tls",
        probe: async (url) => (kinds[url] ? noAnswer(kinds[url]) : ANSWERS),
        ...clock(),
      });
      return { result, warning: events.at(-1) };
    };

    const alone = await stuck({ "https://everyapp-check.apps.example.com/": "tls" });
    expect(alone.result).toEqual({ ready: ["apps.example.com"], pending: ["*.apps.example.com"] });
    expect(alone.warning).toMatchObject({
      type: "warning",
      code: "CERT_PENDING",
      message: `*.apps.example.com doesn't answer over HTTPS after 10m 00s\nThe certificate usually comes within five minutes; the Gateway serves it as soon as it does. If it never comes, check the zone's CAA records allow Cloudflare's certificate authorities.${PAID}`,
      data: { hosts: ["*.apps.example.com"] },
    });

    // The Gateway's own host has none either: the certificate is still on its way.
    const both = await stuck({
      "https://apps.example.com/": "tls",
      "https://everyapp-check.apps.example.com/": "tls",
    });
    expect(both.result).toEqual({ ready: [], pending: ["apps.example.com", "*.apps.example.com"] });
    expect(both.warning).toMatchObject({
      code: "CERT_PENDING",
      message: expect.stringMatching(/^apps\.example\.com, \*\.apps\.example\.com don't answer over HTTPS after 10m 00s\n.* serves them as soon as it does\./),
      data: { hosts: ["apps.example.com", "*.apps.example.com"] },
    });
    expect(both.warning.message).not.toContain("paid");

    // Stuck on something other than its certificate.
    for (const kind of ["dns", "other"] as const) {
      const other = await stuck({ "https://everyapp-check.apps.example.com/": kind });
      expect(other.warning.code, kind).toBe("CERT_PENDING");
      expect(other.warning.message, kind).not.toContain("paid");
    }

    // Without a wildcard, a lone hostname is only a hostname.
    const host = await stuck({ "https://apps.example.com/": "tls" }, null);
    expect(host.result).toEqual({ ready: [], pending: ["apps.example.com"] });
    expect(host.warning.message).not.toContain("paid");
  });

  it("does nothing without new hostnames", async () => {
    let slept = false;
    await expect(
      waitForCertificates({
        hosts: [],
        out: createNdjsonSink(() => undefined),
        step: "app.tls",
        sleep: async () => {
          slept = true;
        },
      }),
    ).resolves.toEqual({ ready: [], pending: [] });
    expect(slept).toBe(false);
  });
});

describe("verifyAppRoute", () => {
  const host = "everyapp-check-123.apps.example.com";
  it("waits through propagation until the staged Gateway answers", async () => {
    const time = clock();
    const staged = { answered: true, status: 204, access: false, gatewayVersion: "v2" } as const;
    const replies: HttpsAnswer[] = [noAnswer("dns"), noAnswer("tls"), { ...staged, gatewayVersion: "v1" }, staged];
    await verifyAppRoute("apps.example.com", host, "v2", recorder().out, {
      ...time, probe: async () => replies.shift()!,
    });
    expect(time.now()).toBe(9000);
  });

  it("stops at the timeout instead of warning and continuing", async () => {
    const time = clock();
    await expect(verifyAppRoute("apps.example.com", host, "v2", recorder().out, {
      ...time, probe: async () => noAnswer("tls"), maxWaitMs: 5000,
    })).rejects.toMatchObject({ code: "APP_ROUTE_UNVERIFIED", fix: expect.stringContaining("Edge Certificates") });
    expect(time.now()).toBe(5000);
  });
});
