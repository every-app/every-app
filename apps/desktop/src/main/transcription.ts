// Settings → Speech to text, for a recording: what the helper is handed when the audio isn't for
// Scribe's OpenAI key. "On this Mac" is the local server (src/main/localModels); "My own server"
// is the person's: its address and model are settings, its optional API key is in the encrypted
// store with the sign-in. No Electron import (tested).

import type { Settings } from "@shared/ipc";
import { parseTranscriptionBaseUrl, type TranscriptionServerParams, type TranscriptionTestResult } from "@shared/transcriptionServer";
import type { HelperSupervisor } from "./helper/supervisor";
import type { LocalModels } from "./localModels";

export const NO_ADDRESS = "Add your transcription server's address in Settings → Speech to text.";
export const NO_MODEL = "Add your transcription server's model name in Settings → Speech to text.";

/** What to send the helper for the server in `settings`. Throws, in words for a person, when
 * the address or model is missing or unusable. */
export function transcriptionServerParams(settings: Settings, apiKey: string | undefined): TranscriptionServerParams {
  const baseUrl = parseTranscriptionBaseUrl(settings.transcriptionBaseUrl);
  if (!baseUrl) throw new Error(NO_ADDRESS);
  const model = settings.transcriptionModel.trim();
  if (!model) throw new Error(NO_MODEL);
  return apiKey ? { baseUrl, model, apiKey } : { baseUrl, model };
}

/** Where a recording's audio goes when it isn't Scribe's OpenAI key. `local`: this Mac's server. */
export interface RecordingTranscription {
  server: TranscriptionServerParams;
  local: boolean;
}

/** What a recording needs of the models on this Mac (LocalModels). */
export type LocalTranscription = Pick<LocalModels, "resolveModelId" | "localTranscriptionServer">;

/**
 * For a recording: undefined with "OpenAI through Scribe" (Scribe's transcription is used).
 * Otherwise the server to send the audio to, or an error in words for a person: a recording never
 * falls back to OpenAI because the chosen way isn't ready.
 */
export async function recordingTranscription(
  settings: Settings,
  apiKey: string | undefined,
  local?: LocalTranscription,
): Promise<RecordingTranscription | undefined> {
  if (settings.transcriber === "openai") return undefined;
  if (settings.transcriber === "local") {
    const modelId = local?.resolveModelId(settings.localModel);
    if (!local || !modelId) throw new Error("Transcription is set to On this Mac, but no speech model can run on this Mac. Choose another way in Settings → Speech to text.");
    return { server: await local.localTranscriptionServer(modelId), local: true };
  }
  try {
    return { server: transcriptionServerParams(settings, apiKey), local: false };
  } catch (error) {
    throw new Error(`Your own transcription server is on, but isn't set up. ${(error as Error).message}`);
  }
}

/** Settings → Speech to text → Test: whatever is saved, on or off. */
export function testTranscriptionServer(
  helper: Pick<HelperSupervisor, "request">,
  settings: Settings,
  apiKey: string | undefined,
): Promise<TranscriptionTestResult> {
  return helper.request("transcribe.test", transcriptionServerParams(settings, apiKey));
}
