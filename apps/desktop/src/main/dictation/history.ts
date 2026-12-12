// Dictation history: the last 50 dictations, text only, on this Mac only, encrypted like the
// sign-in (safeStorage; `dictations.bin` beside `signin.bin`, 0600, written atomically). Audio is
// never kept. Signing out empties it, and turning "Keep a history" off deletes it. A dev build
// with the Keychain off keeps it in memory until quit. No Electron import (tested).

import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { DictationRecord } from "@shared/dictation";
import type { Cipher } from "../auth/store";

export const HISTORY_LIMIT = 50;

function isRecord(v: unknown): v is DictationRecord {
  if (!v || typeof v !== "object") return false;
  const r = v as Record<string, unknown>;
  return r.v === 1 && typeof r.id === "string" && typeof r.text === "string" && typeof r.createdAt === "string" && typeof r.durationMs === "number";
}

export class DictationHistory extends EventEmitter<{ change: [] }> {
  private records: DictationRecord[] = [];
  /** Bumped on every change, so the window knows to read the list again. */
  revision = 0;

  constructor(
    private readonly path: string,
    private readonly cipher: Cipher,
    private readonly memoryOnly = false,
    private readonly log: (line: string) => void = () => {},
  ) {
    super();
  }

  load(): void {
    if (this.memoryOnly || !existsSync(this.path)) return;
    try {
      const parsed = JSON.parse(this.cipher.decrypt(readFileSync(this.path))) as { version?: number; records?: unknown[] };
      this.records = (parsed.records ?? []).filter(isRecord).slice(0, HISTORY_LIMIT);
    } catch {
      // Another build's Keychain key, or a damaged file: start again rather than fail.
      this.log("dictation history: unreadable, starting a new one");
      this.records = [];
    }
  }

  /** Newest first. */
  list(): DictationRecord[] {
    return this.records.map((r) => ({ ...r }));
  }

  get newest(): DictationRecord | undefined {
    return this.records.find((r) => r.delivered !== "failed");
  }

  get(id: string): DictationRecord | undefined {
    return this.records.find((r) => r.id === id);
  }

  /** Adds one, or replaces it (a "Try again" that worked replaces its failure). */
  add(record: DictationRecord): void {
    this.records = [record, ...this.records.filter((r) => r.id !== record.id)].slice(0, HISTORY_LIMIT);
    this.changed();
  }

  remove(id: string): void {
    const before = this.records.length;
    this.records = this.records.filter((r) => r.id !== id);
    if (this.records.length !== before) this.changed();
  }

  clear(): void {
    if (this.records.length === 0 && (this.memoryOnly || !existsSync(this.path))) return;
    this.records = [];
    this.changed();
  }

  private changed(): void {
    this.revision++;
    try {
      this.write();
    } catch (error) {
      this.log(`dictation history: couldn't save (${(error as Error).message})`);
    }
    this.emit("change");
  }

  private write(): void {
    if (this.memoryOnly) return;
    if (this.records.length === 0) {
      rmSync(this.path, { force: true });
      return;
    }
    // Nothing in plaintext: without the Keychain the history isn't kept.
    if (!this.cipher.isAvailable()) throw new Error("The Keychain isn't available");
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.${process.pid}.tmp`;
    writeFileSync(tmp, this.cipher.encrypt(JSON.stringify({ version: 1, records: this.records })), { mode: 0o600 });
    renameSync(tmp, this.path);
  }
}
