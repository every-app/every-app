// One resumable, verified download of a model file into `<final>.part`, the way Handy does it
// (src-tauri/src/managers/model/download.rs): resume from what's there with a Range request, never
// append to a reply that doesn't start exactly there, cut off a server that sends more than the
// catalog's size, give up on a transfer that stalls (keeping the bytes), and accept the file only
// when its size and SHA-256 match the catalog, the trust anchor. The caller renames the verified
// `.part` into place. No Electron import (tested).

import { createHash, type Hash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, rm, stat } from "node:fs/promises";
import { dirname } from "node:path";

/** `fetch`'s shape; main passes Electron's `net.fetch` (system proxies), tests pass `fetch`. */
export type FetchLike = (url: string, init: { headers: Record<string, string>; signal: AbortSignal; redirect: "follow" }) => Promise<Response>;

export interface DownloadTarget {
  url: string;
  /** Where the bytes go until they're verified. */
  partialPath: string;
  size: number;
  sha256: string;
}

export interface DownloadProgress {
  receivedBytes: number;
  totalBytes: number;
  /** Over the last few seconds; absent until there's enough to tell. */
  bytesPerSecond?: number;
}

export interface DownloadOptions {
  fetch: FetchLike;
  /** The person cancelled: stop and keep the partial file. */
  signal?: AbortSignal;
  onProgress?: (progress: DownloadProgress) => void;
  /** The bytes are all here and are being checked. */
  onVerifying?: () => void;
  /** No data for this long ends the attempt (the partial is kept). Default 60 s. */
  stallMs?: number;
  /** Progress at most this often. Default 100 ms. */
  progressEveryMs?: number;
  now?: () => number;
}

/** Why a download stopped. `retryable`: another attempt (resuming) may succeed. */
export class DownloadError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = "DownloadError";
  }
}

const RATE_WINDOW_MS = 5000;

/** Bytes per second over the last few seconds, from progress samples. */
export class RateMeter {
  private samples: [number, number][] = [];
  sample(bytes: number, at: number): number | undefined {
    this.samples.push([at, bytes]);
    while (this.samples.length > 2 && at - this.samples[0]![0] > RATE_WINDOW_MS) this.samples.shift();
    const [t0, b0] = this.samples[0]!;
    const span = at - t0;
    return span >= 1000 ? ((bytes - b0) * 1000) / span : undefined;
  }
}

/** The start offset of a `Content-Range: bytes <start>-<end>/<total>` header. */
export function contentRangeStart(value: string | null): number | undefined {
  const m = value ? /^bytes\s+(\d+)-\d+\/(?:\d+|\*)$/i.exec(value.trim()) : null;
  return m ? Number(m[1]) : undefined;
}

async function sizeOf(path: string): Promise<number> {
  try {
    return (await stat(path)).size;
  } catch {
    return 0;
  }
}

async function hashFile(path: string, hash: Hash, signal?: AbortSignal): Promise<void> {
  for await (const chunk of createReadStream(path, { highWaterMark: 1 << 20 })) {
    if (signal?.aborted) throw new DownloadError("cancelled", false);
    hash.update(chunk as Buffer);
  }
}

/** Check existing bytes without removing an earlier revision. */
export async function matchesFile(path: string, sha256: string, signal?: AbortSignal): Promise<boolean> {
  const hash = createHash("sha256");
  await hashFile(path, hash, signal);
  return hash.digest("hex") === sha256.toLowerCase();
}

/** Checks a complete file against `sha256`; deletes it when it doesn't match. */
export async function verifyFile(path: string, sha256: string, signal?: AbortSignal): Promise<void> {
  if (!(await matchesFile(path, sha256, signal))) {
    await rm(path, { force: true });
    throw new DownloadError("The downloaded file didn't match the catalog's checksum, so it was deleted.", false);
  }
}

/**
 * Fetches `target.url` into `target.partialPath`, resuming what's there. "completed": the partial
 * now holds exactly the catalog's bytes. "cancelled": the signal fired; the partial is kept.
 * Throws DownloadError otherwise (the partial is kept unless it's known to be bad).
 */
