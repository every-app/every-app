import { describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SecretStore, type Cipher } from "../src/main/auth/store";

/** A cipher that fails the test if anything touches it (stands in for the Keychain). */
const untouchable: Cipher = {
  isAvailable: () => {
    throw new Error("touched the Keychain");
  },
  encrypt: () => {
    throw new Error("touched the Keychain");
  },
  decrypt: () => {
    throw new Error("touched the Keychain");
  },
};

describe("SecretStore, memory only (dev without the Keychain)", () => {
  it("never reads, writes or calls the cipher", () => {
    const path = join(mkdtempSync(join(tmpdir(), "everyapp-store-")), "signin.bin");
    writeFileSync(path, "an older build's sign-in");
    const store = new SecretStore(path, untouchable, true);
    store.load();
    expect(store.loadProblem).toBeUndefined();
    expect(store.credentials).toBeUndefined();
    store.setCredentials({ kind: "token", appUrl: "http://talk.localhost:8787", token: "dev" });
    store.save("client", "https://gateway.example", Date.now());
    expect(store.credentials).toMatchObject({ kind: "token", token: "dev" });
    expect(store.entry("https://gateway.example")?.clientId).toBe("client");
    store.setCredentials(undefined);
    expect(existsSync(path)).toBe(true); // left alone
  });
});

describe("SecretStore, a sign-in that expired", () => {
  const cipher: Cipher = { isAvailable: () => true, encrypt: (plain) => Buffer.from(plain), decrypt: (data) => data.toString() };
  const open = (path: string) => {
    const store = new SecretStore(path, cipher);
    store.load();
    return store;
  };

  it("remembers where, across launches, until a sign-in or a sign-out", () => {
    const path = join(mkdtempSync(join(tmpdir(), "everyapp-store-")), "signin.bin");
    const store = open(path);
    store.setCredentials({ kind: "token", appUrl: "https://scribe.example", token: "t" });
    store.expire("https://scribe.example");
    expect(store.credentials).toBeUndefined();
    expect(open(path).expiredAppUrl).toBe("https://scribe.example");
    expect(open(path).credentials).toBeUndefined();

    // A new sign-in.
    store.replaceCredentials({ kind: "token", appUrl: "https://scribe.example", token: "t2" });
    expect(store.expiredAppUrl).toBeUndefined();
    expect(open(path).expiredAppUrl).toBeUndefined();

    // A sign-out: nothing is left, so no file either.
    store.expire("https://scribe.example");
    store.setCredentials(undefined);
    expect(store.expiredAppUrl).toBeUndefined();
    expect(existsSync(path)).toBe(false);
  });

  it("keeps it when the new sign-in can't be written", () => {
    const path = join(mkdtempSync(join(tmpdir(), "everyapp-store-")), "signin.bin");
    let available = true;
    const store = new SecretStore(path, { ...cipher, isAvailable: () => available });
    store.expire("https://scribe.example");
    available = false;
    expect(() => store.replaceCredentials({ kind: "token", appUrl: "https://scribe.example", token: "t" })).toThrow();
    expect(store.credentials).toBeUndefined();
    expect(store.expiredAppUrl).toBe("https://scribe.example");
  });
});
