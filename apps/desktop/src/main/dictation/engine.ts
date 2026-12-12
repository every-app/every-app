// Which engine transcribes a dictation, and the address the helper sends the clip to. Dictation
// uses the same choice as meetings (Settings → Speech to text, `settings.transcriber`), so a
// person picks once:
// - "local": the speech model on this Mac (`settings.localModel`, or the suggested one), served on
//   127.0.0.1 by the local models module (src/main/localModels).
// - "server": the person's own OpenAI-compatible server, the meeting setting's address, model and
//   key.
// - "openai": OpenAI through the Gateway: Scribe's `/api/v1/dictation/audio/transcriptions`, in
//   OpenAI's own shape, with the app's access token as the bearer (every-app/private-open-scribe).
// Every engine here is an OpenAI-compatible `/audio/transcriptions` server for the helper. No
// Electron import (tested).

import { ENGINE_LABELS, type DictationEngineId } from "@shared/dictation";
import type { Settings } from "@shared/ipc";
import type { TranscriptionServerParams } from "@shared/transcriptionServer";
import { transcriptionServerParams } from "../transcription";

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
export const NO_SERVER = "Your own server isn't set up.";
export const NO_OPENAI = "Sign in to use OpenAI.";
/** Scribe on the Gateway has no dictation route yet (every-app/private-open-scribe#80). */
export const OPENAI_NOT_ON_SCRIBE = "Your Gateway's Scribe can't take dictation yet. Choose On this Mac in Settings → Speech to text.";

/** Scribe's app and a fresh access token, for "openai"; undefined while signed out. */
export type ScribeAccess = () => Promise<{ appUrl: string; accessToken: string } | undefined>;

export type ResolvedEngine =
  | { id: "local"; label: string; modelId: string }
  | { id: "ownServer"; label: string; params: TranscriptionServerParams }
  | { id: "openai"; label: string };

export interface EngineContext {
  /** Signed in to Scribe: OpenAI through the Gateway can be used. */
  signedIn: boolean;
}

/** The engine a dictation uses now, or why it can't run. Never another engine than the one
 * chosen: a person who picked On this Mac never has audio sent elsewhere. */
export function resolveEngine(settings: Settings, models: LocalSpeechModels | undefined, apiKey: string | undefined, context: EngineContext): ResolvedEngine | { problem: string } {
  switch (settings.transcriber) {
    case "local": {
      const id = models?.resolveModelId(settings.localModel);
      if (!models || !id || !models.readyModelIds().includes(id)) return { problem: NO_LOCAL_MODEL };
      return { id: "local", label: `${ENGINE_LABELS.local} · ${models.modelName(id)}`, modelId: id };
    }
    case "server":
      try {
        return { id: "ownServer", label: ENGINE_LABELS.ownServer, params: transcriptionServerParams(settings, apiKey) };
      } catch {
        return { problem: NO_SERVER };
      }
    case "openai":
      return context.signedIn ? { id: "openai", label: ENGINE_LABELS.openai } : { problem: NO_OPENAI };
  }
}

/** The server for a resolved engine (the local one may need starting: a cold model takes a while). */
export async function engineServer(engine: ResolvedEngine, models: LocalSpeechModels | undefined, scribe?: ScribeAccess): Promise<TranscriptionServerParams> {
  switch (engine.id) {
    case "local":
      if (!models) throw new Error(NO_LOCAL_MODEL);
      return models.localTranscriptionServer(engine.modelId);
    case "ownServer":
      return engine.params;
    case "openai": {
      const access = await scribe?.();
      if (!access) throw new Error(NO_OPENAI);
      // The helper's OpenAI-compatible client posts to `<baseUrl>/audio/transcriptions`.
      return { baseUrl: `${access.appUrl}/api/v1/dictation`, model: "gpt-4o-mini-transcribe", apiKey: access.accessToken };
    }
  }
}

/** The HTTP status in the helper's message ("… answered HTTP 406: …"), if any. */
function statusOf(message: string): number | undefined {
  const m = /HTTP (\d{3})/.exec(message);
  return m ? Number(m[1]) : undefined;
}

/**
 * A failed transcription in words for a person, naming the engine in use and never showing an
 * HTTP status or a server's own text (those go to the log). The helper speaks of "your
 * transcription server" for every engine, since all three are OpenAI-compatible servers to it.
 *
 * OpenAI through the Gateway: a Scribe older than its dictation route has no such API route, so
 * the request falls through to Scribe's pages. TanStack Start answers a non-HTML request for a
 * page with 406 "Only HTML requests are supported here", not 404. Both mean "update Scribe".
 */
export function dictationError(engine: DictationEngineId, message: string): string {
  const status = statusOf(message);
  const unreachable = /isn't answering/.test(message);
  const notTranscript = /not with a transcript/.test(message);
  if (engine === "openai") {
    if (status === 404 || status === 405 || status === 406 || /Only HTML requests/.test(message)) return OPENAI_NOT_ON_SCRIBE;
    if (status === 401 || status === 403) return "Your Gateway refused the sign-in. Sign out and in again.";
    if (status === 413) return "That dictation was too long for OpenAI. Try a shorter one.";
    if (status === 429) return "OpenAI is busy. Try again in a moment.";
    if (unreachable) return "Couldn't reach your Gateway. Check your connection and try again.";
    if (notTranscript) return OPENAI_NOT_ON_SCRIBE;
    return "OpenAI couldn't write that down. Try again.";
  }
  if (engine === "local") {
    if (message === NO_LOCAL_MODEL) return message;
    return "The speech model on this Mac couldn't write that down. Try again.";
  }
  if (status === 401 || status === 403) return "Your own server refused the API key. Check it in Settings → Speech to text.";
  if (status === 404) return "Your own server has no transcription at that address, or doesn't know the model. Check Settings → Speech to text.";
  if (unreachable) return "Your own server isn't answering.";
  if (notTranscript) return "Your own server answered, but not with words. Is it an OpenAI-compatible transcription server?";
  return "Your own server couldn't write that down. Try again.";
}
