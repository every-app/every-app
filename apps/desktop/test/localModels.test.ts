// Transcription on this Mac (src/main/localModels): which models are offered, the download's
// resume and checksum rules, the store, the engine's queue and lifetime (with a fake process),
// the local server's refusals, and the module as dictation and a recording use it. No real model
// or engine here: the dev-box check with the real engine is described in the pull request.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { connect, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCatalog, type CatalogModel } from "@handy-computer/models";
import { isModelId } from "@shared/localModels";
import { bundledCatalog, catalogPicks, downloadUrl, isOfferable, offeredModels, recommendedModelId, PREFERRED_MODEL_ID, type Catalog } from "../src/main/localModels/catalog";
import { contentRangeStart, downloadToPartial, DownloadError, type FetchLike } from "../src/main/localModels/download";
import { EngineBusyError, LocalEngine, type EngineProcess } from "../src/main/localModels/engine";
import { isEngineReply, type EngineRequest } from "../src/main/localModels/engineProtocol";
import { LocalModelNotReadyError, LocalModels } from "../src/main/localModels/index";
import { LocalTranscriptionServer } from "../src/main/localModels/server";
import { ModelStore, type StoreEntry } from "../src/main/localModels/store";
import { AudioFormatError, decodeWav, encodeWav, isSilent, resample, wavToEnginePcm } from "../src/main/localModels/wav";

const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const bytes = (n: number, seed = 7) => Uint8Array.from({ length: n }, (_, i) => (i * 31 + seed) % 251);
const tempDir = () => mkdtempSync(join(tmpdir(), "everyapp-models-"));

async function until(read: () => unknown, ms = 3000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!read()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
}

// ── The catalog ────────────────────────────────────────────────────────────────────────────────

const nano = bundledCatalog.getModel(PREFERRED_MODEL_ID)!;
/** The bundled catalog with these speech models (and its helper models, which it requires). */
const withModels = (models: CatalogModel[]): Catalog =>
  createCatalog({ ...bundledCatalog.data, models: [...bundledCatalog.models.filter((m) => m.role !== "asr"), ...models] });
const variant = (patch: Partial<CatalogModel>): CatalogModel => ({ ...nano, ...patch }) as CatalogModel;

