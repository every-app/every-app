// The sign-in and the cached OAuth client ids, encrypted with Electron's `safeStorage` (its key
// lives in the macOS Keychain as "<productName> Safe Storage") and written to one 0600 file in
// userData. See desktop/README.md, "Where tokens live", for why this and not a keychain module.

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Credentials } from "./providers";
import type { ClientIdCache } from "./signin";
import { normalized } from "./url";

export interface Cipher {
  isAvailable(): boolean;
  encrypt(plain: string): Buffer;
  decrypt(data: Buffer): string;
}

interface Contents {
  version: 1;
  credentials?: Credentials;
  /** The app URL of a Gateway sign-in that ended on its own (it was refused), until the person
   * signs in again or chooses to sign out: the next launch asks for it again. */
  expired?: string;
  clients: Record<string, { clientId: string; lastUsed: number; name?: string }>;
}

export type LoadProblem = "unreadable" | undefined;

export class SecretStore implements ClientIdCache {
  private contents: Contents = { version: 1, clients: {} };
  /** Set when a saved sign-in exists but can't be decrypted (e.g. a rebuild with another
   * signature can't read the last build's Keychain key). */
  loadProblem: LoadProblem;

  /** `memoryOnly`: never read or write the file and never call the cipher, so the Keychain is
   * never touched (dev runs with a token sign-in; see config.ts `keychainDisabled`). A sign-in
   * then lasts until quit. */
  constructor(
    private readonly path: string,
    private readonly cipher: Cipher,
    private readonly memoryOnly = false,
  ) {}

  load(): void {
    this.loadProblem = undefined;
    if (this.memoryOnly || !existsSync(this.path)) return;
    try {
      const plain = this.cipher.decrypt(readFileSync(this.path));
      const parsed = JSON.parse(plain) as Contents;
      if (parsed && parsed.version === 1) {
        this.contents = { version: 1, clients: parsed.clients ?? {}, credentials: parsed.credentials };
        if (!parsed.credentials && typeof parsed.expired === "string") this.contents.expired = parsed.expired;
        // A file from 0.2.2 or earlier may also hold the key for the person's own transcription
        // server, which is gone: write the file again without it. If that can't be done now, the
        // next write drops it.
        if ("transcriptionKey" in parsed) {
          try {
            this.write();
          } catch {
            // The sign-in was read; only the tidying waits.
          }
        }
      }
    } catch {
      this.loadProblem = "unreadable";
      this.contents = { version: 1, clients: {} };
    }
  }

  get credentials(): Credentials | undefined {
    return this.contents.credentials;
  }

  /** Where a sign-in expired, when none has replaced it and the person hasn't signed out. */
  get expiredAppUrl(): string | undefined {
    return this.contents.expired;
  }

  setCredentials(credentials: Credentials | undefined): void {
    this.contents.credentials = credentials;
    delete this.contents.expired;
    this.write();
  }

  /** The sign-in to `appUrl` was refused: it goes, and the next launch knows there was one. */
  expire(appUrl: string): void {
    this.contents.credentials = undefined;
    this.contents.expired = appUrl;
    this.write();
  }

  /**
   * Keep a new sign-in in place of the one before. If it can't be written, the one before stays,
   * in memory too: it is the one still in use, and a later write of anything else (a client id)
   * must not keep the sign-in that was refused.
   */
  replaceCredentials(credentials: Credentials): void {
    const { credentials: before, expired } = this.contents;
    this.contents.credentials = credentials;
    delete this.contents.expired;
    try {
      this.write();
    } catch (error) {
      this.contents.credentials = before;
      if (expired) this.contents.expired = expired;
      throw error;
    }
  }

  entry(issuer: string): { clientId: string; lastUsed: number; name?: string } | undefined {
    return this.contents.clients[normalized(issuer)];
  }

  save(clientId: string, issuer: string, lastUsed: number, name?: string): void {
    this.contents.clients[normalized(issuer)] = { clientId, lastUsed, name };
    this.write();
  }

  forget(issuer: string): void {
    delete this.contents.clients[normalized(issuer)];
    this.write();
  }

  /** Writes atomically; refuses to write plaintext when encryption isn't available. */
  private write(): void {
    if (this.memoryOnly) return;
    if (!this.cipher.isAvailable()) throw new Error("The Keychain isn't available, so Every App can't keep a sign-in.");
    const empty = !this.contents.credentials && !this.contents.expired && Object.keys(this.contents.clients).length === 0;
    if (empty) {
      rmSync(this.path, { force: true });
      return;
    }
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.${process.pid}.tmp`;
    writeFileSync(tmp, this.cipher.encrypt(JSON.stringify(this.contents)), { mode: 0o600 });
    renameSync(tmp, this.path);
    this.loadProblem = undefined;
  }
}
