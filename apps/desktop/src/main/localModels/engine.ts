// The speech engine, from main's side: one model loaded at a time, in its own process (an Electron
// utility process in the app), loaded on first use, kept warm while it's used and for a few
// minutes after, then ended. Requests queue and run one at a time (transcribe.cpp runs one
// compute per model; a meeting sends both speakers at once). A crash is retried once on a fresh
// process; a model the GPU won't load is loaded again on the CPU. No Electron import (tested).

import { EventEmitter } from "node:events";
import type { LocalEngineSnapshot } from "@shared/localModels";
import { isEngineReply, type EngineReply, type EngineRequest } from "./engineProtocol";
import { ENGINE_SAMPLE_RATE } from "./wav";

/** The engine's process, whatever runs it (utilityProcess in the app, child_process in tests). */
export interface EngineProcess {
  send(message: EngineRequest): void;
  onMessage(listener: (message: unknown) => void): void;
  onExit(listener: (code: number | null) => void): void;
  kill(): void;
}

export type SpawnEngine = (options: { cpuOnly: boolean }) => EngineProcess;

export interface EngineModel {
  id: string;
  path: string;
}

export interface TranscribeOptions {
  /** ISO 639-1; ignored by a model that doesn't know it (it then detects the language, or uses
   * its own). */
  language?: string;
  prompt?: string;
}

export interface LocalTranscript {
  text: string;
  /** What the model detected, or "" when it doesn't say. */
  language: string;
  /** The engine's own time for it. */
  ms: number;
  backend: string;
}

export interface LocalEngineOptions {
  spawn: SpawnEngine;
  log?: (line: string) => void;
  /** Unload after this long without a request. Default 5 minutes. */
  idleMs?: number;
  /** For the process to say it's up. Default 30 s. */
  startTimeoutMs?: number;
  /** For a model to load (Metal compiles its shaders the first time). Default 3 minutes. */
  loadTimeoutMs?: number;
  /** More waiting requests than this are refused (the caller says "busy"). Default 32. */
  maxQueue?: number;
}

/** The request can't be queued: too many are waiting. */
export class EngineBusyError extends Error {
  constructor() {
    super("Transcription on this Mac is busy. Try again in a moment.");
    this.name = "EngineBusyError";
  }
}

/** The engine's process ended under a request. `intended`: unloaded on purpose (a model switch,
 * a delete, quitting), not a crash. */
export class EngineExitedError extends Error {
  constructor(
    message: string,
    readonly intended: boolean,
  ) {
    super(message);
    this.name = "EngineExitedError";
  }
}

/** The engine answered with an error. `kind`: transcribe-cpp's class name. */
export class EngineRequestError extends Error {
  constructor(
    message: string,
    readonly kind?: string,
  ) {
    super(message);
    this.name = "EngineRequestError";
  }
}

interface Running {
  process: EngineProcess;
  model: EngineModel;
  cpuOnly: boolean;
  version?: string;
  backend?: string;
  started: Promise<void>;
  loaded?: Promise<void>;
  exited: boolean;
  intended: boolean;
  pending: Map<number, { resolve: (reply: EngineReply) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>;
  startWaiters: { resolve: () => void; reject: (error: Error) => void }[];
}

/** How long one transcription may take: generous, since a big model on an Intel Mac's CPU can be
 * slow; past it the process is assumed stuck and ended. */
export function transcribeTimeoutMs(samples: number): number {
  return Math.max(120_000, Math.ceil(samples / ENGINE_SAMPLE_RATE) * 8_000);
}

export class LocalEngine extends EventEmitter<{ change: [LocalEngineSnapshot] }> {
  private running?: Running;
  private queue: Promise<unknown> = Promise.resolve();
  private waiting = 0;
  private idleTimer?: NodeJS.Timeout;
  private nextId = 1;
  private lastError?: string;
  private loading = false;
  /** Models the GPU wouldn't load this run: they go straight to the CPU. */
  private readonly cpuOnly = new Set<string>();

  constructor(private readonly options: LocalEngineOptions) {
    super();
  }

  get snapshot(): LocalEngineSnapshot {
    const r = this.running;
    if (r && !r.exited) {
      return {
        state: this.loading ? "loading" : "ready",
        modelId: r.model.id,
        ...(r.backend ? { backend: r.backend } : {}),
      };
    }
    return this.lastError ? { state: "error", error: this.lastError } : { state: "off" };
  }