describe("the models on offer", () => {
  it("suggests Cohere Transcribe 2 Nano from the bundled catalog, at its pinned revision and default quantization", () => {
    const offered = offeredModels(bundledCatalog, { engineVersion: bundledCatalog.transcribeCpp, arch: "arm64", languages: ["en-GB"] });
    const picks = catalogPicks(bundledCatalog, offered, { engineVersion: bundledCatalog.transcribeCpp, languages: ["en-GB"] });
    expect(recommendedModelId(offered, picks)).toBe("cohere-transcribe-2.0-nano");
    const offer = offered.find((o) => o.model.id === PREFERRED_MODEL_ID)!;
    expect(offer.info).toMatchObject({ name: "Cohere Transcribe 2 Nano", license: "apache-2.0", quant: nano.quant, sizeBytes: nano.files[nano.quant]!.size });
    expect(downloadUrl(offer.model, offer.file)).toBe(`https://huggingface.co/${nano.repository}/resolve/${nano.revision}/${offer.file.filename}`);
    expect(downloadUrl(offer.model, offer.file)).not.toContain("/resolve/main/");
    for (const o of offered) {
      expect(o.model.role).toBe("asr");
      expect(o.model.license).not.toMatch(/-nc-/i);
      expect(isModelId(o.model.id)).toBe(true);
    }
  });

  it("leaves out what this engine can't run, non-commercial licences and models the catalog doesn't curate", () => {
    expect(isOfferable(nano, "0.6.0")).toBe(true);
    expect(isOfferable(variant({ minEngine: "0.7.0" }), "0.6.0")).toBe(false);
    expect(isOfferable(variant({ license: "cc-by-nc-4.0" }), "0.6.0")).toBe(false);
    expect(isOfferable(variant({ license: "cc-by-nc-sa-4.0" }), "0.6.0")).toBe(false);
    expect(isOfferable(variant({ role: "vad" }), "0.6.0")).toBe(false);
    expect(isOfferable(variant({ curated: false }), "0.6.0")).toBe(false);
    expect(isOfferable(variant({ curated: false }), "0.6.0", true)).toBe(true); // already downloaded: still usable
    expect(isOfferable(variant({ id: "../escape" }), "0.6.0")).toBe(false);
    expect(isOfferable(variant({ revision: ".." }), "0.6.0")).toBe(false);
    const file = nano.files[nano.quant]!;
    expect(isOfferable(variant({ files: { [nano.quant]: { ...file, sha256: "abc" } } }), "0.6.0")).toBe(false);
  });

  it("a new model arrives with the catalog: no code names it", () => {
    const newcomer = variant({ id: "brand-new-asr", name: "Brand New ASR", languages: ["en"] });
    const offered = offeredModels(withModels([nano, newcomer]), { engineVersion: "0.6.0", arch: "arm64", languages: ["en"] });
    expect(offered.map((o) => o.model.id)).toEqual(["cohere-transcribe-2.0-nano", "brand-new-asr"]);
    expect(offered[1]!.info.hints).toContain("English only");
  });

  it("without Nano in the catalog, the catalog's own pick is suggested", () => {
    const others = bundledCatalog.models.filter((m) => m.id !== PREFERRED_MODEL_ID);
    const catalog = withModels([...others]);
    const offered = offeredModels(catalog, { engineVersion: "0.6.0", arch: "arm64", languages: ["en"] });
    const picks = catalogPicks(catalog, offered, { engineVersion: "0.6.0", languages: ["en"] });
    const suggested = recommendedModelId(offered, picks);
    expect(suggested).toBeDefined();
    expect(suggested).not.toBe(PREFERRED_MODEL_ID);
    expect(picks.get(suggested!)).toContain("best");
  });

  it("says when a model is too slow for a meeting on this kind of Mac", () => {
    const intel = offeredModels(bundledCatalog, { engineVersion: "0.6.0", arch: "x64", languages: ["en"] });
    const slow = intel.filter((o) => o.info.hints.includes("Too slow for meetings on this Mac"));
    expect(slow.length).toBeGreaterThan(0);
    expect(intel.find((o) => o.model.id === PREFERRED_MODEL_ID)!.info.hints).toEqual([]);
  });
});

// ── Downloads ──────────────────────────────────────────────────────────────────────────────────

