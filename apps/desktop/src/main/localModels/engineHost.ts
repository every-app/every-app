// The speech engine's own process: transcribe.cpp (the transcribe-cpp package, over koffi) with
// one model loaded. Main starts it as an Electron utility process (out/main/localEngine.js), so a
// native crash or a stuck GPU never takes the app down, and ends it to unload the model. It also
// runs under plain Node with child_process.fork (the dev-box check in scripts/local-engine-check.mjs).
//
// EVERYAPP_TRANSCRIBE_CPP_DIR is the transcribe-cpp package folder. In the packaged app that's the
// copy outside the asar (app.asar.unpacked), so the package, koffi and the native libraries load
// from real files: dlopen can't read inside an asar.

import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type * as Transcribe from "transcribe-cpp";
import type { EngineReply, EngineRequest } from "./engineProtocol";

interface ParentPort {
  postMessage(message: unknown): void;
  on(event: "message", listener: (event: { data: unknown }) => void): void;
}

/** Electron's utility process has `process.parentPort`; a Node child has `process.send`. */
function connect(): { post: (reply: EngineReply) => void; listen: (handle: (request: EngineRequest) => void) => void } {
  const parentPort = (process as unknown as { parentPort?: ParentPort }).parentPort;
  if (parentPort) {
    return { post: (reply) => parentPort.postMessage(reply), listen: (handle) => parentPort.on("message", (event) => handle(event.data as EngineRequest)) };
  }
  if (process.send) {
    // Exit teardown under a native inference in flight can crash; main owns the lifetime.
    process.on("disconnect", () => process.kill(process.pid, "SIGKILL"));
    return { post: (reply) => process.send!(reply), listen: (handle) => process.on("message", (message) => handle(message as EngineRequest)) };
  }
  throw new Error("The speech engine runs only as a child of Every App.");
}

const port = connect();

/** `language` when the model can take it ("en-GB" → "en"), else undefined (it detects or uses its own). */
function languageFor(model: Transcribe.TranscribeModel, language: string | undefined): string | undefined {
  if (!language) return undefined;
  const base = language.toLowerCase().split(/[-_]/)[0];
  return model.capabilities.languages.find((l) => l.toLowerCase() === base);
}

/** Too long for the model in one go: transcribed in halves. */
const SPLITTABLE = new Set(["InputTooLong", "OutputTruncated", "OutputRepetition"]);

async function main(): Promise<void> {
  const dir = process.env.EVERYAPP_TRANSCRIBE_CPP_DIR;
  if (!dir) throw new Error("EVERYAPP_TRANSCRIBE_CPP_DIR isn't set.");
  // Imported by path: transcribe-cpp is ESM-only, and this file is bundled as CommonJS.
  const engine = (await import(/* @vite-ignore */ pathToFileURL(join(dir, "dist", "index.js")).href)) as typeof Transcribe;
  const artifacts = engine.artifactDir();
  if (/\.asar[\\/]/.test(artifacts) && !process.env.TRANSCRIBE_LIBRARY) {
    // Belt and braces: never dlopen through the asar.
    const unpacked = artifacts.replace(/\.asar([\\/])/g, ".asar.unpacked$1");
    process.env.TRANSCRIBE_LIBRARY = join(unpacked, process.platform === "darwin" ? "libtranscribe.dylib" : process.platform === "win32" ? "transcribe.dll" : "libtranscribe.so");
  }
  // Warnings and errors only; the engine's info lines can carry decoded text.
  engine.setLogHandler((level, message) => {
    if (level === 2 || level === 3) port.post({ type: "log", message: message.trim().slice(0, 300) });
  });

  let model: Transcribe.TranscribeModel | undefined;

  const transcribe = async (pcm: Float32Array, options: Transcribe.TranscribeOptions): Promise<{ text: string; language: string }> => {
    try {
      const result = await model!.transcribe(pcm, options);
      return { text: result.text.trim(), language: result.language };
    } catch (error) {
      const kind = (error as Error)?.name ?? "";
      // Shorter than the model's minimum: there's nothing to hear.
      if (kind === "InputTooShort") return { text: "", language: "" };
      if (!SPLITTABLE.has(kind) || pcm.length <= 8000) {
        // Repeating itself even on half a second: keep what it said before the repeats.
        const partial = (error as { partialResult?: { text?: string; language?: string } }).partialResult;
        if (kind === "OutputRepetition" && partial?.text) return { text: partial.text.trim(), language: partial.language ?? "" };
        throw error;
      }
      // A model with a length limit: halve it, as T3 Code's speech worker does.
      const middle = Math.floor(pcm.length / 2);
      const a = await transcribe(pcm.subarray(0, middle), options);
      const b = await transcribe(pcm.subarray(middle), options);
      return { text: [a.text, b.text].filter(Boolean).join(" "), language: a.language || b.language };
    }
  };

  const handle = async (request: EngineRequest): Promise<void> => {
    const started = performance.now();
    try {
      if (request.type === "load") {
        if (model) throw new Error("A model is already loaded in this process.");
        model = await engine.TranscribeModel.load(request.path, request.cpuOnly ? { backend: "cpu" } : {});
        if (!model.roles.includes("asr")) throw new Error("That model doesn't transcribe speech.");
        port.post({ type: "loaded", id: request.id, backend: model.backend, ms: Math.round(performance.now() - started) });
      } else if (request.type === "transcribe") {
        if (!model) throw new Error("No model is loaded.");
        const language = languageFor(model, request.language);
        const options: Transcribe.TranscribeOptions = {
          ...(language ? { language } : {}),
          ...(request.prompt && model.supports("context_prompt") ? { prompt: request.prompt } : {}),
        };
        const pcm = request.pcm instanceof Float32Array ? request.pcm : new Float32Array(request.pcm as ArrayLike<number>);
        const { text, language: detected } = pcm.length ? await transcribe(pcm, options) : { text: "", language: "" };
        port.post({ type: "result", id: request.id, text, language: detected, ms: Math.round(performance.now() - started) });
      }
    } catch (error) {
      const e = error as Error;
      port.post({ type: "error", id: request.id, message: e?.message ?? String(error), kind: e?.name });
    }
  };

  // One at a time, in order: transcribe.cpp runs one compute per model.
  let chain: Promise<void> = Promise.resolve();
  port.listen((request) => {
    chain = chain.then(() => handle(request));
  });
  port.post({ type: "started", version: engine.version().version });
}

main().catch((error: unknown) => {
  port.post({ type: "log", message: `couldn't start: ${(error as Error)?.message ?? String(error)}` });
  process.exit(1);
});
