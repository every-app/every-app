// Transcription on this Mac: the models on offer (from the catalog), their downloads, the speech
// engine and the local OpenAI-compatible server. Meetings use it through Settings → Speech to text
// → On this Mac (transcription.ts hands the helper `localTranscriptionServer()`); dictation uses
// the same models, the same engine and the same server. main (index.ts) makes the one instance.
// No Electron import (tested): Electron's fetch and utility process are passed in.

import { EventEmitter } from "node:events";
import type { LocalModelInfo, LocalModelsSnapshot } from "@shared/localModels";
import type { TranscriptionServerParams } from "@shared/transcriptionServer";
import { bundledCatalog, catalogPicks, downloadUrl, offeredModels, recommendedModelId, type Catalog, type OfferedModel } from "./catalog";
import type { FetchLike } from "./download";
import { LocalEngine, type LocalTranscript, type SpawnEngine, type TranscribeOptions } from "./engine";
import { LocalTranscriptionServer } from "./server";
import { ModelStore, type StoreEntry } from "./store";
import { isSilent } from "./wav";

export type { LocalTranscript, TranscribeOptions } from "./engine";
export type { EngineProcess, SpawnEngine } from "./engine";
export type { FetchLike } from "./download";

export interface LocalModelsOptions {
  /** Where models are kept: userData/models. */
  dir: string;
  /** transcribe.cpp's version (the bundled transcribe-cpp package's): models that need a newer
   * engine aren't offered. */
  engineVersion: string;
  /** `process.arch`: Apple silicon runs models on the GPU, Intel on the CPU. */
  arch: string;
  /** The Mac's preferred languages, for the catalog's picks and grades. */
  languages: readonly string[];
  fetch: FetchLike;
  spawnEngine: SpawnEngine;
  log?: (line: string) => void;
  catalog?: Catalog;
  freeBytes?: (dir: string) => Promise<number | undefined>;
  /** Engine knobs, for tests. */
  engine?: { idleMs?: number; loadTimeoutMs?: number; startTimeoutMs?: number };
  retryDelaysMs?: readonly number[];
}

/** Why a model can't be used yet, in words for a person. */
export class LocalModelNotReadyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LocalModelNotReadyError";
  }
}

interface Offer {
  offered: OfferedModel;
  entry: StoreEntry;
}

export class LocalModels extends EventEmitter<{ change: [LocalModelsSnapshot] }> {
  private readonly catalog: Catalog;
  private readonly store: ModelStore;
  private readonly engine: LocalEngine;
  private readonly server: LocalTranscriptionServer;
  private offers = new Map<string, Offer>();
  private order: string[] = [];
  private recommended?: string;
  private picks = new Map<string, LocalModelInfo["picks"]>();
  private changeTimer?: NodeJS.Timeout;
  private lastEmit = 0;
  /** Resolves once what's on disk has been read. */
  readonly loaded: Promise<void>;

  constructor(private readonly options: LocalModelsOptions) {
    super();
    this.catalog = options.catalog ?? bundledCatalog;
    this.store = new ModelStore({
      dir: options.dir,
      fetch: options.fetch,
      ...(options.log ? { log: options.log } : {}),
      ...(options.freeBytes ? { freeBytes: options.freeBytes } : {}),
      ...(options.retryDelaysMs ? { retryDelaysMs: options.retryDelaysMs } : {}),
    });
    this.engine = new LocalEngine({ spawn: options.spawnEngine, ...(options.log ? { log: options.log } : {}), ...options.engine });
    this.server = new LocalTranscriptionServer(
      {
        readyModels: () => this.readyModelIds(),
        transcribe: (id, pcm, opts) => this.transcribe(id, pcm, opts),
      },
      options.log,
    );
    this.buildOffers();
    this.store.on("change", () => this.changed());
    this.engine.on("change", () => this.changed(true));
    this.loaded = this.store.load([...this.offers.values()].map((o) => o.entry)).then(() => {
      this.buildOffers();
      this.changed(true);
    });
  }

  private buildOffers(): void {
    const offered = offeredModels(this.catalog, {
      engineVersion: this.options.engineVersion,
      arch: this.options.arch,
      languages: this.options.languages,
      downloaded: new Set(this.store.idsOnDisk()),
    });
    this.picks = catalogPicks(this.catalog, offered, this.options);
    this.recommended = recommendedModelId(offered, this.picks);
    this.offers = new Map(
      offered.map((o) => [
        o.model.id,
        {
          offered: o,
          entry: {
            id: o.model.id,
            name: o.model.name,
            revision: o.model.revision,
            previousRevisions: o.model.previousRevisions,
            url: downloadUrl(o.model, o.file),
            filename: o.file.filename,
            size: o.file.size,
            sha256: o.file.sha256,
          },
        },
      ]),
    );
    // The suggested model first, then the catalog's picks, then the rest in the catalog's order.
    const rank = (id: string) => (id === this.recommended ? 0 : this.picks.has(id) ? 1 : 2);
    this.order = offered.map((o) => o.model.id).sort((a, b) => rank(a) - rank(b));
  }

