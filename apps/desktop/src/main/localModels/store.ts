// The downloaded speech models, under userData/models/<model id>/<revision>/<file>. A file is
// there only once it matched the catalog's SHA-256: downloads go to `<file>.part` and are renamed
// into place after the check, with the checked hash beside them in `<file>.sha256`. Like Handy:
// downloads resume, retry with backoff, stop on cancel keeping what they have, and a catalog that
// moves a model to a new revision keeps the old file working until the new one is in (and adopts
// it at once when its bytes are the same). No Electron import (tested).

import { EventEmitter } from "node:events";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { mkdir, readdir, rename, rm, statfs, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type { LocalModelStatus } from "@shared/localModels";
import { DownloadError, downloadToPartial, matchesFile, type DownloadProgress, type FetchLike } from "./download";

/** What the store needs to know about a model: where its one file comes from and what it is. */
export interface StoreEntry {
  id: string;
  /** For messages. */
  name: string;
  revision: string;
  /** Revisions the catalog pinned before, most recent first. */
  previousRevisions: readonly string[];
  url: string;
  filename: string;
  size: number;
  sha256: string;
}

export interface ModelStoreOptions {
  dir: string;
  fetch: FetchLike;
  log?: (line: string) => void;
  /** Free bytes on the volume holding `dir`; undefined when it can't be told. */
  freeBytes?: (dir: string) => Promise<number | undefined>;
  /** Waits between attempts after a failure that may pass (a dropped connection, a 5xx). */
  retryDelaysMs?: readonly number[];
  stallMs?: number;
}

/** Room left over after a download, so a model never fills the disk. */
export const FREE_SPACE_MARGIN = 512 * 1024 * 1024;

type Live =
  | { kind: "downloading"; progress: DownloadProgress; controller: AbortController; done: Promise<void> }
  | { kind: "verifying"; controller: AbortController; done: Promise<void> }
  | { kind: "failed"; error: string };

interface OnDisk {
  /** The usable file: the current revision's, else a previous one's. */
  path?: string;
  outdated?: boolean;
  partialBytes: number;
}

export async function volumeFreeBytes(dir: string): Promise<number | undefined> {
  try {
    const s = await statfs(dir);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return undefined;
  }
}

function formatSize(bytes: number): string {
  return bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`;
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });

export class ModelStore extends EventEmitter<{ change: [] }> {
  private readonly live = new Map<string, Live>();
  private readonly disk = new Map<string, OnDisk>();
  private readonly retryDelays: readonly number[];

  constructor(private readonly options: ModelStoreOptions) {
    super();
    this.retryDelays = options.retryDelaysMs ?? [2000, 4000, 8000];
  }

  get dir(): string {
    return this.options.dir;
  }

  /** `<dir>/<id>/<revision>/<file name>`. */
  filePath(entry: StoreEntry, revision = entry.revision): string {
    return join(this.options.dir, entry.id, revision, basename(entry.filename));
  }

  private partialPath(entry: StoreEntry): string {
    return `${this.filePath(entry)}.part`;
  }

  /** Model ids with a folder here (downloaded, or partly), whether or not the catalog offers them. */
  idsOnDisk(): string[] {
    try {
      return readdirSync(this.options.dir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name);
    } catch {
      return [];
    }
  }

  /** Reads what's on disk for `entries` (at launch, and after the catalog changes), and drops
   * partial downloads of revisions the catalog no longer wants. */
  async load(entries: readonly StoreEntry[]): Promise<void> {
    for (const entry of entries) {
      try {
        for (const revision of await readdir(join(this.options.dir, entry.id))) {
          if (revision === entry.revision) continue;
          const stale = join(this.options.dir, entry.id, revision, `${basename(entry.filename)}.part`);
          if (existsSync(stale)) await rm(stale, { force: true });
        }
      } catch {
        // No folder for it: nothing downloaded.
      }
      this.refresh(entry);
    }
  }

  /** Re-reads one model's files. */
  refresh(entry: StoreEntry): void {
    const current = this.filePath(entry);
    let partialBytes = 0;
    try {
      partialBytes = statSync(this.partialPath(entry)).size;
    } catch {
      // none
    }
    if (existsSync(current)) {
      this.disk.set(entry.id, { path: current, partialBytes });
      return;
    }
    for (const revision of entry.previousRevisions) {
      const older = this.filePath(entry, revision);
      if (existsSync(older)) {
        this.disk.set(entry.id, { path: older, outdated: true, partialBytes });
        return;
      }
    }
    this.disk.set(entry.id, { partialBytes });
  }

  private onDisk(entry: StoreEntry): OnDisk {
    let found = this.disk.get(entry.id);
    if (!found) {
      this.refresh(entry);
      found = this.disk.get(entry.id)!;
    }
    return found;
  }

  /** The file to load, when the model is on this Mac. */
  readyPath(entry: StoreEntry): string | undefined {
    const live = this.live.get(entry.id);
    if (live && live.kind !== "failed" && !this.onDisk(entry).path) return undefined;
    return this.onDisk(entry).path;
  }

  status(entry: StoreEntry): LocalModelStatus {
    const live = this.live.get(entry.id);
    if (live?.kind === "downloading") return { state: "downloading", ...live.progress };
    if (live?.kind === "verifying") return { state: "verifying", totalBytes: entry.size };
    const disk = this.onDisk(entry);
    if (disk.path && !disk.outdated) return { state: "ready" };
    if (live?.kind === "failed") return { state: "failed", error: live.error, receivedBytes: disk.partialBytes, totalBytes: entry.size };
    if (disk.path) return { state: "ready", outdated: true };
    if (disk.partialBytes > 0) return { state: "partial", receivedBytes: disk.partialBytes, totalBytes: entry.size };
    return { state: "absent" };
  }

  isBusy(id: string): boolean {
    const live = this.live.get(id);
    return !!live && live.kind !== "failed";
  }

  /**
   * Downloads the current revision (resuming a partial one). Resolves when it's in, or when it's
   * cancelled; rejects with the reason, in words for a person, when it fails for good. A second
   * call while one is running joins it.
   */
  download(entry: StoreEntry): Promise<void> {
    const live = this.live.get(entry.id);
    if (live && live.kind !== "failed") return live.done;
    if (this.onDisk(entry).path && !this.onDisk(entry).outdated) return Promise.resolve();
    const controller = new AbortController();
    const record: Live & { kind: "downloading" } = {
      kind: "downloading",
      progress: { receivedBytes: this.onDisk(entry).partialBytes, totalBytes: entry.size },
      controller,
      done: Promise.resolve(),
    };
    this.live.set(entry.id, record);
    record.done = this.run(entry, controller).finally(() => this.emit("change"));
    this.emit("change");
    return record.done;
  }

  private async run(entry: StoreEntry, controller: AbortController): Promise<void> {
    const log = this.options.log ?? (() => {});
    try {
      if (await this.adoptIdenticalRevision(entry, controller.signal)) {
        this.live.delete(entry.id);
        return;
      }
      await mkdir(join(this.options.dir, entry.id, entry.revision), { recursive: true });
      for (let attempt = 0; ; attempt++) {
        await this.checkFreeSpace(entry);
        try {
          const outcome = await downloadToPartial(
            { url: entry.url, partialPath: this.partialPath(entry), size: entry.size, sha256: entry.sha256 },
            {
              fetch: this.options.fetch,
              signal: controller.signal,
              ...(this.options.stallMs ? { stallMs: this.options.stallMs } : {}),
              onProgress: (progress) => {
                const live = this.live.get(entry.id);
                if (live?.kind === "downloading") live.progress = progress;
                this.emit("change");
              },
              onVerifying: () => {
                const live = this.live.get(entry.id);
                if (live && live.kind !== "failed") this.live.set(entry.id, { kind: "verifying", controller: live.controller, done: live.done });
                this.emit("change");
              },
            },
          );
          if (outcome === "cancelled") {
            log(`local models: ${entry.id} download cancelled; the partial file is kept`);
            this.live.delete(entry.id);
            this.refresh(entry);
            return;
          }
          await this.install(entry);
          log(`local models: ${entry.id} downloaded and verified`);
          this.live.delete(entry.id);
          return;
        } catch (error) {
          const retryable = error instanceof DownloadError && error.retryable;
          const delay = this.retryDelays[attempt];
          if (!retryable || delay === undefined || controller.signal.aborted) throw error;
          log(`local models: ${entry.id} attempt ${attempt + 1} failed (${(error as Error).message}); retrying in ${Math.round(delay / 1000)} s`);
          await sleep(delay, controller.signal);
          if (controller.signal.aborted) {
            this.live.delete(entry.id);
            this.refresh(entry);
            return;
          }
          const live = this.live.get(entry.id);
          if (live?.kind === "verifying") this.live.set(entry.id, { kind: "downloading", progress: { receivedBytes: 0, totalBytes: entry.size }, controller, done: live.done });
        }
      }
    } catch (error) {
      if (controller.signal.aborted) {
        this.live.delete(entry.id);
        this.refresh(entry);
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      log(`local models: ${entry.id} download failed: ${message}`);
      this.live.set(entry.id, { kind: "failed", error: message });
      this.refresh(entry);
      throw new Error(`Couldn't download ${entry.name}. ${message}`);
    }
  }

  private async checkFreeSpace(entry: StoreEntry): Promise<void> {
    const free = await (this.options.freeBytes ?? volumeFreeBytes)(this.options.dir);
    if (free === undefined) return;
    const needed = entry.size - this.onDiskPartial(entry) + FREE_SPACE_MARGIN;
    if (free < needed) {
      throw new DownloadError(`It needs ${formatSize(needed)} free, and this Mac has ${formatSize(free)}.`, false);
    }
  }

  private onDiskPartial(entry: StoreEntry): number {
    try {
      return statSync(this.partialPath(entry)).size;
    } catch {
      return 0;
    }
  }

  /** The verified `.part` becomes the model file; other revisions of the model go. */
  private async install(entry: StoreEntry): Promise<void> {
    const target = this.filePath(entry);
    await rename(this.partialPath(entry), target);
    await writeFile(`${target}.sha256`, `${entry.sha256}\n`, { mode: 0o600 });
    await this.removeOtherRevisions(entry);
    this.refresh(entry);
  }

  private async removeOtherRevisions(entry: StoreEntry): Promise<void> {
    try {
      for (const revision of await readdir(join(this.options.dir, entry.id))) {
        if (revision !== entry.revision) await rm(join(this.options.dir, entry.id, revision), { recursive: true, force: true });
      }
    } catch {
      // nothing else there
    }
  }

  /** A previous revision whose checked hash is the current file's: the same bytes (the catalog
   * only moved the file), so it's renamed into the current revision instead of downloaded. */
  private async adoptIdenticalRevision(entry: StoreEntry, signal: AbortSignal): Promise<boolean> {
    for (const revision of entry.previousRevisions) {
      const older = this.filePath(entry, revision);
      let recorded: string | undefined;
      try {
        recorded = readFileSync(`${older}.sha256`, "utf8").trim();
      } catch {
        continue;
      }
      if (recorded !== entry.sha256 || !existsSync(older)) continue;
      if (!(await matchesFile(older, entry.sha256, signal))) continue;
      signal.throwIfAborted();
      const target = this.filePath(entry);
      await mkdir(join(this.options.dir, entry.id, entry.revision), { recursive: true });
      await rename(older, target);
      await writeFile(`${target}.sha256`, `${entry.sha256}\n`, { mode: 0o600 });
      await this.removeOtherRevisions(entry);
      this.refresh(entry);
      this.options.log?.(`local models: ${entry.id} moved to revision ${entry.revision} (same file)`);
      return true;
    }
    return false;
  }

  /** Stops a running download; what it fetched is kept, so the next download resumes. */
  cancel(id: string): void {
    const live = this.live.get(id);
    if (live && live.kind !== "failed") live.controller.abort();
    else if (live?.kind === "failed") {
      this.live.delete(id);
      this.emit("change");
    }
  }

  /** Removes everything of the model: every revision and any partial download. */
  async delete(entry: StoreEntry): Promise<void> {
    const live = this.live.get(entry.id);
    if (live && live.kind !== "failed") {
      live.controller.abort();
      await live.done.catch(() => {});
    }
    this.live.delete(entry.id);
    await rm(join(this.options.dir, entry.id), { recursive: true, force: true });
    this.refresh(entry);
    this.options.log?.(`local models: ${entry.id} deleted`);
    this.emit("change");
  }

  /** Stops every download (at quit); partial files stay for next time. */
  cancelAll(): void {
    for (const live of this.live.values()) if (live.kind !== "failed") live.controller.abort();
  }
}
