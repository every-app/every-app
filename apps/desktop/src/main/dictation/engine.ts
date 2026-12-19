// What transcribes a dictation, and the address the helper sends the clip to: the speech model on
// this Mac (`settings.localModel`, or the suggested one), the same one as meetings (Settings →
// Speech to text), served on 127.0.0.1 by the local models module (src/main/localModels). The
// helper posts the clip there as to any OpenAI-compatible `/audio/transcriptions` server; the
// audio never leaves the Mac. No Electron import (tested).

import { ENGINE_LABELS, type DictationEngineId } from "@shared/dictation";
import type { Settings } from "@shared/ipc";
import type { TranscriptionServerParams } from "@shared/transcriptionServer";

/** What dictation needs of the models on this Mac (src/main/localModels, LocalModels). */
export interface LocalSpeechModels {
  /** The chosen model when it's on offer, else the suggested one. */
  resolveModelId(chosen: string | undefined): string | undefined;
  /** Models on this Mac that can be used now. */
  readyModelIds(): string[];
  modelName(id: string): string;
  /** Starts (or reuses) the local server for one model. */
  localTranscriptionServer(modelId: string): Promise<TranscriptionServerParams>;
  /** Loads a model ahead of use. */
  warm?(modelId: string): void;
}

export const NO_LOCAL_MODEL = "The speech model isn't downloaded yet.";

export interface ResolvedEngine {
  id: DictationEngineId;
  label: string;
  modelId: string;
}

/** The model a dictation uses now, or why it can't run. */
export function resolveEngine(settings: Settings, models: LocalSpeechModels | undefined): ResolvedEngine | { problem: string } {
  const id = models?.resolveModelId(settings.localModel);
  if (!models || !id || !models.readyModelIds().includes(id)) return { problem: NO_LOCAL_MODEL };
  return { id: "local", label: `${ENGINE_LABELS.local} · ${models.modelName(id)}`, modelId: id };
}

/** The server for a resolved engine (it may need starting: a cold model takes a while). */
export async function engineServer(engine: ResolvedEngine, models: LocalSpeechModels | undefined): Promise<TranscriptionServerParams> {
  if (!models) throw new Error(NO_LOCAL_MODEL);
  return models.localTranscriptionServer(engine.modelId);
}

/**
 * A failed transcription in words for a person, never showing an HTTP status or the server's own
 * text (those go to the log).
 */
export function dictationError(message: string): string {
  if (message === NO_LOCAL_MODEL) return message;
  return "The speech model on this Mac couldn't write that down. Try again.";
}