  /** The model that's loaded (or loading), if any. */
  get loadedModelId(): string | undefined {
    return this.running && !this.running.exited ? this.running.model.id : undefined;
  }

  /** transcribe.cpp's version, once a process has started. */
  get version(): string | undefined {
    return this.running?.version;
  }

  /** Transcribes 16 kHz mono float32 with `model`, after the requests before it. */
  transcribe(model: EngineModel, pcm: Float32Array, options: TranscribeOptions = {}): Promise<LocalTranscript> {
    return this.enqueue(() => this.run(model, pcm, options, false));
  }

  /** Loads `model` now (a recording or dictation is about to start), so the first request
   * doesn't wait for it. Failures are left for that request to report. */
  warm(model: EngineModel): Promise<void> {
    return this.enqueue(async () => {
      await this.ensureLoaded(model);
    }).catch((error: unknown) => {
      this.options.log?.(`local engine: warming ${model.id} failed: ${(error as Error).message}`);
    });
  }

  /** Ends the process now (idle, a deleted model, quitting); requests in flight fail. */
  unload(reason = "unloaded"): void {
    this.clearIdle();
    const r = this.running;
    if (!r || r.exited) return;
    this.options.log?.(`local engine: ${r.model.id} ${reason}`);
    r.intended = true;
    this.finish(r, new EngineExitedError("Transcription on this Mac was stopped.", true));
    r.process.kill();
    this.emitChange();
  }

  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    if (this.waiting >= (this.options.maxQueue ?? 32)) return Promise.reject(new EngineBusyError());
    this.waiting++;
    this.clearIdle();
    const result = this.queue.then(job).finally(() => {
      this.waiting--;
      if (this.waiting === 0) this.armIdle();
    });
    this.queue = result.catch(() => {});
    return result;
  }

  private async run(model: EngineModel, pcm: Float32Array, options: TranscribeOptions, retried: boolean): Promise<LocalTranscript> {
    const r = await this.ensureLoaded(model);
    try {
      const reply = await this.request(
        r,
        { type: "transcribe", id: 0, pcm, ...(options.language ? { language: options.language } : {}), ...(options.prompt ? { prompt: options.prompt } : {}) },
        transcribeTimeoutMs(pcm.length),
      );
      if (reply.type !== "result") throw new EngineRequestError("The engine gave no transcript.");
      this.lastError = undefined;
      return { text: reply.text, language: reply.language, ms: reply.ms, backend: r.backend ?? "" };
    } catch (error) {
      if (error instanceof EngineExitedError && !error.intended && !retried) {
        this.options.log?.(`local engine: the process ended during a transcription (${error.message}); trying once more`);
        return this.run(model, pcm, options, true);
      }
      throw error;
    }
  }

  private async ensureLoaded(model: EngineModel): Promise<Running> {
    const current = this.running;
    if (current && !current.exited && current.model.id === model.id && current.model.path === model.path && current.loaded) {
      await current.loaded;
      return current;
    }
    if (current && !current.exited) this.unload(`unloaded for ${model.id}`);
    const cpuOnly = this.cpuOnly.has(model.id);
    try {
      return await this.load(model, cpuOnly);
    } catch (error) {
      const kind = error instanceof EngineRequestError ? error.kind : undefined;
      // A missing or damaged file won't load anywhere; a GPU that won't take it may be the cause.
      if (cpuOnly || kind === "ModelFileNotFound" || kind === "ModelLoadError" || (error instanceof EngineExitedError && error.intended)) throw error;
      this.options.log?.(`local engine: ${model.id} didn't load on the GPU (${(error as Error).message}); loading it on the CPU`);
      this.cpuOnly.add(model.id);
      return await this.load(model, true);
    }
  }

  private async load(model: EngineModel, cpuOnly: boolean): Promise<Running> {
    const r = this.spawn(model, cpuOnly);
    this.loading = true;
    this.emitChange();
    const loaded = (async () => {
      await r.started;
      const reply = await this.request(r, { type: "load", id: 0, path: model.path, cpuOnly }, this.options.loadTimeoutMs ?? 180_000);
      if (reply.type !== "loaded") throw new EngineRequestError("The engine didn't load the model.");
      r.backend = reply.backend;
      this.options.log?.(`local engine: ${model.id} loaded on ${reply.backend} in ${reply.ms} ms${r.version ? ` (transcribe.cpp ${r.version})` : ""}`);
    })();
    r.loaded = loaded;
    try {
      await loaded;
      this.lastError = undefined;
      return r;
    } catch (error) {
      if (!(error instanceof EngineExitedError && error.intended)) this.lastError = (error as Error).message;
      if (!r.exited) {
        r.intended = true;
        r.process.kill();
        this.finish(r, new EngineExitedError("The model didn't load.", true));
      }
      throw error;
    } finally {
      if (this.running === r || r.exited) this.loading = false;
      this.emitChange();
    }
  }