export async function downloadToPartial(target: DownloadTarget, options: DownloadOptions): Promise<"completed" | "cancelled"> {
  const { partialPath, size: expected } = target;
  const now = options.now ?? Date.now;
  const stallMs = options.stallMs ?? 60_000;
  const every = options.progressEveryMs ?? 100;
  if (options.signal?.aborted) return "cancelled";
  await mkdir(dirname(partialPath), { recursive: true });

  let resumeFrom = await sizeOf(partialPath);
  if (resumeFrom > expected) {
    await rm(partialPath, { force: true });
    resumeFrom = 0;
  } else if (resumeFrom === expected && expected > 0) {
    // Already all here (the app quit while checking it): check it rather than ask for nothing.
    options.onVerifying?.();
    try {
      await verifyFile(partialPath, target.sha256, options.signal);
    } catch (error) {
      if (options.signal?.aborted) return "cancelled";
      throw error;
    }
    return "completed";
  }

  // One controller for the person's cancel and the stall watchdog.
  const controller = new AbortController();
  let stalled = false;
  const onCancel = () => controller.abort();
  options.signal?.addEventListener("abort", onCancel, { once: true });
  let watchdog: NodeJS.Timeout | undefined;
  const feedWatchdog = () => {
    if (watchdog) clearTimeout(watchdog);
    watchdog = setTimeout(() => {
      stalled = true;
      controller.abort();
    }, stallMs);
    watchdog.unref?.();
  };
  const cancelledOrStalled = (error: unknown): "cancelled" => {
    if (stalled) throw new DownloadError(`The download stalled: no data for ${Math.round(stallMs / 1000)} s.`, true);
    if (options.signal?.aborted) return "cancelled";
    throw new DownloadError(`The download was interrupted (${(error as Error)?.message ?? String(error)}).`, true);
  };

  try {
    feedWatchdog();
    let response: Response;
    try {
      response = await options.fetch(target.url, {
        // No credentials of any kind: these are public files, and a stale token can break them.
        headers: resumeFrom > 0 ? { Range: `bytes=${resumeFrom}-` } : {},
        signal: controller.signal,
        redirect: "follow",
      });
    } catch (error) {
      return cancelledOrStalled(error);
    }

    // 416 to our Range: the server's file is shorter than the catalog says. Start over next time.
    if (resumeFrom > 0 && response.status === 416) {
      await response.body?.cancel().catch(() => {});
      await rm(partialPath, { force: true });
      throw new DownloadError("The server's file is smaller than the catalog says (HTTP 416).", false);
    }
    // 200 to a Range request: the whole file is coming; appending it would corrupt the partial.
    if (resumeFrom > 0 && response.status === 200) resumeFrom = 0;
    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => {});
      const retryable = response.status >= 500 || response.status === 408 || response.status === 429;
      throw new DownloadError(`Hugging Face answered HTTP ${response.status}.`, retryable);
    }
    if (resumeFrom > 0) {
      const start = contentRangeStart(response.headers.get("content-range"));
      if (start !== resumeFrom) {
        await response.body.cancel().catch(() => {});
        await rm(partialPath, { force: true });
        throw new DownloadError(`The server resumed at byte ${start ?? "?"}, not ${resumeFrom}; starting over.`, true);
      }
    }
    const length = response.headers.get("content-length");
    if (length !== null && Number.isFinite(Number(length)) && resumeFrom + Number(length) !== expected) {
      await response.body.cancel().catch(() => {});
      throw new DownloadError(`The server offers ${resumeFrom + Number(length)} bytes; the catalog says ${expected}.`, false);
    }

    // Hash what's already there first, then each new chunk: one pass over the file in all.
    const hash = createHash("sha256");
    if (resumeFrom > 0) {
      try {
        await hashFile(partialPath, hash, options.signal);
      } catch (error) {
        await response.body.cancel().catch(() => {});
        if (options.signal?.aborted) return "cancelled";
        throw error;
      }
    }
    const file = await open(partialPath, resumeFrom > 0 ? "a" : "w", 0o600);
    let received = resumeFrom;
    const rate = new RateMeter();
    let lastEmit = 0;
    const emit = (force = false) => {
      const at = now();
      if (!force && at - lastEmit < every) return;
      lastEmit = at;
      const bytesPerSecond = rate.sample(received, at);
      options.onProgress?.({ receivedBytes: received, totalBytes: expected, ...(bytesPerSecond !== undefined ? { bytesPerSecond } : {}) });
    };
    emit(true);
    try {
      const reader = response.body.getReader();
      for (;;) {
        let chunk: Awaited<ReturnType<typeof reader.read>>;
        try {
          chunk = await reader.read();
        } catch (error) {
          return cancelledOrStalled(error);
        }
        if (chunk.done) break;
        feedWatchdog();
        const bytes = chunk.value;
        // A server that sends more than the catalog's size is misbehaving: stop, and don't keep it.
        if (received + bytes.byteLength > expected) {
          await reader.cancel().catch(() => {});
          await file.close();
          await rm(partialPath, { force: true });
          throw new DownloadError(`The server sent more than the catalog's ${expected} bytes.`, false);
        }
        await file.write(bytes);
        hash.update(bytes);
        received += bytes.byteLength;
        emit();
        if (options.signal?.aborted) {
          await reader.cancel().catch(() => {});
          return "cancelled";
        }
      }
      await file.sync();
    } finally {
      await file.close().catch(() => {});
    }
    emit(true);
    if (received !== expected) throw new DownloadError(`The download ended early, at ${received} of ${expected} bytes.`, true);
    options.onVerifying?.();
    if (hash.digest("hex") !== target.sha256.toLowerCase()) {
      await rm(partialPath, { force: true });
      throw new DownloadError("The downloaded file didn't match the catalog's checksum, so it was deleted.", false);
    }
    return "completed";
  } finally {
    if (watchdog) clearTimeout(watchdog);
    options.signal?.removeEventListener("abort", onCancel);
  }
}
