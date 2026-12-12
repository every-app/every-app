// Messages between main (engine.ts) and the speech engine's own process (engineHost.ts). One model
// per process: switching models or unloading ends the process, which frees all its memory and
// never runs native teardown under an inference in flight.

export type EngineRequest =
  /** Load the model at `path`; `cpuOnly` after the GPU failed to load it. */
  | { type: "load"; id: number; path: string; cpuOnly: boolean }
  /** 16 kHz mono float32. `language`: an ISO 639-1 hint, used only when the model knows it.
   * `prompt`: context text (names, terms), used only by models that take one. */
  | { type: "transcribe"; id: number; pcm: Float32Array; language?: string; prompt?: string };

export type EngineReply =
  /** The process is up; `version` is transcribe.cpp's. */
  | { type: "started"; version: string }
  | { type: "loaded"; id: number; backend: string; ms: number }
  | { type: "result"; id: number; text: string; language: string; ms: number }
  /** `kind`: transcribe-cpp's error class (ModelFileNotFound, BackendError, …), for main to tell
   * a missing file from a GPU that won't load it. */
  | { type: "error"; id: number; message: string; kind?: string }
  /** The engine's own warnings and errors, for main.log (never transcript text). */
  | { type: "log"; message: string };

export function isEngineReply(value: unknown): value is EngineReply {
  if (!value || typeof value !== "object") return false;
  const reply = value as Partial<EngineReply>;
  switch (reply.type) {
    case "started":
      return typeof reply.version === "string";
    case "log":
      return typeof reply.message === "string";
    case "error":
      return Number.isSafeInteger(reply.id) && typeof reply.message === "string" && (reply.kind === undefined || typeof reply.kind === "string");
    case "loaded":
    case "result":
      if (!Number.isSafeInteger(reply.id) || typeof reply.ms !== "number" || !Number.isFinite(reply.ms) || reply.ms < 0) return false;
      return reply.type === "loaded" ? typeof reply.backend === "string" : reply.type === "result" && typeof reply.text === "string" && typeof reply.language === "string";
    default:
      return false;
  }
}