  private spawn(model: EngineModel, cpuOnly: boolean): Running {
    const process = this.options.spawn({ cpuOnly });
    let startResolve!: () => void;
    let startReject!: (error: Error) => void;
    const started = new Promise<void>((resolve, reject) => {
      startResolve = resolve;
      startReject = reject;
    });
    started.catch(() => {});
    const r: Running = { process, model, cpuOnly, started, exited: false, intended: false, pending: new Map(), startWaiters: [{ resolve: startResolve, reject: startReject }] };
    const startTimer = setTimeout(() => {
      if (r.version !== undefined || r.exited) return;
      this.options.log?.("local engine: the process didn't start in time");
      r.intended = true;
      this.finish(r, new EngineExitedError("The speech engine didn't start.", false));
      process.kill();
    }, this.options.startTimeoutMs ?? 30_000);
    startTimer.unref?.();
    process.onMessage((message) => {
      if (!isEngineReply(message)) return;
      if (message.type === "started") {
        clearTimeout(startTimer);
        r.version = message.version;
        for (const w of r.startWaiters.splice(0)) w.resolve();
        return;
      }
      if (message.type === "log") {
        this.options.log?.(`local engine: ${message.message.slice(0, 300)}`);
        return;
      }
      const waiter = r.pending.get(message.id);
      if (!waiter) return;
      r.pending.delete(message.id);
      clearTimeout(waiter.timer);
      if (message.type === "error") waiter.reject(new EngineRequestError(message.message, message.kind));
      else waiter.resolve(message);
    });
    process.onExit((code) => {
      clearTimeout(startTimer);
      if (r.exited) return;
      if (!r.intended) this.options.log?.(`local engine: the process exited unexpectedly (${code ?? "signal"})`);
      this.finish(r, new EngineExitedError(`The speech engine stopped (${code ?? "signal"}).`, r.intended));
      if (!r.intended) this.lastError = "The speech engine stopped unexpectedly.";
      this.emitChange();
    });
    this.running = r;
    return r;
  }

  private finish(r: Running, error: EngineExitedError): void {
    if (r.exited) return;
    r.exited = true;
    for (const w of r.startWaiters.splice(0)) w.reject(error);
    for (const [, waiter] of r.pending) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    r.pending.clear();
    if (this.running === r) this.loading = false;
  }

  private request(r: Running, message: EngineRequest, timeoutMs: number): Promise<EngineReply> {
    if (r.exited) return Promise.reject(new EngineExitedError("The speech engine stopped.", r.intended));
    const id = this.nextId++;
    return new Promise<EngineReply>((resolve, reject) => {
      const timer = setTimeout(() => {
        r.pending.delete(id);
        this.options.log?.(`local engine: no answer in ${Math.round(timeoutMs / 1000)} s; ending the process`);
        r.intended = true;
        reject(new EngineRequestError("Transcription on this Mac took too long."));
        this.finish(r, new EngineExitedError("The speech engine was stuck.", true));
        r.process.kill();
        this.emitChange();
      }, timeoutMs);
      timer.unref?.();
      r.pending.set(id, { resolve, reject, timer });
      try {
        r.process.send({ ...message, id });
      } catch (error) {
        r.pending.delete(id);
        clearTimeout(timer);
        reject(new EngineExitedError(`The speech engine can't be reached (${(error as Error).message}).`, false));
      }
    });
  }

  private armIdle(): void {
    this.clearIdle();
    if (!this.running || this.running.exited) return;
    this.idleTimer = setTimeout(() => this.unload("unloaded after a while unused"), this.options.idleMs ?? 5 * 60_000);
    this.idleTimer.unref?.();
  }

  private clearIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
  }

  private emitChange(): void {
    this.emit("change", this.snapshot);
  }

  /** At quit. */
  dispose(): void {
    this.unload("stopped at quit");
  }
}