  /** Progress comes many times a second; the window needs a few. */
  private changed(now = false): void {
    const due = this.lastEmit + 250 - Date.now();
    if (now || due <= 0) {
      if (this.changeTimer) clearTimeout(this.changeTimer);
      this.changeTimer = undefined;
      this.lastEmit = Date.now();
      this.emit("change", this.snapshot());
      return;
    }
    this.changeTimer ??= setTimeout(() => {
      this.changeTimer = undefined;
      this.lastEmit = Date.now();
      this.emit("change", this.snapshot());
    }, due);
    this.changeTimer.unref?.();
  }

  /** The models on offer with their state, for the window and dictation. */
  snapshot(): LocalModelsSnapshot {
    return {
      models: this.order.map((id) => {
        const { offered, entry } = this.offers.get(id)!;
        return { ...offered.info, recommended: id === this.recommended, picks: this.picks.get(id) ?? [], status: this.store.status(entry) };
      }),
      ...(this.recommended ? { recommendedId: this.recommended } : {}),
      engine: this.engine.snapshot,
      engineVersion: this.options.engineVersion,
    };
  }

  /** The suggested model's id (Cohere Transcribe 2 Nano while the catalog offers it). */
  get recommendedId(): string | undefined {
    return this.recommended;
  }

  /** `chosen` when it's on offer, else the suggested model. "" means "not chosen". */
  resolveModelId(chosen: string | undefined): string | undefined {
    return chosen && this.offers.has(chosen) ? chosen : this.recommended;
  }

  /** Display name, for messages. */
  modelName(id: string): string {
    return this.offers.get(id)?.offered.model.name ?? id;
  }

  /** Ids of the models on this Mac that can be used now. */
  readyModelIds(): string[] {
    return this.order.filter((id) => this.store.readyPath(this.offers.get(id)!.entry) !== undefined);
  }

  private offer(id: string): Offer {
    const offer = this.offers.get(id);
    if (!offer) throw new LocalModelNotReadyError(`“${id}” isn't a model Every App offers. Choose one in Settings → Speech to text.`);
    return offer;
  }

  /** Downloads a model (resuming what's there). Resolves when it's in or cancelled; rejects, in
   * words for a person, when it fails (the status says so too). */
  async download(id: string): Promise<void> {
    await this.store.download(this.offer(id).entry);
  }

  /** Stops a download; what it fetched is kept for next time. Also clears a failed state. */
  cancel(id: string): void {
    this.store.cancel(this.offer(id).entry.id);
  }

  /** Deletes a model's files (unloading it first if it's loaded). */
  async delete(id: string): Promise<void> {
    const { entry } = this.offer(id);
    if (this.engine.loadedModelId === id) this.engine.unload(`unloaded: ${id} is being deleted`);
    await this.store.delete(entry);
    this.buildOffers();
    this.changed(true);
  }

  private readyModel(id: string): { id: string; path: string } {
    const { entry } = this.offer(id);
    const path = this.store.readyPath(entry);
    if (path) return { id, path };
    const status = this.store.status(entry);
    if (status.state === "downloading" || status.state === "verifying") {
      const pct = status.state === "downloading" && status.totalBytes ? ` (${Math.floor((status.receivedBytes / status.totalBytes) * 100)}%)` : "";
      throw new LocalModelNotReadyError(`${entry.name} is still downloading${pct}. Wait for it to finish, or choose another way to transcribe in Settings → Speech to text.`);
    }
    throw new LocalModelNotReadyError(`${entry.name} isn't downloaded yet. Download it in Settings → Speech to text, or choose another way to transcribe.`);
  }

  /**
   * The local server for `modelId`, as a person's own server is handed to the helper: `{ baseUrl,
   * model, apiKey }`, with the model loading in the background. Throws LocalModelNotReadyError when
   * the model isn't on this Mac yet.
   */
  async localTranscriptionServer(modelId: string): Promise<Required<TranscriptionServerParams>> {
    const model = this.readyModel(modelId);
    const { baseUrl, apiKey } = await this.server.start();
    void this.engine.warm(model);
    return { baseUrl, model: modelId, apiKey };
  }

  /** Transcribes 16 kHz mono float32 directly (no HTTP), after the requests before it. Silence is
   * answered "" without the model, which would make words up from it. */
  transcribe(modelId: string, pcm: Float32Array, options: TranscribeOptions = {}): Promise<LocalTranscript> {
    let model: { id: string; path: string };
    try {
      model = this.readyModel(modelId);
    } catch (error) {
      return Promise.reject(error);
    }
    if (isSilent(pcm)) {
      this.engine.warm(model).catch(() => {});
      return Promise.resolve({ text: "", language: "", ms: 0, backend: this.engine.snapshot.backend ?? "" });
    }
    return this.engine.transcribe(model, pcm, options);
  }

  /** Loads a model ahead of use (a recording or a dictation is about to start). */
  warm(modelId: string): void {
    try {
      void this.engine.warm(this.readyModel(modelId));
    } catch {
      // Not downloaded: the request that follows says so.
    }
  }

  /** At quit: downloads stop (keeping what they fetched), the engine and the server end. */
  async dispose(): Promise<void> {
    if (this.changeTimer) clearTimeout(this.changeTimer);
    this.store.cancelAll();
    this.engine.dispose();
    await this.server.close();
  }
}
