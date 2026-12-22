import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { EventSink } from "@/lib/output/events";
import { gatewayOrigin, isLoopbackGateway, linkGateway } from "./index";
import { openLinkedDevStore, type LinkedDevStore } from "./store";

describe("the linked dev Gateway URL", () => {
  it("is https, or http on this machine alone", () => {
    expect(gatewayOrigin("apps.example.com")).toBe("https://apps.example.com");
    expect(gatewayOrigin("apps.example.com:8443/admin")).toBe("https://apps.example.com:8443");
    expect(gatewayOrigin("https://apps.example.com/some/path")).toBe("https://apps.example.com");
    expect(gatewayOrigin("http://localhost:3000")).toBe("http://localhost:3000");
    expect(gatewayOrigin("http://127.0.0.1:3000/")).toBe("http://127.0.0.1:3000");
    for (const bad of [
      "http://gateway.lan",
      "http://apps.example.com",
      "ftp://apps.example.com",
      "demo",
      "apps..example.com",
      "user@example.com",
    ]) {
      expect(() => gatewayOrigin(bad), bad).toThrow(expect.objectContaining({ code: "INVALID_GATEWAY_URL" }));
    }
    expect(isLoopbackGateway("http://localhost:3000")).toBe(true);
    expect(isLoopbackGateway("https://apps.example.com")).toBe(false);
  });
});

describe("the linked dev session's refresh", () => {
  const GATEWAY = "https://apps.example.com";
  const metadata = {
    issuer: GATEWAY,
    authorization_endpoint: `${GATEWAY}/oauth/authorize`,
    token_endpoint: `${GATEWAY}/oauth/token`,
    registration_endpoint: `${GATEWAY}/oauth/register`,
    revocation_endpoint: `${GATEWAY}/oauth/token`,
  };
  const out: EventSink = { emit: () => undefined, exitCode: 0, verbose: false };
  let dir: string | undefined;

  afterEach(() => {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  /** A store holding a grant whose access token is about to expire. */
  function storeWithStaleGrant(): LinkedDevStore {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "everyapp-linked-dev-"));
    const store = openLinkedDevStore(path.join(dir, "linked-dev.json"));
    store.put({
      gateway: GATEWAY,
      appId: "todo",
      clientId: "client-1",
      refreshToken: "rt-1",
      accessToken: "at-1",
      expiresAt: new Date(Date.now() + 1_000).toISOString(),
      linkedAt: new Date().toISOString(),
    });
    return store;
  }

  /** The Gateway's metadata, and `token` for the token endpoint. */
  function gatewayFetch(token: () => Promise<Response>): typeof fetch {
    return (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/.well-known/oauth-authorization-server")) return Response.json(metadata);
      if (url === metadata.token_endpoint) return token();
      throw new Error(`unexpected fetch ${url}`);
    }) as typeof fetch;
  }

  it("keeps the grant when the Gateway can't be reached or fails, and refreshes with it next time", async () => {
    const store = storeWithStaleGrant();
    const failures = [
      () => Promise.reject(new TypeError("fetch failed")),
      () => Promise.resolve(new Response("upstream error", { status: 503 })),
    ];
    for (const failure of failures) {
      const session = await linkGateway({ gateway: GATEWAY, appId: "todo", out, store, fetchImpl: gatewayFetch(failure) });
      await expect(session.token()).rejects.toThrow();
      expect(store.get(GATEWAY, "todo")).toMatchObject({ refreshToken: "rt-1" });
    }
    const session = await linkGateway({
      gateway: GATEWAY,
      appId: "todo",
      out,
      store,
      fetchImpl: gatewayFetch(async () => Response.json({ access_token: "at-2", refresh_token: "rt-2", expires_in: 3600 })),
    });
    await expect(session.token()).resolves.toBe("at-2");
    expect(store.get(GATEWAY, "todo")).toMatchObject({ refreshToken: "rt-2", accessToken: "at-2" });
  });

  it("forgets the grant once the Gateway says it has ended", async () => {
    for (const error of ["invalid_grant", "invalid_client"]) {
      const store = storeWithStaleGrant();
      const session = await linkGateway({
        gateway: GATEWAY,
        appId: "todo",
        out,
        store,
        fetchImpl: gatewayFetch(async () => Response.json({ error }, { status: 400 })),
      });
      await expect(session.token()).rejects.toMatchObject({ code: "OAUTH_SIGNIN_FAILED", data: { error } });
      expect(store.get(GATEWAY, "todo"), error).toBeNull();
    }
  });
});