/** A file server that answers Range requests, with ways to misbehave. */
class FakeHub {
  server!: Server;
  url = "";
  requests: { range?: string }[] = [];
  body = bytes(200_000);
  status = 200;
  ignoreRange = false;
  wrongStart = false;
  extra = 0;
  stallAfter?: number;
  async start(): Promise<this> {
    this.server = createServer((req, res) => {
      const range = req.headers.range;
      this.requests.push({ ...(range ? { range } : {}) });
      if (this.status !== 200) {
        res.writeHead(this.status).end();
        return;
      }
      let start = 0;
      const m = range && !this.ignoreRange ? /bytes=(\d+)-/.exec(range) : null;
      if (m) start = Number(m[1]);
      if (start > this.body.length) {
        res.writeHead(416).end();
        return;
      }
      const payload = Buffer.concat([Buffer.from(this.body.subarray(start)), Buffer.alloc(this.extra)]);
      const headers: Record<string, string> = {};
      if (!this.extra) headers["content-length"] = String(payload.length);
      if (m) headers["content-range"] = `bytes ${this.wrongStart ? start + 1 : start}-${this.body.length - 1}/${this.body.length}`;
      res.writeHead(m ? 206 : 200, headers);
      if (this.stallAfter !== undefined) {
        res.write(payload.subarray(0, this.stallAfter)); // then nothing
        return;
      }
      res.end(payload);
    });
    await new Promise<void>((r) => this.server.listen(0, "127.0.0.1", r));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}/model.gguf`;
    return this;
  }
  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((r) => this.server.close(() => r()));
  }
}

const realFetch: FetchLike = (url, init) => fetch(url, init);

describe("downloading a model file", () => {
  let hub: FakeHub;
  let dir: string;
  beforeEach(async () => {
    hub = await new FakeHub().start();
    dir = tempDir();
  });
  afterEach(async () => {
    await hub.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  const target = () => ({ url: hub.url, partialPath: join(dir, "m.gguf.part"), size: hub.body.length, sha256: sha(hub.body) });

  it("fetches the whole file, reports progress and checks it against the catalog's hash", async () => {
    const progress: number[] = [];
    let verifying = false;
    const outcome = await downloadToPartial(target(), { fetch: realFetch, progressEveryMs: 0, onProgress: (p) => progress.push(p.receivedBytes), onVerifying: () => (verifying = true) });
    expect(outcome).toBe("completed");
    expect(sha(readFileSync(target().partialPath))).toBe(sha(hub.body));
    expect(progress.at(-1)).toBe(hub.body.length);
    expect(verifying).toBe(true);
    expect(hub.requests).toEqual([{}]); // no Range, no credentials
    expect(statSync(target().partialPath).mode & 0o777).toBe(0o600);
  });

  it("resumes from what's there with a Range request", async () => {
    writeFileSync(target().partialPath, hub.body.subarray(0, 50_000));
    expect(await downloadToPartial(target(), { fetch: realFetch })).toBe("completed");
    expect(hub.requests).toEqual([{ range: "bytes=50000-" }]);
    expect(sha(readFileSync(target().partialPath))).toBe(sha(hub.body));
  });

  it("starts over when the server ignores the Range and sends the whole file", async () => {
    hub.ignoreRange = true;
    writeFileSync(target().partialPath, hub.body.subarray(0, 50_000));
    expect(await downloadToPartial(target(), { fetch: realFetch })).toBe("completed");
    expect(sha(readFileSync(target().partialPath))).toBe(sha(hub.body));
  });

  it("never appends to a reply that starts elsewhere", async () => {
    hub.wrongStart = true;
    writeFileSync(target().partialPath, hub.body.subarray(0, 50_000));
    const error = await downloadToPartial(target(), { fetch: realFetch }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DownloadError);
    expect((error as DownloadError).retryable).toBe(true);
    expect(existsSync(target().partialPath)).toBe(false);
    expect(contentRangeStart("bytes 10-99/100")).toBe(10);
    expect(contentRangeStart("garbage")).toBeUndefined();
  });

  it("deletes a file that doesn't match the hash, and says so", async () => {
    const wrong = { ...target(), sha256: sha(bytes(10)) };
    await expect(downloadToPartial(wrong, { fetch: realFetch })).rejects.toThrow("The downloaded file didn't match the catalog's checksum, so it was deleted.");
    expect(existsSync(wrong.partialPath)).toBe(false);
  });

  it("cuts off a server that sends more than the catalog's size", async () => {
    hub.extra = 70_000;
    await expect(downloadToPartial(target(), { fetch: realFetch })).rejects.toThrow(/more than the catalog's/);
    expect(existsSync(target().partialPath)).toBe(false);
  });

  it("a 416 means the server's file is shorter: the partial goes", async () => {
    writeFileSync(target().partialPath, bytes(10));
    hub.body = bytes(5);
    await expect(downloadToPartial({ ...target(), size: 20 }, { fetch: realFetch })).rejects.toThrow(/HTTP 416/);
    expect(existsSync(target().partialPath)).toBe(false);
  });

  it("a cancel keeps what was fetched, and a stall is worth another try", async () => {
    hub.stallAfter = 30_000;
    const controller = new AbortController();
    const running = downloadToPartial(target(), {
      fetch: realFetch,
      signal: controller.signal,
      progressEveryMs: 0,
      onProgress: (p) => p.receivedBytes >= 30_000 && controller.abort(),
    });
    expect(await running).toBe("cancelled");
    expect(statSync(target().partialPath).size).toBe(30_000);
    hub.requests = [];
    const stalled = await downloadToPartial(target(), { fetch: realFetch, stallMs: 200 }).catch((e: unknown) => e);
    expect(stalled).toBeInstanceOf(DownloadError);
    expect((stalled as DownloadError).message).toMatch(/stalled/);
    expect((stalled as DownloadError).retryable).toBe(true);
    expect(hub.requests).toEqual([{ range: "bytes=30000-" }]);
  });
});

// ── The store ──────────────────────────────────────────────────────────────────────────────────

describe("the model store", () => {
  let hub: FakeHub;
  let dir: string;
  beforeEach(async () => {
    hub = await new FakeHub().start();
    dir = tempDir();
  });
  afterEach(async () => {
    await hub.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  const entry = (patch: Partial<StoreEntry> = {}): StoreEntry => ({
    id: "tiny-asr",
    name: "Tiny ASR",
    revision: "rev2",
    previousRevisions: ["rev1"],
    url: hub.url,
    filename: "tiny-Q8_0.gguf",
    size: hub.body.length,
    sha256: sha(hub.body),
    ...patch,
  });
  const store = (patch: Partial<ConstructorParameters<typeof ModelStore>[0]> = {}) =>
    new ModelStore({ dir, fetch: realFetch, retryDelaysMs: [1, 1], freeBytes: async () => 1e12, ...patch });

  it("downloads into <id>/<revision>/, retrying a server error, and is ready after", async () => {
    let failures = 1;
    const flaky: FetchLike = (url, init) => (failures-- > 0 ? Promise.resolve(new Response(null, { status: 503 })) : realFetch(url, init));
    const s = store({ fetch: flaky });
    const e = entry();
    expect(s.status(e)).toEqual({ state: "absent" });
    const states = new Set<string>();
    s.on("change", () => states.add(s.status(e).state));
    await s.download(e);
    expect(s.status(e)).toEqual({ state: "ready" });
    expect(states).toContain("downloading");
    const path = join(dir, "tiny-asr", "rev2", "tiny-Q8_0.gguf");
    expect(s.readyPath(e)).toBe(path);
    expect(readFileSync(`${path}.sha256`, "utf8").trim()).toBe(sha(hub.body));
    expect(existsSync(`${path}.part`)).toBe(false);
  });

  it("refuses when the Mac lacks the room, in words for a person", async () => {
    const s = store({ freeBytes: async () => 1000 });
    await expect(s.download(entry())).rejects.toThrow(/^Couldn't download Tiny ASR\. It needs .+ free, and this Mac has .+\.$/);
    expect(s.status(entry())).toMatchObject({ state: "failed" });
    s.cancel("tiny-asr"); // dismiss
    expect(s.status(entry())).toEqual({ state: "absent" });
  });

  it("keeps an older revision usable until the new one is in, then removes it", async () => {
    const old = join(dir, "tiny-asr", "rev1", "tiny-Q8_0.gguf");
    mkdirSync(join(dir, "tiny-asr", "rev1"), { recursive: true });
    writeFileSync(old, bytes(100, 3));
    writeFileSync(`${old}.sha256`, `${sha(bytes(100, 3))}\n`);
    const s = store();
    await s.load([entry()]);
    expect(s.status(entry())).toEqual({ state: "ready", outdated: true });
    expect(s.readyPath(entry())).toBe(old);
    await s.download(entry());
    expect(s.status(entry())).toEqual({ state: "ready" });
    expect(existsSync(old)).toBe(false);
  });

  it("checks the older file itself before accepting it as the current revision", async () => {
    const old = join(dir, "tiny-asr", "rev1", "tiny-Q8_0.gguf");
    mkdirSync(join(dir, "tiny-asr", "rev1"), { recursive: true });
    writeFileSync(old, bytes(hub.body.length, 9));
    writeFileSync(`${old}.sha256`, sha(hub.body));
    const s = store();
    await s.download(entry());
    expect(hub.requests).toHaveLength(1);
    expect(sha(readFileSync(s.readyPath(entry())!))).toBe(sha(hub.body));
  });

  it("adopts an older revision with the same bytes without downloading it again", async () => {
    const old = join(dir, "tiny-asr", "rev1", "tiny-Q8_0.gguf");
    mkdirSync(join(dir, "tiny-asr", "rev1"), { recursive: true });
    writeFileSync(old, hub.body);
    writeFileSync(`${old}.sha256`, `${sha(hub.body)}\n`);
    const s = store();
    await s.download(entry());
    expect(hub.requests).toEqual([]);
    expect(s.readyPath(entry())).toBe(join(dir, "tiny-asr", "rev2", "tiny-Q8_0.gguf"));
  });

  it("a cancel leaves a partial download that resumes; delete removes everything", async () => {
    hub.stallAfter = 40_000;
    const s = store();
    const e = entry();
    const running = s.download(e);
    const part = join(dir, "tiny-asr", "rev2", "tiny-Q8_0.gguf.part");
    await until(() => existsSync(part) && statSync(part).size >= 40_000);
    expect(s.status(e).state).toBe("downloading");
    s.cancel(e.id);
    await running;
    expect(s.status(e)).toEqual({ state: "partial", receivedBytes: 40_000, totalBytes: hub.body.length });
    hub.stallAfter = undefined;
    await s.download(e);
    expect(hub.requests.at(-1)).toEqual({ range: "bytes=40000-" });
    expect(s.status(e)).toEqual({ state: "ready" });
    await s.delete(e);
    expect(existsSync(join(dir, "tiny-asr"))).toBe(false);
    expect(s.status(e)).toEqual({ state: "absent" });
  });
});

// ── Audio ──────────────────────────────────────────────────────────────────────────────────────

it("accepts complete engine replies and rejects invalid fields", () => {
  const replies = [
    { type: "started", version: "1" },
    { type: "log", message: "fixture" },
    { type: "loaded", id: 0, backend: "cpu", ms: 5 },
    { type: "result", id: 1, text: "", language: "en", ms: 0 },
    { type: "error", id: 2, message: "fixture" },
  ];
  for (const reply of replies) {
    expect(isEngineReply(reply)).toBe(true);
    for (const field of Object.keys(reply)) expect(isEngineReply({ ...reply, [field]: null })).toBe(false);
  }
  expect(isEngineReply({ ...replies[2], id: 0.5 })).toBe(false);
  expect(isEngineReply({ ...replies[3], ms: Infinity })).toBe(false);
  expect(isEngineReply({ ...replies[4], kind: 1 })).toBe(false);
});

describe("audio for the engine", () => {
  it("reports an incomplete extensible format as an audio error", () => {
    const data = new Uint8Array(encodeWav(new Float32Array(20), 16_000));
    const view = new DataView(data.buffer);
    view.setUint32(16, 40, true);
    view.setUint16(20, 0xfffe, true);
    for (const length of [36, 45, 59]) {
      expect(() => decodeWav(data.subarray(0, length))).toThrow(AudioFormatError);
    }
  });

  it("decodes WAV and resamples to 16 kHz mono", () => {
    const tone = Float32Array.from({ length: 48_000 }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 440 * i) / 48_000));
    const pcm = wavToEnginePcm(encodeWav(tone, 48_000));
    expect(pcm.length).toBe(16_000);
    expect(Math.max(...pcm)).toBeGreaterThan(0.4);
    expect(decodeWav(encodeWav(tone.subarray(0, 100), 16_000))).toMatchObject({ sampleRate: 16_000 });
    expect(resample(Float32Array.from([1, 1, 1, 1]), 16_000).length).toBe(4);
    expect(() => wavToEnginePcm(new TextEncoder().encode("not a wav"))).toThrow(AudioFormatError);
  });

  it("tells silence from speech", () => {
    expect(isSilent(new Float32Array(16_000))).toBe(true);
    const hiss = Float32Array.from({ length: 16_000 }, (_, i) => (i % 2 ? 0.0005 : -0.0005));
    expect(isSilent(hiss)).toBe(true);
    const word = new Float32Array(16_000);
    for (let i = 8000; i < 9600; i++) word[i] = 0.1 * Math.sin(i / 3);
    expect(isSilent(word)).toBe(false);
  });
});

// ── The engine ─────────────────────────────────────────────────────────────────────────────────

/** A speech engine process that answers like engineHost.ts, with ways to fail. */
class FakeEngines {
  spawned: { cpuOnly: boolean; requests: EngineRequest[]; killed: boolean }[] = [];
  gpuFails = false;
  crashNextTranscription = false;
  delayMs = 5;
  spawn = ({ cpuOnly }: { cpuOnly: boolean }): EngineProcess => {
    const record = { cpuOnly, requests: [] as EngineRequest[], killed: false };
    this.spawned.push(record);
    let onMessage: (m: unknown) => void = () => {};
    let onExit: (code: number | null) => void = () => {};
    setTimeout(() => onMessage({ type: "started", version: "0.6.0" }), 1);
    return {
      send: (request) => {
        record.requests.push(request);
        setTimeout(() => {
          if (record.killed) return;
          if (request.type === "load") {
            if (this.gpuFails && !cpuOnly) onMessage({ type: "error", id: request.id, message: "Metal said no", kind: "BackendError" });
            else onMessage({ type: "loaded", id: request.id, backend: cpuOnly ? "CPU" : "Metal", ms: 3 });
          } else if (this.crashNextTranscription) {
            this.crashNextTranscription = false;
            record.killed = true;
            onExit(null);
          } else {
            onMessage({ type: "result", id: request.id, text: `heard ${request.pcm.length}`, language: "en", ms: 2 });
          }
        }, this.delayMs);
      },
      onMessage: (l) => (onMessage = l),
      onExit: (l) => (onExit = l),
      kill: () => {
        if (record.killed) return;
        record.killed = true;
        setTimeout(() => onExit(null), 1);
      },
    };
  };
}

describe("the speech engine", () => {
  const model = { id: "tiny-asr", path: "/models/tiny.gguf" };

  it("loads the model once, runs requests one at a time, and unloads when idle", async () => {
    const fake = new FakeEngines();
    const engine = new LocalEngine({ spawn: fake.spawn, idleMs: 50 });
    const [a, b] = await Promise.all([engine.transcribe(model, new Float32Array(100)), engine.transcribe(model, new Float32Array(200))]);
    expect([a.text, b.text]).toEqual(["heard 100", "heard 200"]);
    expect(a.backend).toBe("Metal");
    expect(fake.spawned).toHaveLength(1);
    expect(fake.spawned[0]!.requests.map((r) => r.type)).toEqual(["load", "transcribe", "transcribe"]);
    expect(engine.snapshot).toEqual({ state: "ready", modelId: "tiny-asr", backend: "Metal" });
    await until(() => engine.snapshot.state === "off");
    expect(fake.spawned[0]!.killed).toBe(true);
    engine.dispose();
  });

  it("tries a crashed transcription once more on a fresh process", async () => {
    const fake = new FakeEngines();
    fake.crashNextTranscription = true;
    const engine = new LocalEngine({ spawn: fake.spawn });
    expect((await engine.transcribe(model, new Float32Array(10))).text).toBe("heard 10");
    expect(fake.spawned).toHaveLength(2);
    engine.dispose();
  });

  it("loads on the CPU when the GPU won't take the model", async () => {
    const fake = new FakeEngines();
    fake.gpuFails = true;
    const engine = new LocalEngine({ spawn: fake.spawn });
    expect((await engine.transcribe(model, new Float32Array(10))).backend).toBe("CPU");
    expect(fake.spawned.map((s) => s.cpuOnly)).toEqual([false, true]);
    engine.dispose();
  });

  it("holds one model: another one ends the first process", async () => {
    const fake = new FakeEngines();
    const engine = new LocalEngine({ spawn: fake.spawn });
    await engine.transcribe(model, new Float32Array(10));
    await engine.transcribe({ id: "other", path: "/models/other.gguf" }, new Float32Array(10));
    expect(fake.spawned).toHaveLength(2);
    expect(fake.spawned[0]!.killed).toBe(true);
    expect(engine.loadedModelId).toBe("other");
    engine.dispose();
  });

  it("refuses more waiting requests than it can queue", async () => {
    const fake = new FakeEngines();
    fake.delayMs = 30;
    const engine = new LocalEngine({ spawn: fake.spawn, maxQueue: 2 });
    const queued = [engine.transcribe(model, new Float32Array(1)), engine.transcribe(model, new Float32Array(2))];
    await expect(engine.transcribe(model, new Float32Array(3))).rejects.toBeInstanceOf(EngineBusyError);
    await Promise.all(queued);
    engine.dispose();
  });
});

// ── The local server ───────────────────────────────────────────────────────────────────────────

describe("the local transcription server", () => {
  let server: LocalTranscriptionServer;
  let busy = false;
  const heard: { model: string; samples: number; language?: string }[] = [];
  beforeEach(() => {
    busy = false;
    heard.length = 0;
    server = new LocalTranscriptionServer({
      readyModels: () => ["tiny-asr"],
      transcribe: async (model, pcm, options) => {
        if (busy) throw new EngineBusyError();
        heard.push({ model, samples: pcm.length, ...(options.language ? { language: options.language } : {}) });
        return { text: "Hello there.", language: "en", ms: 5, backend: "Metal" };
      },
    });
  });
  afterEach(() => server.close());

  const form = (fields: Record<string, string | Blob>) => {
    const f = new FormData();
    for (const [k, v] of Object.entries(fields)) f.set(k, v);
    return f;
  };
  const wav = () => new Blob([encodeWav(new Float32Array(24_000).fill(0.1), 24_000)], { type: "audio/wav" });

  it("listens on 127.0.0.1 only, with a key made at launch", async () => {
    const { baseUrl, apiKey } = await server.start();
    expect(baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/v1$/);
    expect(apiKey.length).toBeGreaterThanOrEqual(40);
    expect(await server.start()).toEqual({ baseUrl, apiKey }); // once
  });

  it("transcribes the way the helper asks, as OpenAI's API answers", async () => {
    const { baseUrl, apiKey } = await server.start();
    const auth = { Authorization: `Bearer ${apiKey}` };
    const res = await fetch(`${baseUrl}/audio/transcriptions`, { method: "POST", headers: auth, body: form({ file: wav(), model: "tiny-asr", response_format: "json", language: "en-GB" }) });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ text: "Hello there." });
    expect(heard).toEqual([{ model: "tiny-asr", samples: 16_000, language: "en-GB" }]);
    const text = await fetch(`${baseUrl}/audio/transcriptions`, { method: "POST", headers: auth, body: form({ file: wav(), model: "tiny-asr", response_format: "text" }) });
    expect(await text.text()).toBe("Hello there.");
    const models = await (await fetch(`${baseUrl}/models`, { headers: auth })).json();
    expect(models).toEqual({ object: "list", data: [{ id: "tiny-asr", object: "model", owned_by: "this-mac" }] });
  });

  it("refuses a missing or wrong key, a browser, another host name, and bad requests", async () => {
    const { baseUrl, apiKey } = await server.start();
    const port = new URL(baseUrl).port;
    const post = (headers: Record<string, string>, fields: Record<string, string | Blob> = { file: wav(), model: "tiny-asr" }) =>
      fetch(`${baseUrl}/audio/transcriptions`, { method: "POST", headers, body: form(fields) });
    expect((await post({})).status).toBe(401);
    expect((await post({ Authorization: "Bearer nope" })).status).toBe(401);
    expect((await post({ Authorization: `Bearer ${apiKey}`, Origin: "https://evil.example" })).status).toBe(403);
    // DNS rebinding: a page on evil.example resolving to 127.0.0.1 sends its own Host.
    const rebound = await new Promise<number>((resolve) => {
      const socket = connect(Number(port), "127.0.0.1", () => socket.write(`GET /v1/models HTTP/1.1\r\nHost: evil.example:${port}\r\nAuthorization: Bearer ${apiKey}\r\nConnection: close\r\n\r\n`));
      socket.on("data", (d) => resolve(Number(/HTTP\/1\.1 (\d+)/.exec(d.toString())?.[1])));
    });
    expect(rebound).toBe(403);
    const auth = { Authorization: `Bearer ${apiKey}` };
    const missing = await post(auth, { file: wav(), model: "not-downloaded" });
    expect(missing.status).toBe(404);
    expect(((await missing.json()) as { error: { message: string } }).error.message).toMatch(/isn't downloaded on this Mac/);
    expect((await post(auth, { file: new Blob(["nope"]), model: "tiny-asr" })).status).toBe(400);
    expect((await post(auth, { model: "tiny-asr" })).status).toBe(400);
    busy = true;
    const refused = await post(auth);
    expect(refused.status).toBe(503);
    expect(refused.headers.get("retry-after")).toBe("5");
    expect(heard).toEqual([]);
  });
});

// ── The module, as a recording and dictation use it ────────────────────────────────────────────

describe("LocalModels", () => {
  let hub: FakeHub;
  let dir: string;
  let models: LocalModels;
  let fake: FakeEngines;
  beforeEach(async () => {
    hub = await new FakeHub().start();
    dir = tempDir();
    fake = new FakeEngines();
    const file = { filename: "tiny-Q8_0.gguf", size: hub.body.length, sha256: sha(hub.body) };
    const tiny = variant({ id: "tiny-asr", name: "Tiny ASR", revision: "rev1", previousRevisions: [], quant: "Q8_0", files: { Q8_0: file } as CatalogModel["files"] });
    models = new LocalModels({
      dir,
      engineVersion: "0.6.0",
      arch: "arm64",
      languages: ["en-US"],
      // Every URL leads to the fake hub; the real one is huggingface.co (downloadUrl).
      fetch: (_url, init) => fetch(hub.url, init),
      spawnEngine: fake.spawn,
      catalog: withModels([nano, tiny]),
      freeBytes: async () => 1e12,
    });
    await models.loaded;
  });
  afterEach(async () => {
    await models?.dispose();
    await hub.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  it("lists the models with their state, Nano suggested", () => {
    const snap = models.snapshot();
    expect(snap.recommendedId).toBe(PREFERRED_MODEL_ID);
    expect(snap.models.map((m) => [m.id, m.recommended, m.status.state])).toEqual([
      [PREFERRED_MODEL_ID, true, "absent"],
      ["tiny-asr", false, "absent"],
    ]);
    expect(snap.engine).toEqual({ state: "off" });
    expect(models.resolveModelId("")).toBe(PREFERRED_MODEL_ID);
    expect(models.resolveModelId("tiny-asr")).toBe("tiny-asr");
    expect(models.resolveModelId("gone")).toBe(PREFERRED_MODEL_ID);
  });

  it("hands out the local server only once the model is here", async () => {
    await expect(models.localTranscriptionServer("tiny-asr")).rejects.toThrow(LocalModelNotReadyError);
    await expect(models.localTranscriptionServer("tiny-asr")).rejects.toThrow("Tiny ASR isn't downloaded yet. Download it in Settings → Speech to text, or choose another way to transcribe.");
    await models.download("tiny-asr");
    const server = await models.localTranscriptionServer("tiny-asr");
    expect(server).toMatchObject({ model: "tiny-asr", baseUrl: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/v1$/) });
    expect(server.apiKey.length).toBeGreaterThan(20);
    await until(() => models.snapshot().engine.state === "ready"); // warmed for the recording
    const res = await fetch(`${server.baseUrl}/audio/transcriptions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${server.apiKey}` },
      body: (() => {
        const f = new FormData();
        f.set("file", new Blob([encodeWav(Float32Array.from({ length: 16_000 }, (_, i) => 0.2 * Math.sin(i / 5)))]));
        f.set("model", "tiny-asr");
        return f;
      })(),
    });
    expect(await res.json()).toEqual({ text: "heard 16000" });
  });

  it("answers silence without the model, which would make words up", async () => {
    await models.download("tiny-asr");
    const result = await models.transcribe("tiny-asr", new Float32Array(16_000));
    expect(result.text).toBe("");
    expect(fake.spawned.flatMap((s) => s.requests).filter((r) => r.type === "transcribe")).toEqual([]);
  });

  it("deleting the loaded model unloads it first", async () => {
    await models.download("tiny-asr");
    await models.transcribe("tiny-asr", Float32Array.from({ length: 1600 }, () => 0.3));
    expect(models.snapshot().engine.modelId).toBe("tiny-asr");
    await models.delete("tiny-asr");
    expect(fake.spawned[0]!.killed).toBe(true);
    expect(models.snapshot().models.find((m) => m.id === "tiny-asr")!.status).toEqual({ state: "absent" });
    expect(models.readyModelIds()).toEqual([]);
  });
});
