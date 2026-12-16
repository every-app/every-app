// Transcription on this Mac (Settings → Speech to text → On this Mac, and dictation): the speech
// models people can download, as main describes them to the window. The list comes from the
// @handy-computer/models catalog (src/main/localModels/catalog.ts), never from code.

/** Where a model's file is on this Mac. */
export type LocalModelStatus =
  /** Not downloaded. */
  | { state: "absent" }
  /** A download that stopped (cancelled, or the app quit); downloading again resumes it. */
  | { state: "partial"; receivedBytes: number; totalBytes: number }
  | { state: "downloading"; receivedBytes: number; totalBytes: number; bytesPerSecond?: number }
  /** Checking the downloaded file against the catalog's SHA-256. */
  | { state: "verifying"; totalBytes: number }
  /** On this Mac and checked. `outdated`: the file is an earlier revision the catalog shipped;
   * it still works, and downloading again fetches the current one. */
  | { state: "ready"; outdated?: boolean }
  /** The last download failed; what was kept (if anything) resumes next time. */
  | { state: "failed"; error: string; receivedBytes: number; totalBytes: number };

/** The catalog's own picks for this Mac's languages (`recommend()` in @handy-computer/models). */
export type LocalModelPick = "best" | "fast" | "accurate";

export interface LocalModelInfo {
  /** The catalog id, e.g. `cohere-transcribe-2.0-nano`: what a request names as `model`. */
  id: string;
  name: string;
  description: string;
  /** SPDX-style, as the catalog has it (`apache-2.0`, `cc-by-4.0`, `mit`, `other`). */
  license: string;
  /** The Hugging Face page, where the licence and the model card are. */
  pageUrl: string;
  /** "456M". */
  parameters?: string;
  /** The download, in bytes (the catalog's default quantization). */
  sizeBytes: number;
  quant: string;
  /** ISO 639-1 codes. */
  languages: string[];
  /** It tells the language itself; otherwise it's told the Mac's language. */
  languageDetection: boolean;
  /** The one Every App suggests first. */
  recommended: boolean;
  picks: LocalModelPick[];
  /** How long the catalog's benchmark waited for 30 s of speech, on this kind of Mac (GPU on
   * Apple silicon, CPU on Intel); undefined when not benchmarked. */
  waitSeconds?: number;
  /** The catalog's accuracy grade (A+ … F) in this Mac's first language, when measured. */
  grade?: string;
  /** Short notes for the picker, e.g. "English only", "Best with a GPU". */
  hints: string[];
  status: LocalModelStatus;
}

/** The speech engine (one model loaded at a time, in its own process). */
export interface LocalEngineSnapshot {
  state: "off" | "loading" | "ready" | "error";
  modelId?: string;
  /** What transcribe.cpp runs it on, e.g. "Metal" or "CPU". */
  backend?: string;
  error?: string;
}

export interface LocalModelsSnapshot {
  /** Every model on offer, the recommended one first. */
  models: LocalModelInfo[];
  /** The model used when the person hasn't chosen one. */
  recommendedId?: string;
  engine: LocalEngineSnapshot;
  /** transcribe.cpp's version; models needing a newer engine aren't offered. */
  engineVersion: string;
}

/** A catalog id: letters, digits, `.`, `_` and `-` (e.g. `Qwen3-ASR-0.6B`). */
export function isModelId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 200 && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value);
}
